/**
 * 工作台纯工具：错误归一、中止识别、上限夹取与本地时钟字符串。
 * 边界：无 React 状态；不发起请求；不访问存储。
 * 质量属性：FR-28、MNT-01、RD-04。
 */
import { UiApiError } from "./api";
import type { ErrorInfo } from "./views/ErrorBox";
import { UI_MAX_SEARCH_RESULTS } from "../contracts/constants";

export function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof UiApiError) return { code: err.code, text: err.message, fix: err.fix };
  if (err instanceof Error && err.name === "AbortError")
    return { code: "ABORTED", text: "请求已取消", fix: "重新加载" };
  return {
    code: "AW_INTERNAL",
    text: "工作台遇到未预期错误",
    fix: "点击刷新；若持续失败请查看宿主日志",
  };
}

export function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export function clampMaxResults(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return UI_MAX_SEARCH_RESULTS;
  return Math.max(1, Math.min(UI_MAX_SEARCH_RESULTS, Math.floor(value)));
}

export function clockNow(): string {
  try {
    return new Date().toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}
