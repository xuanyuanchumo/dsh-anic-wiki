/**
 * Error Book 五阶段自动机（数学模型 §9.2）与持久化（数据与存储设计 §6）。
 * 职责：错误项幂等合并（errorId 哈希）、阶段迁移、开放约束查询、复验关闭、原子落盘。
 * 边界：不修复页面、不直接写 Vault 页面；仅在给定 guard/filePath 时写自有 errorbook.json。
 * 失败模式：closed 不可再迁移；非法阶段迁移抛 AW_BAD_REQUEST；损坏文件备份后清空；单次写入失败经 flush 抛出。
 * 质量属性：UP-07、REL-04、MNT-02。
 */
import { DomainError } from "../contracts/errors";
import { ERRORBOOK_MAX } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import type { FileGuard } from "./file-guard";

export const ERROR_STAGES = [
  "discover",
  "attribute",
  "constrain",
  "inject",
  "verify_close",
  "closed",
] as const;
export type ErrorStage = (typeof ERROR_STAGES)[number];
export type ErrorStatus = "open" | "closed";

export interface ErrorBookEntry {
  errorId: string;
  errorType: string;
  pageId: string;
  detail: string;
  detailHash: string;
  stage: ErrorStage;
  constraint: string;
  status: ErrorStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface ErrorBookOptions {
  guard: FileGuard;
  filePath: string;
}

interface ErrorBookFile {
  schemaVersion: 1;
  errors: Array<Record<string, unknown>>;
}

export function errorIdOf(errorType: string, pageId: string, detail: string): string {
  const detailHash = sha256Hex(detail).slice(0, 16);
  return sha256Hex(`${errorType}|${pageId}|${detailHash}`).slice(0, 12);
}

function isStage(value: unknown): value is ErrorStage {
  return typeof value === "string" && (ERROR_STAGES as readonly string[]).includes(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseEntry(raw: unknown): ErrorBookEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isStage(r.stage) || typeof r.errorType !== "string") return null;
  const pageId = str(r.targetPageId) || str(r.pageId);
  const detail = str(r.detail);
  if (!pageId && !detail) return null;
  const stage = r.stage;
  const createdAt = str(r.createdAt);
  const closed = stage === "closed";
  return {
    errorId: str(r.errorId) || errorIdOf(r.errorType, pageId, detail),
    errorType: r.errorType,
    pageId,
    detail,
    detailHash: str(r.detailHash) || sha256Hex(detail).slice(0, 16),
    stage,
    constraint: str(r.constraint),
    status: closed ? "closed" : "open",
    createdAt,
    updatedAt: str(r.updatedAt) || createdAt,
    closedAt: closed ? (typeof r.closedAt === "string" ? r.closedAt : null) : null,
  };
}

export class ErrorBookStore {
  private entries = new Map<string, ErrorBookEntry>();
  private loaded = false;
  private pending = false;
  private lastError: unknown;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(private readonly options?: ErrorBookOptions) {}

  /** 从 errorbook.json 恢复；损坏文件备份为 .corrupt-<ts> 后清空重建。 */
  async load(nowIso = new Date().toISOString()): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const target = this.options;
    if (!target) return;
    const text = await target.guard.readTextIfExists(target.filePath);
    if (text === undefined) return;
    try {
      const parsed = JSON.parse(text) as Partial<ErrorBookFile>;
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.errors)) {
        throw new Error("bad errorbook shape");
      }
      for (const raw of parsed.errors) {
        const entry = parseEntry(raw);
        if (entry) this.entries.set(entry.errorId, entry);
      }
      this.trimToCap();
    } catch {
      const stamp = nowIso.replace(/[^0-9]/g, "").slice(0, 14);
      await target.guard.atomicWrite(`${target.filePath}.corrupt-${stamp}`, text);
      this.entries.clear();
      await this.writeSnapshot();
    }
  }

  add(errorType: string, pageId: string, detail: string, nowIso: string): ErrorBookEntry {
    const errorId = errorIdOf(errorType, pageId, detail);
    const existing = this.entries.get(errorId);
    if (existing) {
      if (existing.stage !== "closed") return { ...existing };
      // 已关闭条目再次被 lint/编译发现：新证据重开一轮 Discover，closed 仍不可经 advance 迁移。
      existing.stage = "discover";
      existing.status = "open";
      existing.constraint = "";
      existing.closedAt = null;
      existing.updatedAt = nowIso;
      this.schedulePersist();
      return { ...existing };
    }
    const entry: ErrorBookEntry = {
      errorId,
      errorType,
      pageId,
      detail,
      detailHash: sha256Hex(detail).slice(0, 16),
      stage: "discover",
      constraint: "",
      status: "open",
      createdAt: nowIso,
      updatedAt: nowIso,
      closedAt: null,
    };
    this.entries.set(errorId, entry);
    this.trimToCap();
    this.schedulePersist();
    return { ...entry };
  }

  advance(
    errorId: string,
    to: ErrorStage,
    constraint: string | undefined,
    nowIso: string,
  ): ErrorBookEntry {
    const entry = this.require(errorId);
    if (entry.stage === "closed")
      throw new DomainError("AW_BAD_REQUEST", "closed 条目不可再迁移", "重新 lint 生成新条目");
    const from = ERROR_STAGES.indexOf(entry.stage);
    const target = ERROR_STAGES.indexOf(to);
    if (target !== from + 1 && to !== "discover") {
      throw new DomainError(
        "AW_BAD_REQUEST",
        `非法阶段迁移 ${entry.stage} -> ${to}`,
        "按五阶段顺序推进",
      );
    }
    if (to === "verify_close" && !(constraint ?? entry.constraint).trim()) {
      throw new DomainError("AW_BAD_REQUEST", "未关闭条目必须有非空 constraint", "先写入修复约束");
    }
    entry.stage = to;
    if (constraint !== undefined) entry.constraint = constraint;
    if (to === "discover" && constraint === undefined) entry.constraint = "";
    if (to === "closed") {
      entry.status = "closed";
      entry.closedAt = nowIso;
    } else {
      entry.status = "open";
      entry.closedAt = null;
    }
    entry.updatedAt = nowIso;
    this.schedulePersist();
    return { ...entry };
  }

  /** 推进到最远合法阶段：为发现项写入约束并注入（lint fix 生成提案时使用）。 */
  openConstraint(errorId: string, constraint: string, nowIso: string): ErrorBookEntry {
    let entry = this.require(errorId);
    for (const next of ["attribute", "constrain", "inject"] as const) {
      if (entry.stage === next) continue;
      if (ERROR_STAGES.indexOf(entry.stage) < ERROR_STAGES.indexOf(next)) {
        entry = this.advance(errorId, next, next === "constrain" ? constraint : undefined, nowIso);
      }
    }
    if (!entry.constraint.trim()) entry = this.advance(errorId, "constrain", constraint, nowIso);
    return entry;
  }

  /** 复验通过：verify_close -> closed。 */
  close(errorId: string, nowIso: string): ErrorBookEntry {
    const entry = this.require(errorId);
    if (entry.stage === "closed") return { ...entry };
    if (entry.stage !== "verify_close")
      throw new DomainError(
        "AW_BAD_REQUEST",
        "仅 verify_close 阶段可关闭",
        "先推进到 verify_close",
      );
    return this.advance(errorId, "closed", undefined, nowIso);
  }

  /** 复验通过：沿合法五阶段顺序推进至 verify_close 并关闭（已关闭条目直接返回）。 */
  resolve(errorId: string, constraint: string | undefined, nowIso: string): ErrorBookEntry {
    let entry = this.require(errorId);
    if (entry.stage === "closed") return { ...entry };
    const fallback = constraint?.trim() || "复核通过：问题不再出现";
    const step = (to: ErrorStage, text?: string): void => {
      if (ERROR_STAGES.indexOf(entry.stage) < ERROR_STAGES.indexOf(to)) {
        entry = this.advance(errorId, to, text, nowIso);
      }
    };
    step("attribute");
    step("constrain", constraint?.trim() || entry.constraint.trim() || fallback);
    step("inject");
    step("verify_close", entry.constraint.trim() || fallback);
    return this.close(errorId, nowIso);
  }

  /** 等待所有排队中的持久化写入完成；写入失败时抛出最近一次错误。 */
  async flush(): Promise<void> {
    while (this.pending) await this.persistChain;
    await this.persistChain;
    if (this.lastError !== undefined) {
      const err = this.lastError;
      this.lastError = undefined;
      throw err;
    }
  }

  private require(errorId: string): ErrorBookEntry {
    const entry = this.entries.get(errorId);
    if (!entry)
      throw new DomainError("AW_NOT_FOUND", "Error Book 条目不存在", "先通过 lint 发现错误");
    return entry;
  }

  /** 超过上限时优先淘汰最旧的已关闭条目，仍超限则淘汰最旧条目。 */
  private trimToCap(): void {
    while (this.entries.size > ERRORBOOK_MAX) {
      const all = Array.from(this.entries.values());
      const pool = all.filter((e) => e.status === "closed");
      const candidates = pool.length > 0 ? pool : all;
      candidates.sort(
        (a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.errorId.localeCompare(b.errorId),
      );
      this.entries.delete(candidates[0]!.errorId);
    }
  }

  private schedulePersist(): void {
    if (!this.options) return;
    this.pending = true;
    this.persistChain = this.persistChain
      .then(async () => {
        if (!this.pending) return;
        this.pending = false;
        await this.writeSnapshot();
      })
      .catch((err: unknown) => {
        this.lastError = err;
      });
  }

  private async writeSnapshot(): Promise<void> {
    const target = this.options;
    if (!target) return;
    const data: ErrorBookFile = {
      schemaVersion: 1,
      errors: this.list().map((e) => ({
        errorId: e.errorId,
        stage: e.stage,
        errorType: e.errorType,
        targetPageId: e.pageId,
        detail: e.detail,
        constraint: e.constraint,
        status: e.status,
        createdAt: e.createdAt,
        closedAt: e.closedAt,
      })),
    };
    await target.guard.atomicWrite(target.filePath, `${JSON.stringify(data, null, 2)}\n`);
  }

  list(): ErrorBookEntry[] {
    return Array.from(this.entries.values())
      .map((e) => ({ ...e }))
      .sort((a, b) => (a.errorId < b.errorId ? -1 : a.errorId > b.errorId ? 1 : 0));
  }

  open(): ErrorBookEntry[] {
    return this.list().filter((e) => e.stage !== "closed");
  }

  openCount(): number {
    return this.open().length;
  }
}
