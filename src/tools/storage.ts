/**
 * awiki_storage：存储维护入口（status / import-packs / rebuild / commit / sync）。
 * 职责：把存储运行期控制器的维护动作暴露为可审计工具；手动同步/提交由此触发。
 * 边界：不接收凭据与任意路径；不绕过治理提案通道写 Vault；commit 仅暂存受管路径。
 * 失败模式：动作失败返回带错误码与修复建议的信封；git 未启用时如实返回 skipped/disabled。
 * 质量属性：FR-42..FR-46、SEC-02、COMPAT-02、MNT-02。
 */
import { STORAGE_SCHEMA } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { makeTool, type ToolRuntime } from "./types";
import { guarded } from "./validate";

interface StorageArgs {
  action: "status" | "import-packs" | "rebuild" | "commit" | "sync" | "backup" | "migrate";
  message?: string;
  targetRoot?: string;
  targetMode?: "local" | "git";
  confirm?: boolean;
  planToken?: string;
}

const ACTIONS = new Set([
  "status",
  "import-packs",
  "rebuild",
  "commit",
  "sync",
  "backup",
  "migrate",
]);

function parseArgs(args: unknown): StorageArgs {
  const raw = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const action = raw.action;
  if (typeof action !== "string" || !ACTIONS.has(action)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "action 必须为 status/import-packs/rebuild/commit/sync/backup/migrate",
      "检查参数后重试",
    );
  }
  const parsed: StorageArgs = { action: action as StorageArgs["action"] };
  const message = typeof raw.message === "string" ? raw.message.trim().slice(0, 200) : undefined;
  if (message) parsed.message = message;
  if (typeof raw.targetRoot === "string" && raw.targetRoot.trim() !== "") {
    parsed.targetRoot = raw.targetRoot.trim().slice(0, 1024);
  }
  if (raw.targetMode !== undefined) {
    if (raw.targetMode !== "local" && raw.targetMode !== "git") {
      throw new DomainError("AW_BAD_REQUEST", "targetMode 仅支持 local 或 git", "检查迁移参数");
    }
    parsed.targetMode = raw.targetMode;
  }
  if (typeof raw.confirm === "boolean") parsed.confirm = raw.confirm;
  if (typeof raw.planToken === "string" && raw.planToken.trim() !== "") {
    parsed.planToken = raw.planToken.trim().slice(0, 64);
  }
  return parsed;
}

export function createStorageTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_storage",
    "维护 anic-wiki 知识存储：查询存储/知识包/git 同步状态，导入知识包，由证据快照重建索引，手动提交/同步本地 git 仓库，导出备份归档，或按预览-确认向导迁移到新数据根。",
    STORAGE_SCHEMA,
    (args) =>
      guarded(async () => {
        const parsed = parseArgs(args);
        const { action, message } = parsed;
        if (action === "status") {
          const status = await rt.storage.status();
          const packs = status.packs.length
            ? `知识包 ${status.packs.length} 个（${status.packs.filter((p) => p.ok).length} 正常）`
            : "未配置知识包";
          const gitText = status.git
            ? status.git.readOnly
              ? "git 只读降级"
              : status.git.initialized
                ? "git 已启用"
                : "git 未初始化"
            : "";
          const text = `存储模式 ${status.mode}；证据快照策略 ${status.snapshotPolicy}；${packs}${status.git ? `；${gitText}；远端 ${status.git.remoteEnabled ? `已启用/${status.git.syncMode}` : "未启用"}` : ""}。`;
          return okEnvelope(
            text,
            status,
            status.packs.some((p) => !p.ok),
          );
        }
        if (action === "import-packs") {
          const result = await rt.storage.importPacks();
          const text = `知识包导入完成：${result.packs.length} 个包，新增 ${result.imported}，替换 ${result.replaced}，未变 ${result.unchanged}，失败 ${result.failed}。`;
          return okEnvelope(text, result, result.failed > 0);
        }
        if (action === "rebuild") {
          const stats = await rt.storage.rebuild();
          const text = `快照重建完成：恢复 ${stats.restored}，移除 ${stats.removed}，未变 ${stats.unchanged}，失效/跳过 ${stats.stale}，失败 ${stats.failed}。`;
          return okEnvelope(text, stats, stats.failed > 0 || stats.stale > 0);
        }
        if (action === "commit") {
          const result = await rt.storage.commit(message);
          const text = result.committed
            ? `已提交到本地知识仓库：${result.hash ?? "已提交"}。`
            : "没有需要提交的知识变更（或未启用 git 模式）。";
          return okEnvelope(text, result, false);
        }
        if (action === "backup") {
          const result = await rt.storage.backup();
          const text = `备份完成：${result.file}（${result.fileCount} 个文件，${result.bytes} 字节，SHA-256 ${result.sha256.slice(0, 12)}…）。`;
          return okEnvelope(text, result, false);
        }
        if (action === "migrate") {
          const result = await rt.storage.migrate({
            ...(parsed.targetRoot !== undefined ? { targetRoot: parsed.targetRoot } : {}),
            ...(parsed.targetMode !== undefined ? { targetMode: parsed.targetMode } : {}),
            ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
            ...(parsed.planToken !== undefined ? { planToken: parsed.planToken } : {}),
          });
          if ("preview" in result) {
            const text = `迁移预览：${result.fileCount} 个受管文件（页面 ${result.counts.pages}、快照 ${result.counts.snapshots}、raw ${result.counts.raw}、协议 ${result.counts.other}，共 ${result.totalBytes} 字节），目标模式 ${result.targetMode}；携带 planToken 且 confirm=true 后执行，旧目录保留。`;
            return okEnvelope(text, result, false);
          }
          const text = `迁移完成：已复制并校验 ${result.verified}/${result.files} 个文件到目标知识根；旧数据根保留；请更新 storage.dataRoot（及 storage.mode）后重载插件。`;
          return okEnvelope(text, result, false);
        }
        const sync = await rt.storage.sync();
        const conflictNote =
          sync.conflicts && sync.conflicts.length > 0
            ? ` 冲突文件 ${sync.conflicts.length} 个：${sync.conflicts.slice(0, 5).join("、")}${sync.conflicts.length > 5 ? " 等" : ""}；已中止变基、本地提交保持不变，请手动解决冲突后重试同步。`
            : sync.status === "conflict"
              ? " 已中止变基、本地提交保持不变，请手动解决冲突后重试同步。"
              : "";
        const text =
          sync.status === "disabled"
            ? "远端同步未启用（仅本地存储）。"
            : `远端同步结果：${sync.status}${sync.reason ? `（${sync.reason}）` : ""}。${conflictNote}`;
        return okEnvelope(
          text,
          sync,
          sync.status === "conflict" || sync.status === "degraded" || sync.status === "blocked",
        );
      }),
  );
}
