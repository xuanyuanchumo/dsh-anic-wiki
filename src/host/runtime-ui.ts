/**
 * 运行期 Web UI 路由挂载装配：把只读查询与受控设置服务注入同源 HTTP 路由。
 * 职责：webServer 存在时挂载 /api/anic-wiki/*，返回清理函数；缺失时静默跳过。
 * 边界：不直接实现路由读写逻辑（见 web-routes.ts / console-service.ts）。
 * 失败模式：webServer 缺失或挂载抛错只记录告警，不阻塞插件激活。
 * 质量属性：FR-28、FR-31、COMPAT-02、REL-05、MNT-01。
 */
import { UI_MAX_RECALL_TRACES } from "../contracts/constants";
import type { DocumentSourceType, ProposalRecord } from "../contracts/ports";
import type { ProposalDto, SearchResultDto, StatusDto } from "../shared/dto";
import { getService, type HostLogger } from "./ctx-get";
import type { ConsoleService } from "./console-service";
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
        mode: "auto";
        kbIds?: string[];
        sourceTypes?: DocumentSourceType[];
      },
    ): Promise<{ dto: SearchResultDto }>;
    listTraces(limit: number): import("../shared/dto").RecallTraceDto["items"];
  };
  proposals: {
    listAll(): Promise<ProposalRecord[]>;
    metadataForUi(limit: number, all: ProposalRecord[]): Promise<ProposalDto["items"]>;
  };
  consoleService: ConsoleService;
  ops?: OpsRouteServices;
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
    search: async (query, limit, kb, sourceType) => {
      const res = await deps.recall.searchEvidence(query, {
        topK: Math.min(limit, deps.maxSearchResults()),
        mode: "auto",
        ...(kb ? { kbIds: [kb] } : {}),
        ...(sourceType ? { sourceTypes: [sourceType] } : {}),
      });
      return res.dto;
    },
    recall: async (limit) => ({
      items: deps.recall.listTraces(Math.max(1, Math.min(limit, UI_MAX_RECALL_TRACES))),
    }),
    proposals: async (limit): Promise<ProposalDto> => {
      const all = await deps.proposals.listAll();
      const items = await deps.proposals.metadataForUi(limit, all);
      return { items, truncated: all.length > limit, degraded: [] };
    },
    kb: (kbId, limit, page, docPage) =>
      deps.consoleService.getKnowledgeBaseDetail(kbId, limit, page, docPage),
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
