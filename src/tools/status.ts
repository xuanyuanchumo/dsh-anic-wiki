/**
 * awiki_status：插件健康状态与降级原因（文本 + StatusDto）。
 * 职责：返回版本/宿主能力/存储计数/提案数/最近召回。
 * 边界：只读；不包含路径、正文或凭据。
 * 失败模式：存储计数失败转为降级原因，不抛业务错误。
 * 质量属性：FR-11、OBS-06、COMPAT-02。
 */
import { STATUS_SCHEMA } from "../contracts/tools";
import { okEnvelope } from "../contracts/errors";
import { makeTool, type ToolRuntime } from "./types";
import { guarded } from "./validate";

export function createStatusTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_status",
    "查看 anic-wiki 插件当前状态：证据库计数、Wiki 页面与待审提案、最近召回、宿主能力与降级原因。",
    STATUS_SCHEMA,
    () =>
      guarded(async () => {
        const dto = await rt.status();
        const last = dto.lastRecall
          ? `最近召回 ${dto.lastRecall.traceId}（${dto.lastRecall.route}/${dto.lastRecall.tokens.total}tk/${dto.lastRecall.latencyMs}ms）`
          : "尚无召回记录";
        const deg = dto.degraded.length ? `；降级：${dto.degraded.join(", ")}` : "";
        const assumed =
          dto.host.assumed && dto.host.assumed.length > 0
            ? `（含声明性假设 ${dto.host.assumed.join(",")}）`
            : "";
        const wiring = dto.wiring
          ? `；事件接线 召回${dto.wiring.recallWired ? `已接线(${dto.wiring.preStepSeen}次)` : "待验证"}、捕获${dto.wiring.captureWired ? "已接线" : "待验证"}`
          : "";
        const st = dto.storage
          ? `存储 ${dto.storage.mode}/${dto.storage.snapshotPolicy}，知识包 ${dto.storage.packs.length}${dto.storage.git ? `，git ${dto.storage.git.initialized ? (dto.storage.git.readOnly ? "只读" : "就绪") : "未初始化"}` : ""}`
          : "";
        const text = [
          `anic-wiki ${dto.version}：证据 ${dto.evidence.backend}（${dto.evidence.documents} 文档/${dto.evidence.chunks} 片段），Wiki ${dto.compilation.vault}（${dto.compilation.pages} 页面/${dto.compilation.proposalsPending} 待审提案）。`,
          `${st ? `${st}；` : ""}工具已注册 ${dto.tools.registered}${dto.tools.failed ? `（失败 ${dto.tools.failed}）` : ""}；宿主能力 ${dto.host.caps.available}/${dto.host.caps.total}${dto.host.caps.missing.length ? `（缺 ${dto.host.caps.missing.join(",")}）` : ""}${assumed}${wiring}；${last}${deg}。`,
        ].join("\n");
        return okEnvelope(text, dto, dto.degraded.length > 0);
      }),
  );
}
