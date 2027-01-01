/**
 * 健康巡检只读 DTO 投影与加载：按知识库范围过滤页面后复用 buildHealthReport，
 * 裁剪标题/详情/ID 并剥离基线哈希，仅输出工作台展示所需的受控字段。
 * 边界：不写 Error Book、不修改页面、不返回 sourcePath/完整哈希；仅只读页面与基线探测。
 * 失败模式：页面读取异常向上抛出（路由映射 503）；基线探测异常降级忽略。
 * 质量属性：FR-32、FR-36、SEC-03、SEC-06、REL-04。
 */
import type { PageRecord } from "../contracts/ports";
import { buildHealthReport, type WorkspaceBaselineProbe } from "../engines/health";
import type { HealthOverviewDto, StorageHealthDto } from "../shared/dto";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { asPageType, clipText } from "./console-page";

export const MAX_HEALTH_TITLE_CHARS = 160;
export const MAX_HEALTH_DETAIL_CHARS = 260;
export const MAX_HEALTH_PAGE_ID_CHARS = 64;
const MAX_HEALTH_ITEMS = 20;

export interface BuildHealthOverviewInput {
  pages: readonly PageRecord[];
  /** 缺省表示全部知识库（"all"）。 */
  kbId?: string;
  now: () => Date;
  baseline?: WorkspaceBaselineProbe;
  storage?: StorageHealthDto;
  degraded?: readonly string[];
}

export interface LoadHealthOverviewDeps {
  listPages: () => Promise<PageRecord[]>;
  now: () => Date;
  probeBaseline?: () => Promise<WorkspaceBaselineProbe | undefined>;
  /** 可选存储体检提供者；缺失或异常时不阻断页面健康巡检。 */
  probeStorage?: () => Promise<StorageHealthDto | undefined>;
  degraded: () => readonly string[];
}

function safeIsoNow(now: () => Date): string {
  try {
    const value = now();
    const ms = value instanceof Date ? value.getTime() : NaN;
    if (Number.isFinite(ms)) return value.toISOString();
  } catch {
    /* 回落当前时间 */
  }
  return new Date().toISOString();
}

/** 纯投影：把引擎 HealthReport 映射为客户端 DTO（按 kb 范围先过滤页面再巡检）。 */
export function buildHealthOverview(input: BuildHealthOverviewInput): HealthOverviewDto {
  const kbId = input.kbId;
  const pages = kbId
    ? input.pages.filter((page) => pageKnowledgeBaseId(page) === kbId)
    : input.pages;
  const report = buildHealthReport(pages, safeIsoNow(input.now), input.baseline);
  const drift = report.baselineDrift;
  return {
    kb: kbId ?? "all",
    generatedAt: report.generatedAt,
    summary: { ...report.summary },
    conflictCandidates: report.conflictCandidates.slice(0, MAX_HEALTH_ITEMS).map((item) => ({
      kbId: item.kbId,
      pageIds: [
        clipText(item.pageIds[0], MAX_HEALTH_PAGE_ID_CHARS),
        clipText(item.pageIds[1], MAX_HEALTH_PAGE_ID_CHARS),
      ],
      titles: [
        clipText(item.titles[0], MAX_HEALTH_TITLE_CHARS),
        clipText(item.titles[1], MAX_HEALTH_TITLE_CHARS),
      ],
      kind: item.kind,
      detail: clipText(item.detail, MAX_HEALTH_DETAIL_CHARS),
    })),
    missingApplicability: report.missingApplicability.slice(0, MAX_HEALTH_ITEMS).map((item) => ({
      kbId: item.kbId,
      pageId: clipText(item.pageId, MAX_HEALTH_PAGE_ID_CHARS),
      title: clipText(item.title, MAX_HEALTH_TITLE_CHARS),
      type: asPageType(item.type),
      detail: clipText(item.detail, MAX_HEALTH_DETAIL_CHARS),
    })),
    staleCandidates: report.staleCandidates.slice(0, MAX_HEALTH_ITEMS).map((item) => ({
      kbId: item.kbId,
      pageId: clipText(item.pageId, MAX_HEALTH_PAGE_ID_CHARS),
      title: clipText(item.title, MAX_HEALTH_TITLE_CHARS),
      reason: item.reason,
      detail: clipText(item.detail, MAX_HEALTH_DETAIL_CHARS),
    })),
    baselineDrift: drift
      ? {
          state: drift.state,
          ...(drift.workspaceName
            ? { workspaceName: clipText(drift.workspaceName, MAX_HEALTH_TITLE_CHARS) }
            : {}),
          affectedPageIds: drift.affectedPageIds
            .slice(0, MAX_HEALTH_ITEMS)
            .map((id) => clipText(id, MAX_HEALTH_PAGE_ID_CHARS))
            .filter(Boolean),
          detail: clipText(drift.detail, MAX_HEALTH_DETAIL_CHARS),
        }
      : null,
    ...(input.storage ? { storage: input.storage } : {}),
    quality: {
      ...report.quality,
      lowQuality: report.quality.lowQuality.map((item) => ({
        ...item,
        pageId: clipText(item.pageId, MAX_HEALTH_PAGE_ID_CHARS),
        title: clipText(item.title, MAX_HEALTH_TITLE_CHARS),
      })),
    },
    degraded: Array.from(new Set(input.degraded ?? [])),
  };
}

/** 绑定运行时依赖，返回供 ConsoleService 注入的健康加载函数。 */
export function createHealthLoader(
  deps: LoadHealthOverviewDeps,
): (kbId?: string) => Promise<HealthOverviewDto> {
  return (kbId) => loadHealthOverview(deps, kbId);
}

/** 读取页面与可选基线后构建健康巡检 DTO；基线探测异常只忽略基线，不阻断巡检。 */
export async function loadHealthOverview(
  deps: LoadHealthOverviewDeps,
  kbId?: string,
): Promise<HealthOverviewDto> {
  let baseline: WorkspaceBaselineProbe | undefined;
  if (deps.probeBaseline) {
    try {
      baseline = await deps.probeBaseline();
    } catch {
      baseline = undefined;
    }
  }
  let storage: StorageHealthDto | undefined;
  if (deps.probeStorage) {
    try {
      storage = await deps.probeStorage();
    } catch {
      storage = undefined;
    }
  }
  const pages = await deps.listPages();
  return buildHealthOverview({
    pages,
    ...(kbId ? { kbId } : {}),
    now: deps.now,
    ...(baseline ? { baseline } : {}),
    ...(storage ? { storage } : {}),
    degraded: deps.degraded(),
  });
}
