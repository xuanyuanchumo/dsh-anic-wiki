/**
 * 工作区事实基线只读探测：把 ImportService 扫描结果与证据索引已存哈希拼成 Health 探测输入。
 * 边界：仅只读扫描与索引查询，不写入；扫描/索引异常向上返回 undefined（巡检增强失败不阻断主流程）。
 * 质量属性：FR-32、FR-36、REL-04、MNT-01。
 */
import type { WorkspaceBaselineProbe } from "../engines/health";

export interface BaselineImporterLike {
  peekWorkspaceBaseline(workspaceDir?: string): Promise<
    | {
        docId: string;
        workspaceHash: string;
        sourceMeta: { workspaceName?: string };
      }
    | undefined
  >;
}

export interface BaselineIndexLike {
  getDocument(docId: string): Promise<{ sourceMeta?: unknown } | undefined>;
}

/** 探测当前工作区基线；不可用或任意读取失败返回 undefined。 */
export async function probeWorkspaceBaseline(
  importer: BaselineImporterLike,
  index: BaselineIndexLike,
  workspaceDir?: string,
): Promise<WorkspaceBaselineProbe | undefined> {
  try {
    const baseline = await importer.peekWorkspaceBaseline(workspaceDir);
    if (!baseline) return undefined;
    const indexed = await index.getDocument(baseline.docId).catch(() => undefined);
    const meta =
      indexed?.sourceMeta && typeof indexed.sourceMeta === "object"
        ? (indexed.sourceMeta as Record<string, unknown>)
        : undefined;
    const indexedHash = meta?.workspaceHash;
    return {
      docId: baseline.docId,
      ...(baseline.sourceMeta.workspaceName
        ? { workspaceName: baseline.sourceMeta.workspaceName }
        : {}),
      currentWorkspaceHash: baseline.workspaceHash,
      ...(typeof indexedHash === "string" ? { indexedWorkspaceHash: indexedHash } : {}),
    };
  } catch {
    return undefined;
  }
}
