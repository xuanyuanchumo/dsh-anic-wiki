/**
 * 时间衰减评分（数学模型 §6.3）。
 * 职责：2^(-Δt/(daysBack·86400))，窗口外为 0；时间词检测。
 * 边界：纯函数，now 必须注入。
 * 失败模式：非法时间戳返回 0，不抛错。
 * 质量属性：REL-04、UP-04。
 */
import { TEMPORAL_DAYS } from "../contracts/constants";

export function temporalScore(updatedIso: string, nowMs: number, daysBack = TEMPORAL_DAYS): number {
  const updated = Date.parse(updatedIso);
  if (
    !Number.isFinite(updated) ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(daysBack) ||
    daysBack <= 0
  )
    return 0;
  const delta = Math.max(0, nowMs - updated) / (daysBack * 86_400_000);
  if (delta > 1) return 0;
  return Math.round(Math.pow(2, -delta) * 1e6) / 1e6;
}

const TIME_WORDS = /最近|近期|今天|昨天|本周|上周|时间|日期|最新|recent|today|yesterday|week/i;

export function isTemporalQuery(query: string): boolean {
  return TIME_WORDS.test(query);
}

export function localDateKey(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
