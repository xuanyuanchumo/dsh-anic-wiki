/**
 * 多知识库分型领域模型（L0 纯函数）：内置通用/经验/项目知识库 + 配置化自定义扩展。
 * 职责：注册表校验、默认回退、遗留页面/文档归属推断、检索范围归一化与摘要工厂。
 * 边界：零 Node/DOM/React 依赖；不访问文件/宿主；所有输入按不可信数据校验。
 * 失败模式：非法输入返回空/undefined 并显式 degraded；不抛异常。
 * 质量属性：FR-29、EXT-01、SEC-02、COMPAT-02、MNT-01。
 */

export const DEFAULT_KB_ID = "general";
export const MAX_CUSTOM_KNOWLEDGE_BASES = 16;
export const MAX_KB_LABEL_CHARS = 40;
export const MAX_KB_DESCRIPTION_CHARS = 200;
/** kebab-case 安全标识：小写字母开头，2–32 字符，禁止路径分隔符与点段。 */
export const KB_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export type KnowledgeBaseKind = "general" | "experience" | "project" | "custom";
export type KnowledgeBaseCaptureMode = "off" | "proposal";

export interface KnowledgeBaseCustomConfig {
  id: string;
  label: string;
  description: string;
  captureMode: KnowledgeBaseCaptureMode;
}

export interface KnowledgeBaseDescriptor extends KnowledgeBaseCustomConfig {
  kind: KnowledgeBaseKind;
  builtin: boolean;
}

export interface KnowledgeBaseSummaryDto {
  id: string;
  kind: KnowledgeBaseKind;
  label: string;
  description: string;
  builtin: boolean;
  captureMode: KnowledgeBaseCaptureMode;
  documents: number;
  pages: number;
}

export const KNOWLEDGE_BASE_KIND_LABELS: Readonly<Record<KnowledgeBaseKind, string>> =
  Object.freeze({
    general: "通用知识库",
    experience: "经验知识库",
    project: "项目知识库",
    custom: "自定义知识库",
  });

/** 内置三类知识库：顺序即 UI 展示顺序；id 不可被自定义配置覆盖。 */
export const BUILTIN_KNOWLEDGE_BASES: readonly KnowledgeBaseDescriptor[] = Object.freeze([
  Object.freeze({
    id: "general",
    kind: "general",
    label: "通用知识库",
    description: "跨项目可复用的稳定事实、概念、对比与参考资料。",
    builtin: true,
    captureMode: "proposal",
  }),
  Object.freeze({
    id: "experience",
    kind: "experience",
    label: "经验知识库",
    description: "方法、踩坑、决策依据与可复用的实践沉淀。",
    builtin: true,
    captureMode: "proposal",
  }),
  Object.freeze({
    id: "project",
    kind: "project",
    label: "项目知识库",
    description: "与具体项目相关的架构、进度、约束与交付记录。",
    builtin: true,
    captureMode: "proposal",
  }),
]);

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function sliceChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

/** 归一化知识库 ID：trim + 小写，仅接受 kebab-case 安全段；非法返回 undefined。 */
export function normalizeKnowledgeBaseId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim().toLowerCase();
  return KB_ID_PATTERN.test(id) ? id : undefined;
}

/** 校验自定义知识库条目；失败返回 { ok:false, reason }，不抛异常。 */
export function normalizeCustomKnowledgeBase(
  raw: unknown,
): { ok: true; value: KnowledgeBaseCustomConfig } | { ok: false; reason: string } {
  if (!isObj(raw)) return { ok: false, reason: "entry_not_object" };
  const id = normalizeKnowledgeBaseId(raw.id);
  if (!id) return { ok: false, reason: "invalid_id" };
  if (BUILTIN_KNOWLEDGE_BASES.some((kb) => kb.id === id))
    return { ok: false, reason: "builtin_id" };
  if (typeof raw.label !== "string" || raw.label.trim() === "")
    return { ok: false, reason: "invalid_label" };
  const label = sliceChars(raw.label.trim(), MAX_KB_LABEL_CHARS);
  const description =
    typeof raw.description === "string"
      ? sliceChars(raw.description.trim(), MAX_KB_DESCRIPTION_CHARS)
      : "";
  const mode = raw.captureMode;
  const captureMode: KnowledgeBaseCaptureMode =
    mode === undefined || mode === "proposal" ? "proposal" : mode === "off" ? "off" : "proposal";
  const modeValid = mode === undefined || mode === "proposal" || mode === "off";
  if (!modeValid) return { ok: false, reason: "invalid_capture_mode" };
  return { ok: true, value: { id, label, description, captureMode } };
}

/**
 * 校验并规范化自定义知识库列表：数量上限、重复 id、内置 id 均拒绝并计入 degraded。
 * 返回规范化配置条目，供配置层持久化与注册表重建共用。
 */
export function normalizeCustomKnowledgeBaseList(raw: unknown): {
  items: KnowledgeBaseCustomConfig[];
  degraded: boolean;
} {
  if (raw === undefined) return { items: [], degraded: false };
  if (!Array.isArray(raw)) return { items: [], degraded: true };
  const items: KnowledgeBaseCustomConfig[] = [];
  const seen = new Set<string>();
  let degraded = false;
  for (const entry of raw.slice(0, MAX_CUSTOM_KNOWLEDGE_BASES + 1)) {
    if (items.length >= MAX_CUSTOM_KNOWLEDGE_BASES) {
      degraded = true;
      break;
    }
    const parsed = normalizeCustomKnowledgeBase(entry);
    if (!parsed.ok) {
      degraded = true;
      continue;
    }
    if (seen.has(parsed.value.id)) {
      degraded = true;
      continue;
    }
    seen.add(parsed.value.id);
    items.push(parsed.value);
  }
  return { items, degraded };
}

/** 由（已规范化的）自定义配置构建完整注册表：内置 3 个在前，自定义条目按配置顺序追加。 */
export function buildKnowledgeBaseDescriptors(
  custom: readonly KnowledgeBaseCustomConfig[] = [],
): KnowledgeBaseDescriptor[] {
  const out: KnowledgeBaseDescriptor[] = BUILTIN_KNOWLEDGE_BASES.map((kb) => ({ ...kb }));
  const seen = new Set(out.map((kb) => kb.id));
  for (const entry of custom) {
    if (out.length >= BUILTIN_KNOWLEDGE_BASES.length + MAX_CUSTOM_KNOWLEDGE_BASES) break;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push({
      id: entry.id,
      kind: "custom",
      label: entry.label,
      description: entry.description,
      builtin: false,
      captureMode: entry.captureMode,
    });
  }
  return out;
}

export function isKnownKnowledgeBaseId(
  descriptors: readonly KnowledgeBaseDescriptor[],
  id: string,
): boolean {
  return descriptors.some((kb) => kb.id === id);
}

/** 归一化检索范围：空数组/未配置表示全部知识库；未知/非法项剔除并标 degraded。 */
export function normalizeKnowledgeBaseScope(
  raw: unknown,
  descriptors: readonly KnowledgeBaseDescriptor[],
): { kbIds: string[]; degraded: boolean } {
  if (raw === undefined) return { kbIds: [], degraded: false };
  if (!Array.isArray(raw)) return { kbIds: [], degraded: true };
  const known = new Set(descriptors.map((kb) => kb.id));
  const out: string[] = [];
  let degraded = false;
  for (const item of raw) {
    const id = normalizeKnowledgeBaseId(item);
    if (!id || !known.has(id)) {
      degraded = true;
      continue;
    }
    if (!out.includes(id)) out.push(id);
  }
  return { kbIds: out, degraded };
}

/** 遗留页面归属推断：project 页面归项目知识库，其余归通用知识库；schema 升级不要求迁移。 */
export function inferLegacyKnowledgeBaseId(pageType: string): string {
  return pageType === "project" ? "project" : DEFAULT_KB_ID;
}

/** 解析页面归属：frontmatter 的 kb 合法即保留（允许已下线自定义库，避免静默迁移），否则按类型推断。 */
export function pageKnowledgeBaseId(page: { kbId?: unknown; type: string }): string {
  return normalizeKnowledgeBaseId(page.kbId) ?? inferLegacyKnowledgeBaseId(page.type);
}

/** 文档归属解析：缺省/非法回退 general，保证旧索引升级后立即可检索。 */
export function documentKnowledgeBaseId(doc: { kbId?: unknown }): string {
  return normalizeKnowledgeBaseId(doc.kbId) ?? DEFAULT_KB_ID;
}

/* --------------------------- 当日编年史页面 ID 规范 --------------------------- */

const LEGACY_DAILY_ID_RE = /^daily-\d{4}-\d{2}-\d{2}$/;
const QUALIFIED_DAILY_ID_RE = /^daily-[a-z][a-z0-9-]{1,31}-\d{4}-\d{2}-\d{2}$/;
const DAILY_FILE_BASE_RE = /^(?:[a-z][a-z0-9-]{1,31}-)?\d{4}-\d{2}-\d{2}$/;

/** 旧版全局编年史页面 ID：`daily-YYYY-MM-DD`（保留给 general 与历史页面）。 */
export function legacyDailyPageId(date: string): string {
  return `daily-${date}`;
}

/** 带知识库限定的编年史页面 ID：`daily-<kbId>-YYYY-MM-DD`。 */
export function qualifiedDailyPageId(kbId: unknown, date: string): string {
  const kb = normalizeKnowledgeBaseId(kbId) ?? DEFAULT_KB_ID;
  return `daily-${kb}-${date}`;
}

/** 新页默认 ID：general 保持旧格式兼容，其余知识库使用限定格式。 */
export function dailyPageIdFor(kbId: unknown, date: string): string {
  const kb = normalizeKnowledgeBaseId(kbId) ?? DEFAULT_KB_ID;
  return kb === DEFAULT_KB_ID ? legacyDailyPageId(date) : qualifiedDailyPageId(kb, date);
}

/** 判断页面 ID 是否属于编年史（兼容旧格式与限定格式）。 */
export function isDailyPageId(pageId: string): boolean {
  return LEGACY_DAILY_ID_RE.test(pageId) || QUALIFIED_DAILY_ID_RE.test(pageId);
}

/** 编年史文件主名：旧格式为日期，限定格式为 `<kbId>-日期`；非编年史返回 undefined。 */
export function dailyFileStem(pageId: string): string | undefined {
  return isDailyPageId(pageId) ? pageId.slice("daily-".length) : undefined;
}

/** 判断文件主名是否为编年史文件（旧 `日期` 或 `<kbId>-日期`）。 */
export function isDailyFileStem(base: string): boolean {
  return DAILY_FILE_BASE_RE.test(base);
}

export interface DailyPageResolutionInput {
  kbId?: unknown;
  date: string;
  /** 限定 ID 页面是否已存在。 */
  qualifiedExists: boolean;
  /** 旧版 `daily-date` 页面；不存在为 null/undefined。 */
  legacy?: { kbId?: unknown; type: string } | null;
}

export interface DailyPageResolution {
  pageId: string;
  qualifiedPageId: string;
  legacyPageId: string;
  /** 旧页面属于另一知识库，已改用限定页面以保持隔离。 */
  legacyConflict: boolean;
}

/**
 * 解析编年史目标页面：限定页面存在时优先追加；
 * 否则旧页面归属当前知识库时继续复用（兼容升级），无旧页面的 general 保持旧 ID；
 * 其余场景（自定义库首建或旧页属于其他库）使用带 kbId 的限定 ID。
 */
export function resolveDailyPageTarget(input: DailyPageResolutionInput): DailyPageResolution {
  const kb = normalizeKnowledgeBaseId(input.kbId) ?? DEFAULT_KB_ID;
  const legacyPageId = legacyDailyPageId(input.date);
  const qualifiedPageId = qualifiedDailyPageId(kb, input.date);
  const legacy = input.legacy ?? null;
  const legacyOwner = legacy ? pageKnowledgeBaseId(legacy) : undefined;
  let pageId: string;
  if (input.qualifiedExists) {
    pageId = qualifiedPageId;
  } else if (legacy && legacyOwner === kb) {
    pageId = legacyPageId;
  } else if (!legacy && kb === DEFAULT_KB_ID) {
    pageId = legacyPageId;
  } else {
    pageId = qualifiedPageId;
  }
  return {
    pageId,
    qualifiedPageId,
    legacyPageId,
    legacyConflict: qualifiedPageId !== legacyPageId && legacy !== null && legacyOwner !== kb,
  };
}

export function knowledgeBaseLabel(
  descriptors: readonly KnowledgeBaseDescriptor[],
  id: string,
): string {
  return descriptors.find((kb) => kb.id === id)?.label ?? id;
}

/** 状态摘要工厂：按注册表顺序输出，缺失计数按 0。 */
export function buildKnowledgeBaseSummaries(
  descriptors: readonly KnowledgeBaseDescriptor[],
  documentCounts: Readonly<Record<string, number>>,
  pageCounts: Readonly<Record<string, number>>,
): KnowledgeBaseSummaryDto[] {
  return descriptors.map((kb) => ({
    id: kb.id,
    kind: kb.kind,
    label: kb.label,
    description: kb.description,
    builtin: kb.builtin,
    captureMode: kb.captureMode,
    documents: Math.max(0, Math.floor(documentCounts[kb.id] ?? 0)),
    pages: Math.max(0, Math.floor(pageCounts[kb.id] ?? 0)),
  }));
}

/** 无 StatusDto 时的前端兜底摘要（兼容旧 Host 或状态加载失败）。 */
export function defaultKnowledgeBaseSummaries(): KnowledgeBaseSummaryDto[] {
  return buildKnowledgeBaseSummaries(BUILTIN_KNOWLEDGE_BASES, {}, {});
}

export interface CaptureTarget {
  kbId: string;
  captureMode: KnowledgeBaseCaptureMode;
}

/**
 * 自动捕获目标解析：取 defaultWrite 指向的已注册知识库（非法/未知回退内置 general），
 * 并返回该库的捕获模式供会话自动捕获链路执行。
 */
export function resolveCaptureTarget(
  descriptors: readonly KnowledgeBaseDescriptor[],
  defaultWrite: unknown,
): CaptureTarget {
  const id = normalizeKnowledgeBaseId(defaultWrite) ?? DEFAULT_KB_ID;
  const kb = descriptors.find((item) => item.id === id);
  if (kb) return { kbId: kb.id, captureMode: kb.captureMode };
  return { kbId: DEFAULT_KB_ID, captureMode: "proposal" };
}
