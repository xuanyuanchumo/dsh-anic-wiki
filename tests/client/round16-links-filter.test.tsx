// @vitest-environment jsdom
/**
 * 页面↔文档双向导航与清单关键词过滤前端回归（v0.15.0，FR-86/FR-87）。
 * 覆盖：MarkdownLite Wiki 内链、页面反链/文档关联页面、清单过滤条、面板透传与旧 Host 隐藏。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownLite, extractOutline } from "../../src/client/views/MarkdownLite";
import { KnowledgeBasePageViewer } from "../../src/client/views/KnowledgeBasePageViewer";
import { KnowledgeBaseDocumentViewer } from "../../src/client/views/KnowledgeBaseDocumentViewer";
import { KnowledgeBasePanel } from "../../src/client/views/KnowledgeBasePanel";
import { KB_LIST_QUERY_MAX_CHARS } from "../../src/shared/kb-list-filter";
import { kbDetail } from "./knowledge-settings-fixtures";
import type {
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
} from "../../src/shared/dto";

afterEach(cleanup);

const PAGE_DETAIL: KnowledgeBasePageDetailDto = {
  kbId: "general",
  pageId: "target",
  title: "目标页面",
  type: "concept",
  summary: "目标摘要",
  tags: [],
  aliases: [],
  updated: "2027-01-01T00:00:00Z",
  sources: [],
  body: "## 参见 [[other-page|另一页]]\n\n正文引用 [[third-page]]，代码 `[[ignored]]`。",
  bodyTruncated: false,
  degraded: [],
  backlinks: [{ pageId: "source", title: "来源页面", type: "skill" }],
};

const DOC_DETAIL: KnowledgeBaseDocumentDetailDto = {
  kbId: "general",
  docId: "0123456789abcdef",
  title: "说明文档",
  sourceName: "说明.md",
  sourceType: "file",
  sourceLabel: "说明.md",
  importedAt: "2027-01-01T00:00:00Z",
  chunkCount: 1,
  totalChars: 20,
  chunks: [
    { chunkId: 1, ordinal: 0, headingPath: "章节", content: "片段引用 [[third-page|第三页]]" },
  ],
  pagination: {
    page: 1,
    pageSize: 20,
    total: 1,
    totalPages: 1,
    hasPrev: false,
    hasNext: false,
  },
  degraded: [],
  relatedPages: [{ pageId: "source", title: "来源页面", type: "skill" }],
};

describe("MarkdownLite wiki links", () => {
  it("renders safe wiki links as buttons only with handler and keeps alias in outline", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <MarkdownLite text={"见 [[other-page|另一页]]"} onWikiLinkClick={onClick} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Wiki 页面 另一页" }));
    expect(onClick).toHaveBeenCalledWith("other-page");

    rerender(<MarkdownLite text={"见 [[other-page|另一页]]"} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/另一页/)).toBeTruthy();

    expect(extractOutline("## 标题 [[other-page|别名]]", "kb-md")[0]?.text).toBe("标题 别名");
  });

  it("does not turn code-block or invalid wiki tokens into buttons", () => {
    const onClick = vi.fn();
    render(
      <MarkdownLite
        text={"```\n[[other-page]]\n```\n`[[inline]]` [[Bad Target]]"}
        onWikiLinkClick={onClick}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/\[\[Bad Target\]\]/)).toBeTruthy();
  });
});

describe("page backlinks and document related pages", () => {
  it("opens wiki links and backlinks from page viewer", () => {
    const onOpenPage = vi.fn();
    render(
      <KnowledgeBasePageViewer
        selectedPageId="target"
        detail={PAGE_DETAIL}
        loading={false}
        err={null}
        onOpenPage={onOpenPage}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Wiki 页面 另一页" }));
    expect(onOpenPage).toHaveBeenCalledWith("other-page");
    fireEvent.click(screen.getByRole("button", { name: "反向链接：来源页面" }));
    expect(onOpenPage).toHaveBeenCalledWith("source");
  });

  it("hides backlink block for old host responses without field", () => {
    const { backlinks: _drop, ...legacy } = PAGE_DETAIL;
    render(
      <KnowledgeBasePageViewer
        selectedPageId="target"
        detail={legacy}
        loading={false}
        err={null}
      />,
    );
    expect(screen.queryByLabelText("反向链接")).toBeNull();
  });

  it("opens related pages and chunk wiki links from document viewer", () => {
    const onOpenPage = vi.fn();
    render(
      <KnowledgeBaseDocumentViewer
        selectedDocId={DOC_DETAIL.docId}
        detail={DOC_DETAIL}
        loading={false}
        err={null}
        onOpenPage={onOpenPage}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "关联页面：来源页面" }));
    expect(onOpenPage).toHaveBeenCalledWith("source");
    fireEvent.click(screen.getByRole("button", { name: "打开 Wiki 页面 第三页" }));
    expect(onOpenPage).toHaveBeenCalledWith("third-page");
  });
});

describe("knowledge base list filter", () => {
  it("submits keyword, clears it, and hides without pagination", () => {
    const onKeywordChange = vi.fn();
    const base = kbDetail("general");
    const pagination = {
      pages: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasPrev: false, hasNext: false },
      documents: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasPrev: false, hasNext: false },
    };
    const renderPanel = (keyword: string, withPagination: boolean) => (
      <KnowledgeBasePanel
        status={null}
        selectedKbId="general"
        detail={{ ...base, ...(withPagination ? { pagination } : {}) }}
        limit={20}
        limitOptions={[20]}
        loading={false}
        err={null}
        onSelectKb={() => undefined}
        onLimitChange={() => undefined}
        onRetry={() => undefined}
        onSearchKb={() => undefined}
        keyword={keyword}
        onKeywordChange={onKeywordChange}
      />
    );
    const { rerender } = render(renderPanel("", false));
    expect(screen.queryByLabelText("筛选知识库清单")).toBeNull();

    rerender(renderPanel("", true));
    const input = screen.getByLabelText("筛选知识库清单") as HTMLInputElement;
    expect(input.maxLength).toBe(KB_LIST_QUERY_MAX_CHARS);
    fireEvent.change(input, { target: { value: "  预算   规则 " } });
    fireEvent.click(screen.getByRole("button", { name: "筛选" }));
    expect(onKeywordChange).toHaveBeenCalledWith("  预算   规则 ");

    onKeywordChange.mockClear();
    rerender(renderPanel("预算 规则", true));
    expect(screen.getByText(/当前按“预算 规则”过滤/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(onKeywordChange).toHaveBeenCalledWith("");
  });
});
