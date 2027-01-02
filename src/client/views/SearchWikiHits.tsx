/**
 * 统一检索的 Wiki 页面命中区（v0.14.0 从 SearchPanel 拆分）。
 * 边界：只渲染命中列表与“打开页面”回调；不发起请求、不持有状态。
 */
import styles from "../workbench.module.css";
import flow from "./flow.module.css";
import chrome from "./chrome.module.css";
import type { SearchResultDto } from "../../shared/dto";
import { PAGE_TYPE_LABELS } from "../../shared/page-types";

export interface SearchWikiHitsProps {
  result: SearchResultDto;
  wikiItems: NonNullable<SearchResultDto["wikiItems"]>;
  wikiEnabled: boolean;
  kbFilter: string;
  kbOptions: ReadonlyArray<{ id: string; label: string }>;
  onOpenPage?: (kbId: string, pageId: string) => void;
}

export function SearchWikiHits(props: SearchWikiHitsProps) {
  const { result, wikiItems, wikiEnabled, kbFilter, kbOptions, onOpenPage } = props;
  if (!wikiEnabled || wikiItems.length === 0) return null;
  return (
    <section className={flow.subSection} aria-label="Wiki 页面命中">
      <div className={flow.subHead}>
        <h4 className={flow.subTitle}>Wiki 页面命中</h4>
        <span className={styles.subtle}>
          本页 {wikiItems.length} 条 · 共 {result.wikiTotal ?? wikiItems.length} 条命中
        </span>
      </div>
      <ul className={styles.list}>
        {wikiItems.map((page) => {
          const pageKb = page.kbId ?? (kbFilter !== "all" ? kbFilter : undefined);
          const canOpen =
            pageKb !== undefined &&
            onOpenPage !== undefined &&
            (kbOptions.length === 0 || kbOptions.some((kb) => kb.id === pageKb));
          return (
            <li key={`${pageKb ?? "unknown"}|${page.pageId}`} className={styles.item}>
              <div className={styles.itemHead}>
                <span className={flow.itemTitle}>{page.title}</span>
                <span className={styles.itemActions}>
                  <span className={styles.badge}>{PAGE_TYPE_LABELS[page.type] ?? page.type}</span>
                  <span className={styles.badge}>score {page.score.toFixed(3)}</span>
                  {canOpen ? (
                    <button
                      type="button"
                      className={chrome.smallButton}
                      aria-label={`打开页面 ${page.title}`}
                      onClick={() => onOpenPage(pageKb, page.pageId)}
                    >
                      打开页面
                    </button>
                  ) : null}
                </span>
              </div>
              {page.summary ? <div className={styles.snippet}>{page.summary}</div> : null}
              <div className={styles.subtle}>
                <span className={styles.mono}>{page.pageId}</span>
                {pageKb ? ` · 知识库 ${pageKb}` : ""}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
