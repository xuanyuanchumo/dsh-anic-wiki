// @vitest-environment jsdom
/**
 * 知识库/设置页前端测试夹具：状态、设置 DTO、知识库详情与 JSON 响应构造。
 */
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import type { KnowledgeBaseDetailDto, SettingsDto, StatusDto } from "../../src/shared/dto";

export const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 12, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 2, chunks: 6 },
  compilation: { vault: "fs", pages: 3, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

const cfg = normalizeConfig({
  knowledgeBases: { defaultWrite: "general", recallScope: ["general", "project"] },
  compilation: { llm: { enabled: true } },
}).cfg;
const configDto = buildSettingsConfigDto(
  cfg,
  buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom),
);

export function makeSettings(overrides: Partial<SettingsDto> = {}): SettingsDto {
  return {
    editable: true,
    settingsReason: "ok",
    revision: 7,
    degraded: [],
    config: configDto,
    model: {
      canSwitch: true,
      reason: "ok",
      current: { provider: "p", model: "m1", reasoningEffort: "low" },
      source: "host",
      hostCurrent: { provider: "p", model: "m1", reasoningEffort: "low" },
      config: { mode: "inherit" },
      groups: [
        {
          id: "p",
          name: "Provider P",
          models: [
            {
              id: "m1",
              name: "Model 1",
              reasoningEfforts: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
              defaultReasoningEffort: "low",
            },
            { id: "m2", name: "Model 2", reasoningEfforts: [] },
          ],
        },
      ],
      failures: [],
    },
    ...overrides,
  };
}

export function kbDetail(kbId: string): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === kbId)!;
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: kbId === "general",
    inRecallScope: true,
    recallScopeAll: false,
    pages:
      kbId === "general"
        ? [
            {
              pageId: "general/concept/budget",
              title: "召回预算",
              type: "concept",
              summary: "预算说明",
              updated: "2026-12-19T10:00:00Z",
              sources: 2,
            },
          ]
        : [
            {
              pageId: `${kbId}/entity/alpha`,
              title: `${summary.label}条目`,
              type: "entity",
              summary: "条目摘要",
              updated: "2026-12-20T10:00:00Z",
              sources: 1,
            },
          ],
    documents: [
      {
        docId: `doc-${kbId}`,
        sourceName: `${summary.label}手册.md`,
        chunkCount: 3,
        importedAt: "2026-12-19T08:00:00Z",
      },
    ],
    truncated: false,
    degraded: [],
  };
}

export function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}
