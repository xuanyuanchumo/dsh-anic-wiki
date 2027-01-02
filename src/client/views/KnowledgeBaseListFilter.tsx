/**
 * 知识库清单关键词过滤条（v0.15.0，FR-87）。
 * 边界：仅在 Host 返回分页元数据（新版 /kb）且提供回调时渲染；旧 Host 自动隐藏。
 * 质量属性：UP-07、FR-87、MNT-01。
 */
import { useEffect, useId, useState, type FormEvent } from "react";
import type { KnowledgeBaseDetailDto } from "../../shared/dto";
import { KB_LIST_QUERY_MAX_CHARS, normalizeKbListKeyword } from "../../shared/kb-list-filter";
import flow from "./flow.module.css";

export interface KnowledgeBaseListFilterProps {
  active: KnowledgeBaseDetailDto;
  keyword: string;
  onKeywordChange?: (keyword: string) => void;
}

export function KnowledgeBaseListFilter(props: KnowledgeBaseListFilterProps) {
  const { active, keyword, onKeywordChange } = props;
  const inputId = useId();
  const [draft, setDraft] = useState(keyword);

  useEffect(() => {
    setDraft(keyword);
  }, [keyword]);

  if (!active.pagination || !onKeywordChange) return null;
  const normalizedDraft = normalizeKbListKeyword(draft);
  const unchanged = normalizedDraft === keyword;

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!unchanged) onKeywordChange(draft);
  };
  const clear = (): void => {
    setDraft("");
    if (keyword !== "") onKeywordChange("");
  };

  return (
    <form
      className={flow.filters}
      role="search"
      aria-label="知识库清单关键词过滤"
      onSubmit={submit}
    >
      <div className={flow.filterRow}>
        <label className={flow.filterLabel} htmlFor={inputId}>
          筛选清单
        </label>
        <input
          id={inputId}
          type="search"
          className={flow.listFilterInput}
          value={draft}
          maxLength={KB_LIST_QUERY_MAX_CHARS}
          placeholder="标题 / ID / 摘要 / 类型，多个词空格分隔"
          aria-label="筛选知识库清单"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className={flow.chipButton} disabled={unchanged}>
          筛选
        </button>
        {draft || keyword ? (
          <button type="button" className={flow.chipButton} onClick={clear}>
            清除
          </button>
        ) : null}
      </div>
      {keyword ? (
        <span className={flow.listFilterHint}>
          当前按“{keyword}”过滤页面与文档清单；分类计数与流转阶段仍基于全库。
        </span>
      ) : null}
    </form>
  );
}
