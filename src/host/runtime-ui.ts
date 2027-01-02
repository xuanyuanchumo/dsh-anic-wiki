/**
 * 运行期 Web UI 路由挂载装配：把只读查询与受控设置服务注入同源 HTTP 路由。
 * 职责：webServer 存在时挂载 /api/anic-wiki/*，返回清理函数；缺失时静默跳过。
 * 边界：不直接实现路由读写逻辑（见 web-routes.ts / console-service.ts）。
 * 分页：召回/提案/检索/编译文档均通过 query 参数 page/limit 与过滤条件动态切片。
 * 失败模式：webServer 缺失或挂载抛错只记录告警，不阻塞插件激活；Wiki 统一检索失败降级为空。
 * 质量属性：FR-28、FR-31、FR-84、FR-85、COMPAT-02、REL-05、MNT-01。
 */
import { UI_MAX_PROPOSALS, UI_MAX_RECALL_TRACES } from "../contracts/constants";
import type { DocumentSourceType, ProposalRecord } from "../contracts/ports";
import type {
  KnowledgeBaseDetailFilters,
  ProposalDto,
  RecallTraceDto,
  SearchResultDto,
  SearchWikiFilters,
  SearchWikiItemDto,
  StatusDto,
} from "../shared/dto";
import type { AppliesTo, QueryContext } from "../shared/applicability";
import { isPageType } from "../shared/page-types";
import { getService, type HostLogger } from "./ctx-get";
import type { ConsoleService } from "./console-service";
import { paginateSlice } from "./console-kb-paging";
import { mountReadonlyUiRoutes } from "./ui-routes-mount";
import type { UiDataServices } from "./web-routes";
import type { OpsRouteServices } from "./web-routes-ops";

export interface RuntimeUiDeps {
  ctx: unknown;
  logger: HostLogger;
  routePrefix: () => string;
  enabled: () => boolean;
  knownKbIds: () => string[];
  status(): Promise<StatusDto>;
  maxSearchResults: () => number;
  recall: {
    searchEvidence(
      query: string,
      opts: {
        topK: number;
        offset?: number;
        mode: "auto";
        kbIds?: string[];
        sourceTypes?: DocumentSourceType[];
      },
    ): Promise<{ dto: SearchResultDto }>;
    /** Wiki 页面检索（v0.14.0 统一检索；v0.19.0 支持类型/asOf/上下文过滤）；缺失时降级为仅证据结果。 */
    searchWiki?(
      query: string,
      opts: { topK: number; offset?: number; kbIds?: string[] } & SearchWikiFilters,
    ): Promise<{
      items: Array<{
        pageId: string;
        title: string;
        type: string;
        summary: string;
        score: number;
        kbId?: string;
        appliesTo?: AppliesTo;
        applicabilityMismatch?: boolean;
        applicabilityReasons?: string[];
      }>;
      total: number;
      queryContext?: QueryContext;
      asOf?: string;
      ineligiblePageIds?: string[];
    }>;
    listTraces(limit: number, offset?: number): RecallTraceDto["items"];
  };
  proposals: {
    listAll(): Promise<ProposalRecord[]>;
    metadataForUi(limit: number, all: ProposalRecord[]): Promise<ProposalDto["items"]>;
  };
  consoleService: ConsoleService;
  ops?: OpsRouteServices;
}

const MAX_UI_PAGE = 9999;

function clampPage(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.min(MAX_UI_PAGE, Math.floor(value))
    : 1;
}

function proposalKbId(p: ProposalRecord): string {
  const rec = p as ProposalRecord & { kbId?: string };
  return rec.kbId ?? rec.patch?.kbId ?? "general";
}

/** 挂载只读 + 受控写 UI 路由；返回 disposer 或 undefined（无 webServer/未挂载）。 */
export function mountRuntimeUiRoutes(deps: RuntimeUiDeps): (() => void) | undefined {
  let webServer: unknown;
  try {
    webServer = getService(deps.ctx, "webServer");
  } catch {
    return undefined;
  }
  if (!webServer) return undefined;
  const services: UiDataServices = {
    status: () => deps.status(),
    search: async (query, limit, kb, sourceType, pageRaw, filters) => {
      const pageSize = Math.max(1, Math.min(limit, deps.maxSearchResults()));
      const page = clampPage(pageRaw);
      const offset = (page - 1) * pageSize;
      const [evidence, wiki] = await Promise.all([
        deps.recall.searchEvidence(query, {
          topK: pageSize,
          offset,
          mode: "auto",
          ...(kb ? { kbIds: [kb] } : {}),
          ...(sourceType ? { sourceTypes: [sourceType] } : {}),
        }),
        deps.recall.searchWiki
          ? deps.recall
              .searchWiki(query, {
                topK: pageSize,
                offset,
                ...(kb ? { kbIds: [kb] } : {}),
                ...(filters?.pageType ? { pageType: filters.pageType } : {}),
                ...(filters?.asOf ? { asOf: filters.asOf } : {}),
                ...(filters?.queryContext ? { queryContext: filters.queryContext } : {}),
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      const wikiItems: SearchWikiItemDto[] | undefined = wiki
        ? wiki.items.map((item) => {
            const kbId = item.kbId ?? kb;
            return {
              pageId: item.pageId,
              title: item.title,
              type: isPageType(item.type) ? item.type : "other",
              summary: item.summary,
              score: item.score,
              ...(kbId ? { kbId } : {}),
              ...(item.appliesTo ? { appliesTo: item.appliesTo } : {}),
              ...(item.applicabilityMismatch
                ? {
                    applicabilityMismatch: true,
                    applicabilityReasons: item.applicabilityReasons ?? [],
                  }
                : {}),
            };
          })
        : undefined;
      return {
        ...evidence.dto,
        ...(wikiItems ? { wikiItems, wikiTotal: wiki?.total ?? wikiItems.length } : {}),
        ...(wiki?.queryContext ? { wikiQueryContext: wiki.queryContext } : {}),
        ...(wiki?.asOf ? { wikiAsOf: wiki.asOf } : {}),
        ...(wiki?.ineligiblePageIds?.length
          ? { wikiIneligiblePageIds: wiki.ineligiblePageIds }
          : {}),
        pagination: {
          page,
          pageSize,
          hasPrev: page > 1,
          hasNext:
            Boolean(evidence.dto.truncated) ||
            Boolean(wiki && offset + wiki.items.length < wiki.total),
        },
      };
    },
    recall: async (limit, pageRaw, route, kb): Promise<RecallTraceDto> => {
      const routeFilter =
        route === "evidence" || route === "wiki" || route === "both" || route === "none"
          ? route
          : undefined;
      const all = deps.recall.listTraces(100, 0).filter((trace) => {
        if (routeFilter && trace.route !== routeFilter) return false;
        if (!kb) return true;
        return trace.kbScope && trace.kbScope.length > 0
          ? trace.kbScope.includes(kb)
          : kb === "general";
      });
      const slice = paginateSlice(all, limit, pageRaw, {
        limit: 5,
        maxLimit: UI_MAX_RECALL_TRACES,
      });
      return { items: slice.items, pagination: slice.pagination };
    },
    proposals: async (limit, pageRaw, filters): Promise<ProposalDto> => {
      const all = await deps.proposals.listAll();
      const filtered = all.filter(
        (item) =>
          (!filters?.status || item.status === filters.status) &&
          (!filters?.kind || item.kind === filters.kind) &&
          (!filters?.kb || proposalKbId(item) === filters.kb),
      );
      const slice = paginateSlice(filtered, limit, pageRaw, {
        limit: 20,
        maxLimit: UI_MAX_PROPOSALS,
      });
      const items = await deps.proposals.metadataForUi(slice.pagination.pageSize, slice.items);
      return {
        items,
        truncated: slice.pagination.total > items.length,
        degraded: [],
        pagination: slice.pagination,
      };
    },
    kb: (kbId, limit, page, docPage, filters?: KnowledgeBaseDetailFilters) =>
      deps.consoleService.getKnowledgeBaseDetail(kbId, limit, page, docPage, filters),
    kbPage: (kbId, pageId) => deps.consoleService.getKnowledgeBasePageDetail(kbId, pageId),
    kbDocument: (kbId, docId, page, limit, chunkId) =>
      deps.consoleService.getKnowledgeBaseDocumentDetail(kbId, docId, page, limit, chunkId),
    kbStudy: (body, signal) => deps.consoleService.studyKnowledgeBasePage(body, signal),
    health: (kbId) => deps.consoleService.getHealthOverview(kbId),
    settings: () => deps.consoleService.readSettingsSnapshot(),
    updateConfig: (body) => deps.consoleService.updateConfig(body),
    switchModel: (body) => deps.consoleService.switchModel(body),
    feedback: (body) => Promise.resolve(deps.consoleService.submitFeedback(body)),
    listFeedback: (limit) => Promise.resolve(deps.consoleService.listFeedback(limit)),
    ...deps.ops,
  };
  return mountReadonlyUiRoutes({
    ctx: deps.ctx,
    webServer,
    logger: deps.logger,
    prefix: deps.routePrefix,
    enabled: deps.enabled,
    knownKbIds: deps.knownKbIds,
    services,
  });
}
