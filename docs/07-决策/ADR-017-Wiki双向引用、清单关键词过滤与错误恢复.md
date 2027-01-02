---
title: ADR-017 Wiki 双向引用、清单统一关键词过滤与错误恢复
doc_id: adr-017
status: accepted
version: 0.16.0
updated: 2027-01-02
owner: architecture
source_of_truth:
  - docs/doc-manifest.json
derived_from:
  - docs/07-决策/ADR-016-中文文件名与统一知识流转.md
---

# ADR-017：Wiki 双向引用、清单统一关键词过滤与错误恢复

- **状态**：已接受（2027-01-02，第十六轮，v0.15.0）
- **关联**：FR-86、FR-87、UC-42、UC-43；[ADR-016](ADR-016-中文文件名与统一知识流转.md)、[数据与存储设计 §28](../02-总体设计/02-数据与存储设计.md)、[核心算法 §10.24](../03-详细设计/02-核心算法与工具设计.md)、[数学模型 §23](../03-详细设计/03-数学模型与算法规格.md)、[宿主契约 §32](../03-详细设计/01-宿主集成与契约设计.md)

## 1. 背景

第十六轮审计以已发布的 v0.14.0 为基线，继续检查知识库列表/阅读器与统一流转链路中的割裂点：

1. **Wiki 内链不可导航**：页面正文与编译产物中的 `[[pageId]]` / `[[pageId|别名]]` 在 `MarkdownLite` 中仅作为纯文本，阅读器无法点击跳转；页面详情没有“被哪些页面引用”的反向链接，文档详情也没有“哪些页面引用此文档”的关联页面，知识网络在 UI 上只读不可走通。
2. **清单缺少统一关键词过滤**：`/kb` 只有 `pageType/docType` 分类筛选，页面与文档清单无法按标题、ID、摘要、类型或来源名做多词过滤；集合较大时分页难以定位目标条目。
3. **旧错误态锁死跨视图入口**：`openKbPage` / `ensureKb` 在 `kbDetail === null && kbErr !== null` 时不会重新请求，用户从检索/召回/提案跨视图打开同一知识库可能停在旧错误提示，无法恢复。
4. **面板行数逼近上限**：`KnowledgeBasePanel.tsx` 已 340 行，继续接入筛选条与阅读器回调会超过 350 行门禁。
5. **旧 Host/旧客户端兼容**：新增字段与查询参数必须全部可选，旧 Host 缺字段时客户端隐藏新区块，旧客户端忽略新增字段。

## 2. 决策

### 2.1 Wiki 内链与双向引用导航（FR-86）

- **共享解析规则单一来源**：新增 `src/shared/wiki-links.ts`，定义 `WIKI_LINK_PAGE_ID_RE`、`WIKI_LINK_LABEL_MAX_CHARS=80`、`WIKI_LINK_TOKEN_SOURCE`（捕获组组合）、`WIKI_LINK_INLINE_SOURCE`（非捕获组合源）、`parseWikiLinkToken`（别名空白压缩/码点截断，空别名回退 `pageId`）、`extractWikiLinkPageIds`（先移除 ``` 围栏代码与行内代码，再全局匹配去重保序）。`src/shared/document-page-links.ts` 定义 `sourceRefersToDocument` / `pageReferencesDocument`（`docId#chunk`、`docId@hash`、直接相等、相对路径后缀匹配绝对 `sourcePath/sourceName`，兼容旧 `{docId}` 对象来源但不读取其它字段）与 `isValidWikiPageId`。
- **Markdown 安全渲染**：`MarkdownLite` 新增可选 `onWikiLinkClick?: (pageId: string) => void`；组合正则使用非捕获的 `WIKI_LINK_INLINE_SOURCE`，仅在合法 token 且提供回调时渲染 `<button>`（样式 `.mdWikiLink`，复用引用按钮焦点环语义），否则显示别名/目标纯文本；标题大纲把内链显示为别名/目标；代码块不解析内链；不引入 `dangerouslySetInnerHTML` 或非 HTTP(S) 链接。
- **页面反链**：`GET /kb/page` 响应 `KnowledgeBasePageDetailDto` 新增可选 `backlinks?: KnowledgeBaseRelatedPageDto[]`（`{ pageId; title; type }`）；Host 侧 `loadPageBacklinks` 扫描同库其它页面正文中指向当前页的 `[[pageId]]`，排除自引用与代码片段，结果按 `pageId` 排序、上限 20 条；仅投影白名单字段，不返回来源路径/正文；`listPages` 失败时 fail-soft 返回空数组，不阻断页面详情。`KnowledgeBasePageViewer` 渲染“反向链接”区块（无字段时隐藏，空数组显示“暂无同库页面引用本页”，可点击回调 `onOpenPage`）。页面正文内 `[[pageId|别名]]` 同样通过 `onWikiLinkClick` 打开目标页。
- **文档关联页面**：`GET /kb/document` 响应 `KnowledgeBaseDocumentDetailDto` 新增可选 `relatedPages?: KnowledgeBaseRelatedPageDto[]`；Host 侧 `loadDocumentRelatedPages` 用 `pageReferencesDocument` 反查同库页面 `sources` 并投影为 `{ pageId; title; type }`（上限 20、按 `pageId` 排序、不暴露 `sourcePath`/`sourceName`）；文档片段内 `[[pageId]]` 内链与关联页面按钮均透传 `onOpenPage`。逻辑抽取到 `src/host/console-kb-links.ts`，保持 `console-kb.ts` / `console-kb-documents.ts` 行数与职责边界。
- **统一 DTO 与守卫兼容**：`KnowledgeBaseRelatedPageDto` 定义在 `src/shared/kb-dto.ts` 并由 `dto.ts` 重导出；两个字段均可选，不改变旧响应结构；仅在服务端输出白名单字段。

### 2.2 知识库页面/文档清单统一关键词过滤（FR-87）

- **查询参数**：`GET /kb` 新增 `q`（max 120 码点，按 `Array.from(raw.trim()).length` 校验，超长返回 400 `{ error: "invalid_filter" }`；空白/空串视为无过滤）；`KnowledgeBaseDetailFilters` 新增可选 `keyword?: string`，`kbDetailQueryParams` 在 `filters.keyword` 非空时追加 `q`。
- **匹配模型**：共享 `src/shared/kb-list-filter.ts` 提供 `KB_LIST_QUERY_MAX_CHARS=120`、`normalizeKbListKeyword`（空白压缩、trim、码点截断）、`matchesKbListKeyword`（空关键词恒真；空白分词后所有 token 必须分别命中任一字段的子串，大小写不敏感）。页面字段为 `pageId/title/summary/type/中文类型标签`，文档字段为 `docId/sourceName/sourceType/中文来源标签`。
- **组合与分页语义**：先与 `pageType`/`docType` 分类筛选叠加（AND），再分别对页面/文档清单独立分页；`pagination.pages.total` / `pagination.documents.total` 为过滤后总数，`truncated` 基于过滤后长度；`classification` 与 `flow` 仍基于全量库数据，不受关键词影响。
- **客户端状态与 UI**：`use-kb-detail` 新增 `kbKeyword` 状态与 `changeKbKeyword`（规范化后重置页面/文档分页并以当前分类条件重查）；切库/回退/重置时清空关键词；所有 `loadKbDetail` 调用（切库、翻页、分类切换、上限调整、刷新全部、错误重试）透传当前关键词；`use-workbench.ts#refreshAll` 同步传参。新增独立 `KnowledgeBaseListFilter.tsx`（表单输入 `aria-label="筛选知识库清单"`、`maxLength=120`、筛选/清除按钮、当前过滤提示；仅在 `active.pagination` 存在且提供回调时渲染，旧 Host 自动隐藏），`KnowledgeBasePanel` 通过 `keyword`/`onKeywordChange` 透传。面板概况头部拆出 `KnowledgeBaseOverview.tsx` 使面板保持 ≤350 行。

### 2.3 错误恢复与细节修复

- **跨视图错误恢复**：`ensureKb` / `openKbPage` 在目标知识库为同一选中库、详情为空且无在途请求时（包括此前 `kbErr` 存在）清除错误并重新加载详情，避免旧错误态阻止从检索/召回/提案跳转进入阅读器；切库仍重置分类/关键词/分页/阅读器状态。
- **检索 Wiki 命中 key 去重**：`SearchWikiHits` 的列表 key 改为 `${pageKb ?? "unknown"}|${pageId}`，避免跨库同 `pageId` 冲突。
- **无新增配置键**：动态化/配置化复用现有 query 参数与 UI 限额，不引入新配置字段与宿主 API 上界约束。

## 3. 兼容与降级

| 维度 | 旧 Host | 旧 Client | 处理 |
| --- | --- | --- | --- |
| `/kb/page` 缺 `backlinks` | 支持 | — | 阅读器隐藏反向链接区块，正文内链仍按纯文本回退（无回调时显示别名） |
| `/kb/document` 缺 `relatedPages` | 支持 | — | 文档阅读器隐藏关联页面区块 |
| `/kb` 缺 `pagination` | 支持 | — | 清单过滤条返回 null，不发送无意义请求 |
| `/kb` 不认识 `q` | — | 旧客户端不发 `q` | 新 Host 无 `q` 时行为与 v0.14.0 完全一致 |
| `listPages` 异常 | 支持 | 支持 | 反链/关联页面 fail-soft 返回空数组，详情主流程成功 |
| 非法 wiki 内链/超长别名/代码内链接 | 支持 | 支持 | 保持纯文本，不渲染按钮、不参与反链提取 |

## 4. 后果与风险

- 正向：页面→页面、文档→页面、页面→文档三类导航形成闭环；关键字与分类可组合定位清单；错误态可恢复；共享纯函数避免前后端正则/匹配口径漂移。
- 成本与边界：页面详情的反链计算需要读取同库页面列表（`listPages`），单次请求 O(同库页面数 × 正文长度)，上限 20 条投影与 fail-soft 控制最坏影响；该开销不改变持久化结构，也不引入后台任务。Markdown 组合正则仅接受 ASCII pageId 白名单与 ≤80 字符别名，拒绝任意 HTML/JS 链接协议。
- 后续可选：若单库页面规模显著增长，可再引入持久化反向链接索引；当前保持无迁移、无状态文件变更的轻量实现。

## 5. 验证

- 单测：`tests/unit/round16-kb-links.test.ts`（9 项：共享解析、来源匹配、关键词规范化、反链同库/排除代码/自引用/跨库、列表失败降级、文档关联页面按锚点/遗留对象/相对路径、关键词多词 AND 与分类/流转不受影响、`/kb?q` 路由透传/空白省略/超长 400）；`tests/unit/kb-page-detail.test.ts` 兼容断言更新。
- 客户端：`tests/client/round16-links-filter.test.tsx`（6 项：内链按钮/无回调纯文本/大纲别名、旧 Host 隐藏反链、页面反链与文档关联页面/片段内链跳转、过滤条提交/清除/无分页隐藏）；`tests/client/round15-api.test.ts` 增加 `q` 编码断言。
- 文档与门禁：新增 ADR-017、FR-86/FR-87、UC-42/UC-43、追溯矩阵 §20、数学模型 §23、核心算法 §10.24、数据与存储设计 §28、宿主契约 §32、开发指南 §28、测试计划 §21.16、宿主冒烟记录 §2.50、发布检查清单 §19、发布记录与 README/文档中心；版本升级至 `0.15.0`。
