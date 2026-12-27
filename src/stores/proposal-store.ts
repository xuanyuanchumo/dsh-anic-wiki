/**
 * 提案存储（.proposals/*.json）。
 * 职责：原子保存提案、按 originRef 幂等查询、状态更新、配额/留存维护（过期、最旧清理、committed 留 20）、只读列表。
 * 边界：只写 vault 下 .proposals；不执行 Vault 正式提交；不读页面正文；写操作进程内串行。
 * 失败模式：配额满抛 AW_QUOTA_EXCEEDED；损坏 JSON 跳过并计数。
 * 质量属性：UP-06、REL-02、SEC-02。
 */
import path from "node:path";
import type { ProposalRecord } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { PROPOSALS_DIR, PROPOSAL_MAX } from "../contracts/constants";
import type { FileGuard } from "./file-guard";

export interface ProposalStoreOptions {
  retentionDays?: number | (() => number);
  maxCount?: number | (() => number);
  committedKeep?: number;
  now?: () => number;
}

export interface ProposalMaintenanceResult {
  expired: number;
  removed: number;
}

/** 单条提案 JSON 读取字节上限：正常提案远小于该值，防止损坏/恶意大文件拖垮列表与维护。 */
export const PROPOSAL_READ_MAX_BYTES = 512 * 1024;
const PROPOSAL_FILE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,79}$/i;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInt(raw: number, fallback: number, min = 1, max = 365): number {
  return Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.floor(raw))) : fallback;
}

function byCreatedDesc(a: ProposalRecord, b: ProposalRecord): number {
  const at = Date.parse(a.createdAt);
  const bt = Date.parse(b.createdAt);
  const ta = Number.isFinite(at) ? at : 0;
  const tb = Number.isFinite(bt) ? bt : 0;
  if (tb !== ta) return tb - ta;
  return a.proposalId < b.proposalId ? -1 : a.proposalId > b.proposalId ? 1 : 0;
}

export class ProposalStore {
  readonly dir: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    vaultDir: string,
    private readonly guard: FileGuard,
    private readonly options: ProposalStoreOptions = {},
  ) {
    this.dir = path.join(vaultDir, PROPOSALS_DIR);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private retentionDays(): number {
    const raw = this.options.retentionDays;
    const value = typeof raw === "function" ? raw() : (raw ?? 7);
    return positiveInt(value, 7, 1, 365);
  }

  private maxCount(): number {
    const raw = this.options.maxCount;
    const value = typeof raw === "function" ? raw() : (raw ?? PROPOSAL_MAX);
    return positiveInt(value, PROPOSAL_MAX, 1, 500);
  }

  private committedKeep(): number {
    return positiveInt(this.options.committedKeep ?? 20, 20, 0, 500);
  }

  private nowMs(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private fileOf(proposalId: string): string {
    if (!PROPOSAL_FILE_ID_RE.test(proposalId)) {
      throw new DomainError("AW_PATH_DENIED", "非法提案 ID", "使用字母数字与连字符的 proposalId");
    }
    return path.join(this.dir, `${proposalId}.json`);
  }

  private async listAllUnlocked(): Promise<ProposalRecord[]> {
    const files = (await this.guard.listDir(this.dir)).filter((f) => f.endsWith(".json"));
    const out: ProposalRecord[] = [];
    for (const file of files) {
      const fileId = file.slice(0, -5);
      if (!PROPOSAL_FILE_ID_RE.test(fileId)) continue;
      let text: string | undefined;
      try {
        text = await this.guard.readTextIfExists(path.join(this.dir, file), {
          maxBytes: PROPOSAL_READ_MAX_BYTES,
        });
      } catch {
        continue;
      }
      if (!text) continue;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (isRecordObject(parsed) && parsed.proposalId === fileId) {
          out.push(parsed as unknown as ProposalRecord);
        }
      } catch {
        // 损坏提案跳过；由 lint 报告
      }
    }
    return out.sort(byCreatedDesc);
  }

  async save(proposal: ProposalRecord): Promise<void> {
    return this.enqueue(async () => {
      await this.guard.ensureDir(this.dir);
      let existing = await this.listAllUnlocked();
      if (
        !existing.some((p) => p.proposalId === proposal.proposalId) &&
        existing.length >= this.maxCount()
      ) {
        await this.maintenanceUnlocked(this.nowMs());
        existing = await this.listAllUnlocked();
      }
      if (
        !existing.some((p) => p.proposalId === proposal.proposalId) &&
        existing.length >= this.maxCount()
      ) {
        throw new DomainError(
          "AW_QUOTA_EXCEEDED",
          `提案数量达到上限 ${this.maxCount()}`,
          "清理过期提案后重试",
        );
      }
      await this.guard.atomicWrite(
        this.fileOf(proposal.proposalId),
        `${JSON.stringify(proposal, null, 2)}\n`,
      );
    });
  }

  async get(proposalId: string): Promise<ProposalRecord | undefined> {
    const file = this.fileOf(proposalId);
    let text: string | undefined;
    try {
      text = await this.guard.readTextIfExists(file, { maxBytes: PROPOSAL_READ_MAX_BYTES });
    } catch {
      return undefined;
    }
    if (text === undefined) return undefined;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecordObject(parsed) && parsed.proposalId === proposalId) {
        return parsed as unknown as ProposalRecord;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  async listAll(): Promise<ProposalRecord[]> {
    return this.listAllUnlocked();
  }

  async findByOriginRef(originRef: string): Promise<ProposalRecord | undefined> {
    return (await this.listAll()).find((p) => p.originRef === originRef);
  }

  async updateStatus(
    proposalId: string,
    status: ProposalRecord["status"],
  ): Promise<ProposalRecord | undefined> {
    return this.enqueue(async () => {
      const proposal = await this.get(proposalId);
      if (!proposal) return undefined;
      const updated: ProposalRecord = { ...proposal, status };
      await this.guard.atomicWrite(
        this.fileOf(proposalId),
        `${JSON.stringify(updated, null, 2)}\n`,
      );
      return updated;
    });
  }

  async metadataForUi(
    limit: number,
    preloaded?: ProposalRecord[],
  ): Promise<
    Array<
      Pick<
        ProposalRecord,
        | "proposalId"
        | "kind"
        | "targetPageId"
        | "origin"
        | "status"
        | "summary"
        | "createdAt"
        | "sources"
        | "kbId"
      >
    >
  > {
    const all = preloaded ?? (await this.listAll());
    return all.slice(0, Math.max(1, limit)).map((p) => {
      const kbId = p.kbId ?? p.patch?.kbId;
      return {
        proposalId: p.proposalId,
        kind: p.kind,
        targetPageId: p.targetPageId,
        origin: p.origin,
        status: p.status,
        summary: p.summary,
        createdAt: p.createdAt,
        sources: p.sources,
        ...(kbId ? { kbId } : {}),
      };
    });
  }

  async pendingCount(): Promise<number> {
    return (await this.listAll()).filter((p) => p.status === "pending").length;
  }

  private async maintenanceUnlocked(nowMs: number): Promise<ProposalMaintenanceResult> {
    const all = await this.listAllUnlocked();
    let expired = 0;
    const current: ProposalRecord[] = [];
    for (const p of all) {
      const expiresMs = Date.parse(p.expiresAt);
      if (p.status === "pending" && (!Number.isFinite(expiresMs) || expiresMs <= nowMs)) {
        const updated: ProposalRecord = { ...p, status: "expired" };
        await this.guard.atomicWrite(
          this.fileOf(p.proposalId),
          `${JSON.stringify(updated, null, 2)}\n`,
        );
        current.push(updated);
        expired += 1;
      } else {
        current.push(p);
      }
    }
    const remove = new Set<string>();
    const cutoff = nowMs - this.retentionDays() * 86_400_000;
    for (const p of current) {
      const created = Date.parse(p.createdAt);
      if (p.status !== "committed" && Number.isFinite(created) && created < cutoff) {
        remove.add(p.proposalId);
      }
    }
    const committed = current.filter((p) => p.status === "committed").sort(byCreatedDesc);
    for (const p of committed.slice(this.committedKeep())) remove.add(p.proposalId);
    let remaining = current.filter((p) => !remove.has(p.proposalId));
    const max = this.maxCount();
    if (remaining.length > max) {
      const pruneable = remaining
        .filter((p) => p.status !== "committed")
        .sort((a, b) => -byCreatedDesc(a, b));
      for (const p of pruneable) {
        if (remaining.length <= max) break;
        remove.add(p.proposalId);
        remaining = remaining.filter((item) => item.proposalId !== p.proposalId);
      }
    }
    let removed = 0;
    for (const id of remove) {
      try {
        await this.guard.remove(this.fileOf(id));
        removed += 1;
      } catch {
        /* 清理失败不阻断维护 */
      }
    }
    return { expired, removed };
  }

  /** 维护：过期 pending 标 expired；按留存/配额/committed 保留策略清理旧提案。 */
  async maintenance(nowMs: number): Promise<ProposalMaintenanceResult> {
    return this.enqueue(() => this.maintenanceUnlocked(nowMs));
  }

  async expire(nowMs: number): Promise<number> {
    const res = await this.maintenance(nowMs);
    return res.expired;
  }
}
