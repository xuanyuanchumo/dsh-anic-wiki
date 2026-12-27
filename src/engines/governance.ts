/**
 * 治理引擎：反馈记录（只存哈希，不存原文）与统计计数。
 * 职责：awiki_feedback 的核心；向观测通道发脱敏枚举事件。
 * 边界：不做权限/审批决策；不写 Vault；反馈类型清单从 shared/guards-core 唯一真相源派生。
 * 失败模式：纯内存记录不可用存储时仍返回 recorded:true（事件尽力发出）。
 * 质量属性：FR-21、OBS-07、SEC-03、MNT-01。
 */
import type { ActivityEvent } from "../contracts/events";
import { noteHash, redact } from "../core/redact";
import { FEEDBACK_KIND_LIST, type FeedbackKind } from "../shared/guards-core";

export type { FeedbackKind } from "../shared/guards-core";

/** 反馈类型清单（再导出唯一真相源，保持既有 import 兼容）。 */
export const FEEDBACK_KINDS = FEEDBACK_KIND_LIST;

export interface FeedbackRecord {
  kind: FeedbackKind;
  targetId: string;
  noteHash: string;
  createdAt: string;
}

export class GovernanceEngine {
  private records: FeedbackRecord[] = [];

  constructor(
    private readonly now: () => Date,
    private readonly emit?: (event: ActivityEvent) => void,
  ) {}

  recordFeedback(kind: FeedbackKind, targetId: string, note = ""): FeedbackRecord {
    const hash = noteHash(redact(note));
    const record: FeedbackRecord = {
      kind,
      targetId: redact(targetId).slice(0, 120),
      noteHash: hash,
      createdAt: this.now().toISOString(),
    };
    this.records.push(record);
    if (this.records.length > 500) this.records.shift();
    this.emit?.({
      ts: record.createdAt,
      type: "feedback",
      kind,
      targetId: record.targetId,
      noteHash: hash,
    });
    return record;
  }

  listFeedback(): FeedbackRecord[] {
    return this.records.map((r) => ({ ...r }));
  }
}
