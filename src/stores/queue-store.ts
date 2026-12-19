/**
 * 队列持久化存储（数学模型 §8.2）。
 * 职责：原子 JSON 持久化、入队去重、claim 租约、重试/死亡、过期恢复、活跃配额 100、终态各保留最近 50。
 * 边界：只读写自有 queue 文件；不生成提案；不做业务判定；所有写操作进程内串行。
 * 失败模式：损坏文件备份为 .corrupt-<ts> 后重建为空队列；活跃满队列返回 queue_full。
 * 质量属性：REL-02、REL-05、UP-06。
 */
import path from "node:path";
import type { QueueItem } from "../contracts/ports";
import { QUEUE_MAX, QUEUE_MAX_ATTEMPTS } from "../contracts/constants";
import { normalizeKnowledgeBaseId } from "../shared/knowledge-bases";
import type { FileGuard } from "./file-guard";

const QUEUE_TERMINAL_KEEP = 50;
const QUEUE_STATES = new Set<QueueItem["state"]>(["pending", "running", "done", "failed", "dead"]);
const TERMINAL_STATES: QueueItem["state"][] = ["done", "failed", "dead"];

interface QueueFile {
  version: 1;
  items: QueueItem[];
}

function compareKey(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEnqueuedAsc(a: QueueItem, b: QueueItem): number {
  return (
    (a.enqueuedAt < b.enqueuedAt ? -1 : a.enqueuedAt > b.enqueuedAt ? 1 : 0) ||
    compareKey(a.key, b.key)
  );
}

function normalizeItem(value: unknown): QueueItem | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.key !== "string" || v.key === "") return null;
  if (typeof v.state !== "string" || !QUEUE_STATES.has(v.state as QueueItem["state"])) return null;
  const attempts =
    typeof v.attempts === "number" && Number.isFinite(v.attempts)
      ? Math.max(0, Math.floor(v.attempts))
      : 0;
  const item: QueueItem = {
    key: v.key,
    sessionHash: typeof v.sessionHash === "string" ? v.sessionHash : "",
    turn: typeof v.turn === "number" && Number.isFinite(v.turn) ? Math.floor(v.turn) : 0,
    seq: typeof v.seq === "number" && Number.isFinite(v.seq) ? Math.floor(v.seq) : 0,
    state: v.state as QueueItem["state"],
    attempts,
    reason: typeof v.reason === "string" ? v.reason : "",
    enqueuedAt: typeof v.enqueuedAt === "string" ? v.enqueuedAt : new Date(0).toISOString(),
  };
  if (typeof v.leaseUntil === "number" && Number.isFinite(v.leaseUntil))
    item.leaseUntil = v.leaseUntil;
  const kbId = normalizeKnowledgeBaseId(v.kbId);
  if (kbId) item.kbId = kbId;
  if (typeof v.userText === "string") item.userText = v.userText;
  if (typeof v.assistantText === "string") item.assistantText = v.assistantText;
  return item;
}

export class QueueStore {
  private items: QueueItem[] = [];
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    readonly filePath: string,
    private readonly guard: FileGuard,
    private readonly leaseMs = 30_000,
  ) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async load(nowIso: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.loaded) return;
      const text = await this.guard.readTextIfExists(this.filePath);
      if (text === undefined) {
        this.items = [];
        this.loaded = true;
        return;
      }
      try {
        const parsed = JSON.parse(text) as QueueFile;
        if (!parsed || !Array.isArray(parsed.items)) throw new Error("bad queue shape");
        this.items = parsed.items.map(normalizeItem).filter((it): it is QueueItem => it !== null);
        if (this.items.length !== parsed.items.length) await this.persist();
      } catch {
        const backup = `${this.filePath}.corrupt-${nowIso.replace(/[^0-9]/g, "").slice(0, 14)}`;
        await this.guard.atomicWrite(backup, text);
        this.items = [];
        await this.persist();
      }
      this.loaded = true;
    });
  }

  private async persist(): Promise<void> {
    const data: QueueFile = { version: 1, items: this.items };
    await this.guard.atomicWrite(this.filePath, `${JSON.stringify(data, null, 2)}\n`);
  }

  list(): QueueItem[] {
    return this.items.map((it) => ({ ...it }));
  }

  size(): number {
    return this.items.length;
  }

  has(key: string): boolean {
    return this.items.some((it) => it.key === key);
  }

  private activeCount(): number {
    let count = 0;
    for (const it of this.items) {
      if (it.state === "pending" || it.state === "running") count += 1;
    }
    return count;
  }

  /** 每个终态仅保留最近 QUEUE_TERMINAL_KEEP 条（按 enqueuedAt/key 排序）。 */
  private pruneTerminalLocked(): boolean {
    let changed = false;
    for (const state of TERMINAL_STATES) {
      const matching = this.items.filter((it) => it.state === state).sort(compareEnqueuedAsc);
      if (matching.length <= QUEUE_TERMINAL_KEEP) continue;
      const keep = new Set(matching.slice(-QUEUE_TERMINAL_KEEP).map((it) => it.key));
      const before = this.items.length;
      this.items = this.items.filter((it) => it.state !== state || keep.has(it.key));
      if (this.items.length !== before) changed = true;
    }
    return changed;
  }

  /** 入队（按 key 幂等）；仅对 pending+running 限流，满队列返回 {ok:false, reason:'queue_full'}。 */
  async add(item: QueueItem): Promise<{ ok: boolean; duplicate?: boolean; reason?: string }> {
    return this.enqueue(async () => {
      const existing = this.items.find((it) => it.key === item.key);
      if (existing) return { ok: true, duplicate: true };
      if (this.activeCount() >= QUEUE_MAX) return { ok: false, reason: "queue_full" };
      this.items.push({ ...item });
      await this.persist();
      return { ok: true };
    });
  }

  /** 领取最早 pending 条目，置 running 并写 leaseUntil。 */
  async claim(nowMs: number): Promise<QueueItem | null> {
    return this.enqueue(async () => {
      const item = this.items.filter((it) => it.state === "pending").sort(compareEnqueuedAsc)[0];
      if (!item) return null;
      item.state = "running";
      item.attempts += 1;
      item.leaseUntil = nowMs + this.leaseMs;
      await this.persist();
      return { ...item };
    });
  }

  async complete(key: string): Promise<void> {
    return this.enqueue(async () => {
      const item = this.items.find((it) => it.key === key);
      if (!item) return;
      item.state = "done";
      delete item.leaseUntil;
      this.pruneTerminalLocked();
      await this.persist();
    });
  }

  /** 失败重试：attempts<3 回 pending，否则 dead；终态裁剪最近 50。 */
  async fail(key: string, reason: string): Promise<"pending" | "dead" | "missing"> {
    return this.enqueue(async () => {
      const item = this.items.find((it) => it.key === key);
      if (!item) return "missing";
      item.reason = reason;
      delete item.leaseUntil;
      if (item.attempts >= QUEUE_MAX_ATTEMPTS) item.state = "dead";
      else item.state = "pending";
      this.pruneTerminalLocked();
      await this.persist();
      return item.state;
    });
  }

  /** 过期租约回收：running 且 leaseUntil<=now 置回 pending。 */
  async recoverExpired(nowMs: number): Promise<number> {
    return this.enqueue(async () => {
      let count = 0;
      for (const item of this.items) {
        if (item.state === "running" && (item.leaseUntil ?? 0) <= nowMs) {
          item.state = "pending";
          delete item.leaseUntil;
          count += 1;
        }
      }
      if (count > 0) await this.persist();
      return count;
    });
  }

  /** 清理终态超额条目：done/failed/dead 各保留最近 50 条，返回移除数量。 */
  async pruneDone(): Promise<number> {
    return this.enqueue(async () => {
      const before = this.items.length;
      const changed = this.pruneTerminalLocked();
      if (changed) await this.persist();
      return before - this.items.length;
    });
  }

  counts(): { pending: number; running: number; done: number; failed: number; dead: number } {
    const c = { pending: 0, running: 0, done: 0, failed: 0, dead: 0 };
    for (const it of this.items) c[it.state] += 1;
    return c;
  }

  /** 场景测试用：直接替换队列内容（仍经原子写）。 */
  async replaceAll(items: QueueItem[]): Promise<void> {
    return this.enqueue(async () => {
      this.items = items.map(normalizeItem).filter((it): it is QueueItem => it !== null);
      await this.persist();
    });
  }
}

export function queueFilePath(homeDir: string): string {
  return path.join(homeDir, "queue", "queue.json");
}
