/**
 * 复制页面引用按钮：复制 `[[pageId]]` 并就地反馈复制结果。
 * 边界：仅只读复制与提示，状态按 pageId 派生，旧页面复制结果不会污染新页面。
 * 质量属性：FR-88、UX-02、MNT-01。
 */
import { useState } from "react";
import chrome from "./chrome.module.css";
import { copyToClipboard } from "./format";

export function PageCopyRefButton({ pageId }: { pageId: string }) {
  const [copyState, setCopyState] = useState<{ pageId: string; ok: boolean } | null>(null);
  const activeCopy = copyState && copyState.pageId === pageId ? copyState : null;
  const copyPageRef = async () => {
    const ok = await copyToClipboard(`[[${pageId}]]`);
    setCopyState({ pageId, ok });
  };
  return (
    <button
      type="button"
      className={chrome.button}
      aria-label={`复制页面引用 [[${pageId}]]`}
      onClick={() => void copyPageRef()}
    >
      <span>{activeCopy ? (activeCopy.ok ? "已复制引用" : "复制失败，请重试") : "复制引用"}</span>
    </button>
  );
}
