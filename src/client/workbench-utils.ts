/**
 * 工作台纯工具：错误归一、中止识别、上限夹取与本地时钟字符串。
 * 边界：无 React 状态；不发起请求；不访问存储。
 * 质量属性：FR-28、MNT-01、RD-04。
 */
import { UiApiError } from "./api";
import type { ErrorInfo } from "./views/ErrorBox";
import { UI_MAX_SEARCH_RESULTS } from "../contracts/constants";
import { isValidMaxSearchResults } from "../shared/ui-api";

export type MutationOutcome<T = undefined> = { ok: true; value: T } | { ok: false; err: ErrorInfo };

/** 中止并清空 AbortController 引用（幂等）。 */
export function cancelController(ref: { current: AbortController | null }): void {
  const ac = ref.current;
  ref.current = null;
  ac?.abort();
}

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
  return isValidMaxSearchResults(value) ? value : UI_MAX_SEARCH_RESULTS;
}

export function clockNow(): string {
  try {
    return new Date().toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}

/** ISO 时间转本地可读文本；非法/空串返回原值裁剪，不抛异常。 */
export function formatLocalTime(iso: string): string {
  if (!iso) return "";
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso.slice(0, 32);
    return date.toLocaleString("zh-CN", { hour12: false });
  } catch {
    return iso.slice(0, 32);
  }
}

/**
 * 页签切换后的滚动复位：把可滚动祖先的 `scrollTop` 归零。
 * DSH 宿主与浏览器对焦点元素会调用 `scrollIntoView(block:"nearest")`，
 * 若不先复位会把刚聚焦的面板顶部推出视口，用户仍需手动上滚。
 * 边界：只接受具备 `scrollTop` 的可写对象；找不到可滚动祖先时静默返回。
 */
export function resetScrollTop(node: { scrollTop: number } | null | undefined): void {
  if (!node) return;
  try {
    node.scrollTop = 0;
  } catch {
    /* 只读或已卸载节点：不影响页签切换 */
  }
}

/**
 * 页签面板焦点策略：
 * - `keyboard`（方向键/Home/End）：焦点停在页签条上，符合 WAI-ARIA APG 的可选模式。
 * - `click`：把焦点移入新面板，避免键盘/读屏用户被留在已切换走的页签上。
 * - `programmatic`（按钮跳转、知识库卡片直达等）：同样移入面板。
 */
export type TabFocusMode = "keyboard" | "click" | "programmatic";

/** 点击/程序化切换才移动焦点；键盘导航保持页签条内部焦点。 */
export function shouldMoveFocusToPanel(mode: TabFocusMode): boolean {
  return mode !== "keyboard";
}
