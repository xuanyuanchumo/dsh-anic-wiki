/**
 * awiki_import：导入本地资料到证据索引（只读源文件，不进入 Vault）。
 * 职责：校验路径与大小 → 解析 → 分块 → 写索引 → 返回计数与索引版本。
 * 边界：仅允许工作目录/用户主目录/DSH 目录内普通文件；不跟随符号链接；不执行源文件内容。
 * 失败模式：越权 AW_PATH_DENIED；超限 AW_IMPORT_TOO_LARGE；格式不支持 AW_IMPORT_UNSUPPORTED；重导入冲突 AW_BAD_REQUEST。
 * 质量属性：FR-08、SEC-02、REL-05。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { ASYNC_IMPORT_THRESHOLD_BYTES } from "../contracts/constants";
import { extractJobContext } from "../host/jobs-adapter";
import { signalOf } from "../host/runtime-lifecycle";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optStr } from "./validate";
import { optToolKb } from "./kb";

const IMPORT_SCHEMA = objectSchema({
  path: {
    type: "string",
    description: "本地文件绝对路径或相对当前工作目录路径（1-1024 字符）；与 url 二选一",
  },
  url: {
    type: "string",
    description:
      "网页地址（http/https，≤2048 字符）；经宿主可选 ctx.web.fetch 抓取并转文本，与 path 二选一",
  },
  format: {
    type: "string",
    enum: ["auto", "md", "txt", "yaml", "json", "docx", "pdf"],
    description:
      "本地文件格式，默认 auto；docx/pdf 需宿主 subprocess 可选适配器；url 导入不用此参数",
  },
  replace: { type: "boolean", description: "内容变化时是否覆盖旧版本，默认 false" },
  kb: { type: "string", description: "目标知识库 ID（缺省取配置 defaultWrite）" },
});

export function createImportTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_import",
    "导入本地文档或网页到证据库：本地支持 Markdown/TXT/YAML/JSON（docx/pdf 经宿主 subprocess 可选适配器）；网页经宿主可选 ctx.web.fetch 抓取并提取标题/站点/抓取时间元数据；按标题分块建索引，未变化内容幂等跳过。",
    IMPORT_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = asObject(raw);
        const signal = signalOf(exec);
        const filePath = optStr(args, "path", 1024);
        const url = optStr(args, "url", 2048);
        if ((filePath ? 1 : 0) + (url ? 1 : 0) !== 1) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "awiki_import 需要且只能提供 path 或 url 之一",
            "本地文件传 path；网页传 http/https url",
          );
        }
        const fmtRaw = optStr(args, "format", 16);
        const format = fmtRaw === undefined || fmtRaw === "auto" ? "auto" : fmtRaw;
        if (
          format !== "auto" &&
          format !== "md" &&
          format !== "txt" &&
          format !== "yaml" &&
          format !== "json" &&
          format !== "docx" &&
          format !== "pdf"
        ) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "format 仅支持 auto/md/txt/json/yaml/docx/pdf",
            "改用支持的格式",
          );
        }
        if (url && format !== "auto") {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "url 导入自动识别 HTML/文本，不支持显式 format",
            "移除 format 参数后重试",
          );
        }
        const replace = optBool(args, "replace", false);
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        const workspace =
          filePath && typeof rt.resolveWorkspaceDir === "function"
            ? await rt.resolveWorkspaceDir(exec)
            : undefined;
        const plan = filePath
          ? await rt.importer.planImport({
              path: filePath,
              ...(format !== "auto" ? { format } : {}),
              replace,
              ...(kb ? { kbId: kb } : {}),
              ...(workspace ? { workspaceDir: workspace.dir } : {}),
              ...(signal ? { signal } : {}),
            })
          : await rt.importer.planUrlImport({
              url: url ?? "",
              replace,
              ...(kb ? { kbId: kb } : {}),
              ...(signal ? { signal } : {}),
            });
        if (plan.kind === "unchanged") {
          const res = plan.result;
          return okEnvelope(
            `文档未变化，已跳过：${res.sourceName}（docId=${res.docId}，知识库=${res.kbId}，${res.chunks} 片段，sha256=${res.sha256.slice(0, 12)}，索引版本 ${rt.importer.indexVersion}）。`,
            { ...res, indexVersion: rt.importer.indexVersion },
            false,
          );
        }
        const large = plan.byteSize > ASYNC_IMPORT_THRESHOLD_BYTES;
        if (large && rt.jobs?.available) {
          const started = rt.jobs.startTask({
            kind: "anic-wiki-import",
            label: `anic-wiki import ${plan.sourceName}`,
            ...extractJobContext(exec),
            task: async (job) => {
              job.progress(`importing ${plan.sourceName}`);
              const res = await rt.importer.executeImport(plan, { signal: job.signal });
              job.progress("done");
              job.append(`imported ${res.sourceName}: ${res.chunks} chunks, ${res.outcome}\n`);
              return res;
            },
          });
          if (started.ok) {
            const queuedOutcome = plan.existing ? "replaced" : "imported";
            const text = `已提交后台导入任务：${plan.sourceName}（docId=${plan.docId}，知识库=${plan.kbId}，jobId=${started.jobId}）。使用 job_output 查看进度与结果。`;
            return okEnvelope(
              text,
              {
                docId: plan.docId,
                sourceName: plan.sourceName,
                kbId: plan.kbId,
                chunks: 0,
                indexed: false,
                sha256: plan.sha256,
                outcome: queuedOutcome,
                jobId: started.jobId,
                indexVersion: rt.importer.indexVersion,
              },
              false,
            );
          }
        }
        const jobsDegraded = large;
        const res = await rt.importer.executeImport(plan, signal ? { signal } : {});
        const degraded = jobsDegraded || res.degraded;
        const verb =
          res.outcome === "unchanged"
            ? "未变化，已跳过"
            : res.outcome === "replaced"
              ? "已覆盖导入"
              : "已导入";
        const suffix = jobsDegraded ? "（后台任务不可用，已同步执行；degraded:jobs）" : "";
        const text = `文档${verb}：${res.sourceName}（docId=${res.docId}，知识库=${res.kbId}，${res.chunks} 片段，sha256=${res.sha256.slice(0, 12)}，索引版本 ${rt.importer.indexVersion}）${suffix}。`;
        const reasons = new Set<string>();
        if (jobsDegraded) reasons.add("jobs");
        if (res.degraded) reasons.add("import-fallback");
        return okEnvelope(
          text,
          {
            ...res,
            indexVersion: rt.importer.indexVersion,
            ...(reasons.size > 0 ? { degradedReasons: [...reasons] } : {}),
          },
          degraded,
        );
      }),
  );
}
