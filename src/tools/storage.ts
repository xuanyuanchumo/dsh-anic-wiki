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
  action: "status" | "import-packs" | "rebuild" | "commit" | "sync";
  message?: string;
}

function parseArgs(args: unknown): StorageArgs {
  const raw = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const action = raw.action;
  if (
    action !== "status" &&
    action !== "import-packs" &&
    action !== "rebuild" &&
    action !== "commit" &&
    action !== "sync"
  ) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "action 必须为 status/import-packs/rebuild/commit/sync",
      "检查参数后重试",
    );
  }
  const message = typeof raw.message === "string" ? raw.message.trim().slice(0, 200) : undefined;
  return message ? { action, message } : { action };
}

export function createStorageTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_storage",
    "维护 anic-wiki 知识存储：查询存储/知识包/git 同步状态，导入知识包，由证据快照重建索引，或手动提交/同步本地 git 仓库。",
    STORAGE_SCHEMA,
    (args) =>
      guarded(async () => {
        const { action, message } = parseArgs(args);
        if (action === "status") {
          const status = await rt.storage.status();
          const packs = status.packs.length
            ? `知识包 ${status.packs.length} 个（${status.packs.filter((p) => p.ok).length} 正常）`
            : "未配置知识包";
          const text = `存储模式 ${status.mode}；证据快照策略 ${status.snapshotPolicy}；${packs}${status.git ? `；git ${status.git.initialized ? (status.git.readOnly ? "只读回退" : "已启用") : "未初始化"}；远端 ${status.git.remoteEnabled ? `已启用/${status.git.syncMode}` : "未启用"}` : ""}。`;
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
          const text = `快照重建完成：恢复 ${stats.restored}，未变 ${stats.unchanged}，失效/跳过 ${stats.stale}，失败 ${stats.failed}。`;
          return okEnvelope(text, stats, stats.failed > 0 || stats.stale > 0);
        }
        if (action === "commit") {
          const result = await rt.storage.commit(message);
          const text = result.committed
            ? `已提交到本地知识仓库：${result.hash ?? "已提交"}。`
            : "没有需要提交的知识变更（或未启用 git 模式）。";
          return okEnvelope(text, result, false);
        }
        const sync = await rt.storage.sync();
        const text =
          sync.status === "disabled"
            ? "远端同步未启用（仅本地存储）。"
            : `远端同步结果：${sync.status}${sync.reason ? `（${sync.reason}）` : ""}。`;
        return okEnvelope(
          text,
          sync,
          sync.status === "conflict" || sync.status === "degraded" || sync.status === "blocked",
        );
      }),
  );
}
