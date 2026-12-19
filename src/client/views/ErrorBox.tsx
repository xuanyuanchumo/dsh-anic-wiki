/**
 * 统一错误框：只展示结构化 code、说明与可执行修复建议，不渲染堆栈。
 * 质量属性：FR-28、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";

export interface ErrorInfo {
  code: string;
  text: string;
  fix: string;
}

export function ErrorBox(props: { err: ErrorInfo; onRetry?: () => void }) {
  const { err, onRetry } = props;
  return (
    <div className={styles.error} role="alert">
      <div>
        <strong>错误 {err.code}</strong>：{err.text}
      </div>
      <div>建议：{err.fix}</div>
      {onRetry ? (
        <button type="button" className={chrome.button} onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}
