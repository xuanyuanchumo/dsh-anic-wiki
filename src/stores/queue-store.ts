/**
 * 队列持久化存储（数学模型 §8.2）。
 * 职责：原子 JSON 持久化、入队去重、claim 租约、重试/死亡、过期恢复、配额 100。
 * 边界：只读写自有 queue 文件；不生成提案；不做业务判定。
 * 失败模式：损坏文件备份为 .corrupt-<ts> 后重建为空队列；满队列拒绝新条目。
 * 质量属性：REL-02、REL-05、UP-06。
 */
import path from "node:path";
import type { QueueItem } from "../contracts/ports";
import { QUEUE_MAX, QUEUE_MAX_ATTEMPTS } from "../contracts/constants";
import type { FileGuard } from "./file-guard";

interface QueueFile {
  version: 1;
  items: QueueItem[];
}

export class QueueStore {
  private items: QueueItem[] = [];
  private loaded = false;

  constructor(
    readonly filePath: string,
    private readonly guard: FileGuard,
    private readonly leaseMs = 30_000,
  ) {}

  async load(nowIso: string): Promise<void> {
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
      this.items = parsed.items.filter((it) => it && typeof it.key === "string");
    } catch {
      const backup = `${this.filePath}.corrupt-${nowIso.replace(/[^0-9]/g, "").slice(0, 14)}`;
      await this.guard.atomicWrite(backup, text);
      this.items = [];
      await this.persist();
    }
    this.loaded = true;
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

  /** 入队（按 key 幂等）；满队列返回 {ok:false, reason:'queue_full'}。 */
  async add(item: QueueItem): Promise<{ ok: boolean; duplicate?: boolean; reason?: string }> {
    const existing = this.items.find((it) => it.key === item.key);
    if (existing) return { ok: true, duplicate: true };
    if (this.items.length >= QUEUE_MAX) return { ok: false, reason: "queue_full" };
    this.items.push({ ...item });
    await this.persist();
    return { ok: true };
  }

  /** 领取最早 pending 条目，置 running 并写 leaseUntil。 */
  async claim(nowMs: number): Promise<QueueItem | null> {
    const item = this.items
      .filter((it) => it.state === "pending")
      .sort((a, b) =>
        a.enqueuedAt < b.enqueuedAt ? -1 : a.enqueuedAt > b.enqueuedAt ? 1 : a.key < b.key ? -1 : 1,
      )[0];
    if (!item) return null;
    item.state = "running";
    item.attempts += 1;
    item.leaseUntil = nowMs + this.leaseMs;
    await this.persist();
    return { ...item };
  }

  async complete(key: string): Promise<void> {
    const item = this.items.find((it) => it.key === key);
    if (!item) return;
    item.state = "done";
    delete item.leaseUntil;
    await this.persist();
  }

  /** 失败重试：attempts<3 回 pending，否则 dead。 */
  async fail(key: string, reason: string): Promise<"pending" | "dead" | "missing"> {
    const item = this.items.find((it) => it.key === key);
    if (!item) return "missing";
    item.reason = reason;
    delete item.leaseUntil;
    if (item.attempts >= QUEUE_MAX_ATTEMPTS) item.state = "dead";
    else item.state = "pending";
    await this.persist();
    return item.state;
  }

  /** 过期租约回收：running 且 leaseUntil<=now 置回 pending。 */
  async recoverExpired(nowMs: number): Promise<number> {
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
  }

  /** 清理已完成条目（保留 pending/running/dead 供诊断）。 */
  async pruneDone(): Promise<number> {
    const before = this.items.length;
    this.items = this.items.filter((it) => it.state !== "done");
    if (this.items.length !== before) await this.persist();
    return before - this.items.length;
  }

  counts(): { pending: number; running: number; done: number; failed: number; dead: number } {
    const c = { pending: 0, running: 0, done: 0, failed: 0, dead: 0 };
    for (const it of this.items) c[it.state] += 1;
    return c;
  }

  /** 场景测试用：直接替换队列内容（仍经原子写）。 */
  async replaceAll(items: QueueItem[]): Promise<void> {
    this.items = items.map((it) => ({ ...it }));
    await this.persist();
  }
}

export function queueFilePath(homeDir: string): string {
  return path.join(homeDir, "queue", "queue.json");
}
