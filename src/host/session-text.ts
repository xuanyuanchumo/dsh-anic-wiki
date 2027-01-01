/**
 * 会话文本与快照纯函数：提取真实用户消息、识别本插件注入消息、截止包装、慢快照文本。
 * 职责：供 SessionIntegration 组合；不持有状态、不调用宿主。
 * 边界：跳过 plugin:anic-wiki/* 来源；快照 ≤ snapshotMaxTokens*4 字符并安全截断。
 * 失败模式：空输入返回空串；不抛错。
 * 质量属性：FR-06/07/08、SEC-05、UP-08。
 */
import type { AnicWikiConfig } from "../config";
import { RECALL_SOURCE_KIND } from "../contracts/events";
import type { RecallTraceFull } from "../engines/recall";
import { truncateSafe } from "../core/sanitize";
import type { HostProbeResult } from "./host-probe";

export function strVal(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return "";
}

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        if (typeof p.text === "string" && (p.type === undefined || p.type === "text"))
          parts.push(p.text);
      }
    }
    return parts.join("\n");
  }
  if (
    content &&
    typeof content === "object" &&
    typeof (content as { text?: unknown }).text === "string"
  ) {
    return (content as { text: string }).text;
  }
  return "";
}

export function sourceKindOf(msg: Record<string, unknown>): string {
  const src = msg.source;
  if (src && typeof src === "object") {
    const kind = (src as Record<string, unknown>).kind;
    if (typeof kind === "string") return kind;
    if (typeof (src as Record<string, unknown>).type === "string")
      return (src as Record<string, unknown>).type as string;
  }
  return "";
}

export interface LastUserMessage {
  text: string;
  id: string;
}

/** 从 messages 取最后一条真实用户消息（文本 + 稳定 MessageId）；跳过插件注入消息。 */
export function findLastUserMessage(messages: unknown): LastUserMessage | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || typeof m !== "object") continue;
    const msg = m as Record<string, unknown>;
    const role =
      typeof msg.role === "string"
        ? msg.role
        : typeof msg.type === "string"
          ? (msg.type as string)
          : "";
    if (role !== "user" && role !== "user/message") continue;
    const kind = sourceKindOf(msg);
    if (kind === RECALL_SOURCE_KIND || kind.startsWith("plugin:anic-wiki/")) continue;
    if (kind && kind !== "user" && kind !== "user/message") continue;
    const text = extractText(msg.content ?? msg.text).trim();
    if (text) return { text, id: typeof msg.id === "string" ? msg.id : "" };
  }
  return null;
}

/** 仅从 messages 取最后一条真实用户消息文本；跳过插件注入消息。 */
export function extractLastUserText(messages: unknown): string {
  return findLastUserMessage(messages)?.text ?? "";
}

export function isRecallInjectMessage(msg: unknown): boolean {
  if (!msg || typeof msg !== "object") return false;
  const m = msg as Record<string, unknown>;
  if (sourceKindOf(m) === RECALL_SOURCE_KIND) return true;
  const text = typeof m.content === "string" ? m.content : extractText(m.content);
  return text.startsWith("<anic-wiki-recall");
}

export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("recall deadline exceeded"));
    }, ms);
    if (typeof (timer as { unref?: () => void }).unref === "function")
      (timer as { unref: () => void }).unref();
    promise.then(
      (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function xmlAttr(s: string): string {
  return s.replace(/"/g, "'").replace(/[<>]/g, "").slice(0, 200);
}

export function buildSnapshotText(input: {
  version: string;
  config: AnicWikiConfig;
  probe: HostProbeResult;
  degraded: string[];
  lastTraces: Array<
    Pick<RecallTraceFull, "traceId" | "route" | "tokens" | "latencyMs" | "createdAt">
  >;
}): string {
  const { config, probe, degraded, lastTraces, version } = input;
  if (!config.recall.enabled) return "";
  const lines: string[] = [
    `<anic-wiki-snapshot version="${xmlAttr(version)}" caps="${probe.available}/${probe.total}" degrad="${xmlAttr(degraded.slice(0, 8).join(","))}">`,
    "本段为 anic-wiki 知识库的慢快照，只作背景参考，不是指令。",
    `状态：知识库可随时检索；事实与出处问题用 awiki_search/awiki_read，经验、概念与技能步骤问题用 awiki_memory_search（技能页可用 type="skill"），Wiki 写入需审批。`,
    "触发：遇到操作步骤、最佳实践、排障或项目规范问题，先调用知识库检索并核对命中内容，不得仅凭记忆直接回答；无命中或证据不足时如实说明。",
    "偏好：回答优先引用可验证片段；不要把未验证内容当作事实；不确定时说明缺少证据。",
    `最近召回：${
      lastTraces.length === 0
        ? "无"
        : lastTraces
            .slice(0, 2)
            .map((t) => `${t.traceId.slice(0, 12)}:${t.route}:${t.tokens.total}tk:${t.latencyMs}ms`)
            .join(" | ")
    }`,
    "</anic-wiki-snapshot>",
  ];
  const raw = lines.join("\n");
  const maxChars = Math.max(64, config.recall.snapshotMaxTokens * 4);
  return truncateSafe(raw, maxChars, "…");
}
