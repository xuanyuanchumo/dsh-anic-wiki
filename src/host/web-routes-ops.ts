/**
 * 运维类 Web 路由处理（FR-58/FR-59/FR-61）：GET /proposal、/packs、/compile、/maintenance；
 * POST /packs、/compile/preview、/maintenance。
 * 职责：校验查询参数/委派 services；服务缺失返回 503；成功以统一 sendJson 输出。
 * 边界：不直接读写文件/存储；审批/内容写入仍不暴露；错误经 UiOpError/DomainError 交给外层统一映射。
 * 失败模式：非法 proposalId/动作 400；服务缺失 503；未知子路径返回 false 由主路由 404。
 * 质量属性：FR-58、FR-59、FR-61、SEC-06、COMPAT-02。
 */
import type { ServerResponse } from "node:http";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  PacksDto,
  ProposalDetailDto,
} from "../shared/ops-dto";
import type { MaintenanceDto, MaintenanceRunDto } from "../shared/maintenance-dto";
import { isValidProposalIdParam } from "../shared/ops-dto";
import { parseIntParam } from "../shared/ui-api";
import { UiOpError } from "./ops-errors";

export interface OpsRouteServices {
  proposalDetail?(proposalId: string): Promise<ProposalDetailDto>;
  packs?(): Promise<PacksDto>;
  managePack?(body: unknown): Promise<PacksDto>;
  compileOverview?(kb?: string, page?: number, limit?: number): Promise<CompileOverviewDto>;
  compilePreview?(body: unknown): Promise<CompilePreviewDto>;
  maintenance?(): Promise<MaintenanceDto>;
  runMaintenance?(body: unknown): Promise<MaintenanceRunDto>;
}

type SendJson = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headOnly?: boolean,
  extraHeaders?: Record<string, string>,
) => void;

export async function handleOpsGetRoute(args: {
  sub: string;
  url: URL;
  headOnly: boolean;
  res: ServerResponse;
  services: OpsRouteServices;
  sendJson: SendJson;
}): Promise<boolean> {
  const { sub, url, headOnly, res, services, sendJson } = args;
  if (sub !== "/proposal" && sub !== "/packs" && sub !== "/compile" && sub !== "/maintenance") {
    return false;
  }
  if (sub === "/proposal") {
    if (!services.proposalDetail) {
      sendJson(res, 503, { error: "ops_unavailable" }, headOnly);
      return true;
    }
    const raw = (url.searchParams.get("proposalId") ?? "").trim();
    if (!raw || !isValidProposalIdParam(raw)) {
      throw new UiOpError("invalid_proposal_id", "提案 ID 非法", "从提案列表选择条目后重试", 400);
    }
    sendJson(res, 200, await services.proposalDetail(raw), headOnly);
    return true;
  }
  if (sub === "/packs") {
    if (!services.packs) {
      sendJson(res, 503, { error: "packs_unavailable" }, headOnly);
      return true;
    }
    sendJson(res, 200, await services.packs(), headOnly);
    return true;
  }
  if (sub === "/maintenance") {
    if (!services.maintenance) {
      sendJson(res, 503, { error: "maintenance_unavailable" }, headOnly);
      return true;
    }
    sendJson(res, 200, await services.maintenance(), headOnly);
    return true;
  }
  if (!services.compileOverview) {
    sendJson(res, 503, { error: "compile_unavailable" }, headOnly);
    return true;
  }
  const kbRaw = (url.searchParams.get("kb") ?? "").trim();
  const pageParam = url.searchParams.get("page");
  const limitParam = url.searchParams.get("limit");
  if (pageParam === null && limitParam === null) {
    sendJson(res, 200, await services.compileOverview(kbRaw || undefined), headOnly);
    return true;
  }
  const page = parseIntParam(pageParam, 1, 9999);
  const limit = parseIntParam(limitParam, 20, 60);
  sendJson(res, 200, await services.compileOverview(kbRaw || undefined, page, limit), headOnly);
  return true;
}

export async function handleOpsPostRoute(args: {
  sub: string;
  body: unknown;
  res: ServerResponse;
  services: OpsRouteServices;
  sendJson: SendJson;
}): Promise<boolean> {
  const { sub, body, res, services, sendJson } = args;
  if (sub === "/packs") {
    if (!services.managePack) {
      sendJson(res, 503, { error: "packs_unavailable" });
      return true;
    }
    sendJson(res, 200, await services.managePack(body));
    return true;
  }
  if (sub === "/compile/preview") {
    if (!services.compilePreview) {
      sendJson(res, 503, { error: "compile_unavailable" });
      return true;
    }
    sendJson(res, 200, await services.compilePreview(body));
    return true;
  }
  if (sub === "/maintenance") {
    if (!services.runMaintenance) {
      sendJson(res, 503, { error: "maintenance_unavailable" });
      return true;
    }
    sendJson(res, 200, await services.runMaintenance(body));
    return true;
  }
  return false;
}
