/**
 * 检索页签连接器（v0.20.0 从 workbench.tsx 抽出）：把工作台检索域状态装配为 SearchPanel props。
 * 边界：不持有状态、不发起请求；仅做视图模型适配，保持 workbench.tsx 行数与职责边界。
 * 质量属性：FR-28、FR-92、FR-93、MNT-01。
 */
import type { SearchContextFilters } from "../api-types";
import { SearchPanel, type SearchPanelProps } from "./SearchPanel";

export interface SearchTabModel {
  query: SearchPanelProps["query"];
  setQuery: SearchPanelProps["onQueryChange"];
  searchLimit: SearchPanelProps["limit"];
  maxResults: SearchPanelProps["maxResults"];
  changeSearchLimit: SearchPanelProps["onLimitChange"];
  runSearch: SearchPanelProps["onSubmit"];
  searchLoading: SearchPanelProps["loading"];
  searchResult: SearchPanelProps["result"];
  lastQuery: SearchPanelProps["explainQuery"];
  searchErr: SearchPanelProps["err"];
  retrySearch: SearchPanelProps["onRetry"];
  kbFilter: string;
  changeKbFilter: NonNullable<SearchPanelProps["onKbFilterChange"]>;
  sourceTypeFilter: string;
  changeSourceTypeFilter: NonNullable<SearchPanelProps["onSourceTypeFilterChange"]>;
  pageTypeFilter: string;
  changePageTypeFilter: NonNullable<SearchPanelProps["onPageTypeFilterChange"]>;
  searchContext: SearchContextFilters;
  changeSearchContext: (next: SearchContextFilters) => void;
  clearSearchContext: () => void;
  changeSearchPage: NonNullable<SearchPanelProps["onPageChange"]>;
  openDocumentInKb: NonNullable<SearchPanelProps["onOpenSource"]>;
  openPageInKb: NonNullable<SearchPanelProps["onOpenPage"]>;
}

export interface SearchTabProps {
  wb: SearchTabModel;
  idPrefix: string;
  kbOptions: ReadonlyArray<{ id: string; label: string }>;
}

export function SearchTab(props: SearchTabProps) {
  const { wb, idPrefix, kbOptions } = props;
  return (
    <SearchPanel
      idPrefix={idPrefix}
      query={wb.query}
      onQueryChange={wb.setQuery}
      limit={wb.searchLimit}
      maxResults={wb.maxResults}
      onLimitChange={wb.changeSearchLimit}
      onSubmit={wb.runSearch}
      loading={wb.searchLoading}
      result={wb.searchResult}
      explainQuery={wb.lastQuery}
      err={wb.searchErr}
      onRetry={wb.retrySearch}
      kbFilter={wb.kbFilter}
      kbOptions={kbOptions}
      onKbFilterChange={wb.changeKbFilter}
      sourceTypeFilter={wb.sourceTypeFilter}
      onSourceTypeFilterChange={wb.changeSourceTypeFilter}
      pageTypeFilter={wb.pageTypeFilter}
      onPageTypeFilterChange={wb.changePageTypeFilter}
      contextFilters={wb.searchContext}
      onContextFiltersChange={wb.changeSearchContext}
      onContextClear={wb.clearSearchContext}
      onOpenSource={wb.openDocumentInKb}
      onOpenPage={wb.openPageInKb}
      onPageChange={wb.changeSearchPage}
    />
  );
}
