/**
 * 提案存储（.proposals/*.json）。
 * 职责：原子保存提案、按 originRef 幂等查询、状态更新、过期清理、只读列表。
 * 边界：只写 vault 下 .proposals；不执行 Vault 正式提交；不读页面正文。
 * 失败模式：配额满抛 AW_QUOTA_EXCEEDED；损坏 JSON 跳过并计数。
 * 质量属性：UP-06、REL-02、SEC-02。
 */
import path from "node:path";
import type { ProposalRecord } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { PROPOSALS_DIR, PROPOSAL_MAX } from "../contracts/constants";
import type { FileGuard } from "./file-guard";

export class ProposalStore {
  readonly dir: string;

  constructor(
    vaultDir: string,
    private readonly guard: FileGuard,
  ) {
    this.dir = path.join(vaultDir, PROPOSALS_DIR);
  }

  private fileOf(proposalId: string): string {
    if (!/^[a-z0-9][a-z0-9-_]{0,79}$/i.test(proposalId)) {
      throw new DomainError("AW_PATH_DENIED", "非法提案 ID", "使用字母数字与连字符的 proposalId");
    }
    return path.join(this.dir, `${proposalId}.json`);
  }

  async save(proposal: ProposalRecord): Promise<void> {
    await this.guard.ensureDir(this.dir);
    const existing = await this.listAll();
    if (
      !existing.some((p) => p.proposalId === proposal.proposalId) &&
      existing.length >= PROPOSAL_MAX
    ) {
      throw new DomainError(
        "AW_QUOTA_EXCEEDED",
        `提案数量达到上限 ${PROPOSAL_MAX}`,
        "清理过期提案后重试",
      );
    }
    await this.guard.atomicWrite(
      this.fileOf(proposal.proposalId),
      `${JSON.stringify(proposal, null, 2)}\n`,
    );
  }

  async get(proposalId: string): Promise<ProposalRecord | undefined> {
    const text = await this.guard.readTextIfExists(this.fileOf(proposalId));
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as ProposalRecord;
    } catch {
      return undefined;
    }
  }

  async listAll(): Promise<ProposalRecord[]> {
    const files = (await this.guard.listDir(this.dir)).filter((f) => f.endsWith(".json"));
    const out: ProposalRecord[] = [];
    for (const file of files) {
      const text = await this.guard.readTextIfExists(path.join(this.dir, file));
      if (!text) continue;
      try {
        const parsed = JSON.parse(text) as ProposalRecord;
        if (parsed && typeof parsed.proposalId === "string") out.push(parsed);
      } catch {
        // 损坏提案跳过；由 lint 报告
      }
    }
    return out.sort(
      (a, b) =>
        (b.createdAt < a.createdAt ? -1 : b.createdAt > a.createdAt ? 1 : 0) ||
        (a.proposalId < b.proposalId ? -1 : a.proposalId > b.proposalId ? 1 : 0),
    );
  }

  async findByOriginRef(originRef: string): Promise<ProposalRecord | undefined> {
    return (await this.listAll()).find((p) => p.originRef === originRef);
  }

  async updateStatus(
    proposalId: string,
    status: ProposalRecord["status"],
  ): Promise<ProposalRecord | undefined> {
    const proposal = await this.get(proposalId);
    if (!proposal) return undefined;
    const updated: ProposalRecord = { ...proposal, status };
    await this.guard.atomicWrite(this.fileOf(proposalId), `${JSON.stringify(updated, null, 2)}\n`);
    return updated;
  }

  async metadataForUi(
    limit: number,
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
      >
    >
  > {
    const all = await this.listAll();
    return all.slice(0, Math.max(1, limit)).map((p) => ({
      proposalId: p.proposalId,
      kind: p.kind,
      targetPageId: p.targetPageId,
      origin: p.origin,
      status: p.status,
      summary: p.summary,
      createdAt: p.createdAt,
      sources: p.sources,
    }));
  }

  async pendingCount(): Promise<number> {
    return (await this.listAll()).filter((p) => p.status === "pending").length;
  }

  async expire(nowMs: number): Promise<number> {
    let count = 0;
    for (const p of await this.listAll()) {
      if (p.status === "pending" && Date.parse(p.expiresAt) <= nowMs) {
        await this.updateStatus(p.proposalId, "expired");
        count += 1;
      }
    }
    return count;
  }
}
