// @vitest-environment node
/**
 * ConsoleService 单测夹具：宿主设置/模型/索引/知识库 mock 与结构化错误断言。
 */
import { expect, vi } from "vite-plus/test";
import { normalizeConfig } from "../../src/config-normalize";
import { GovernanceEngine } from "../../src/engines/governance";
import { ConsoleError, createConsoleService } from "../../src/host/console-service";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";

function deepMerge(target: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const out = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = deepMerge(
        out[key] && typeof out[key] === "object" ? out[key] : {},
        value as Record<string, unknown>,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

type HarnessOverrides = {
  withServices?: boolean;
  catalogEmpty?: boolean;
  health?: (kbId?: string) => Promise<any>;
  restartRequired?: () => string[];
  /** 宿主 settings.update 是否可写（模拟只读部署）。 */
  readOnly?: boolean;
};

export function makeHarness(overrides: HarnessOverrides = {}) {
  const { cfg } = normalizeConfig({
    knowledgeBases: { defaultWrite: "project", recallScope: ["general"] },
  });
  let liveCfg = cfg;
  let revision = 3;
  let current: { provider: string; model: string; reasoningEffort?: string } = {
    provider: "openai",
    model: "gpt-a",
    reasoningEffort: "low",
  };
  const update = vi.fn(async (_ns: string, patch: Record<string, unknown>, expected: number) => {
    if (overrides.readOnly) throw new Error("settings namespace is read-only");
    if (expected !== revision) {
      throw Object.assign(new Error("conflict"), { code: "SETTINGS_CONFLICT" });
    }
    liveCfg = deepMerge(liveCfg as unknown as Record<string, unknown>, patch) as typeof cfg;
    revision += 1;
  });
  const saveSelection = vi.fn(async (sel: typeof current) => {
    current = { ...sel };
  });
  const settings = {
    describe: vi.fn(() => [{ ns: "dsh-anic-wiki", revision, value: liveCfg }]),
    update,
    ...(overrides.readOnly ? { writable: false } : {}),
  };
  const modelController = {
    catalog: vi.fn(async () =>
      overrides.catalogEmpty
        ? { default: null, groups: [], failures: [] }
        : {
            default: { provider: "openai", model: "gpt-a" },
            groups: [
              {
                id: "openai",
                name: "OpenAI",
                models: [
                  {
                    id: "gpt-a",
                    name: "GPT A",
                    description: "快速模型",
                    reasoning: {
                      efforts: [
                        { id: "low", name: "Low" },
                        { id: "high", name: "High" },
                      ],
                      defaultEffort: "low",
                    },
                  },
                  { id: "gpt-b", name: "GPT B" },
                ],
              },
              { id: "broken", name: "Broken", models: [] },
            ],
            failures: [{ id: "broken", name: "Broken", message: "unauthorized" }],
          },
    ),
  };
  const agentDefaultModel = {
    currentSelection: vi.fn(() => ({ ...current })),
    saveSelection,
  };
  const services: Record<string, unknown> = {
    settings,
    modelController,
    agentDefaultModel,
  };
  const ctx = {
    get: (name: string) => (overrides.withServices === false ? undefined : services[name]),
  };
  const index = {
    listDocuments: vi.fn(async () => [
      {
        docId: "doc-general",
        sourceName: "通用手册.md",
        chunkCount: 4,
        importedAt: "2026-12-19T08:00:00Z",
        kbId: "general",
        sourceType: "web",
        sourceMeta: { siteDomain: "docs.example.com", pageTitle: "通用手册" },
        sourcePath: "/secret/path/should-not-leak.md",
      },
      {
        docId: "doc-project",
        sourceName: "项目设计.md",
        chunkCount: 2,
        importedAt: "2026-12-20T08:00:00Z",
        kbId: "project",
        sourceType: "workspace_scan",
      },
      { docId: "doc-default", sourceName: "", chunkCount: 1, importedAt: "" },
    ]),
  };
  const wiki = {
    kind: "fs",
    listPages: vi.fn(async () => [
      {
        pageId: "general/concept/budget",
        title: "召回预算",
        type: "concept",
        summary: "预算说明",
        updated: "2026-12-19T10:00:00Z",
        sources: [{ docId: "doc-general" }, { docId: "doc-general" }],
        kbId: "general",
        sourcePath: "/secret/page.md",
      },
      {
        pageId: "project/entity/alpha",
        title: "Alpha 项目",
        type: "entity",
        summary: "项目概览",
        updated: "2026-12-20T10:00:00Z",
        sources: [],
        kbId: "project",
      },
      {
        pageId: "general/daily/2026-12-20",
        title: "编年史",
        type: "daily",
        summary: "",
        updated: "",
        sources: [],
      },
    ]),
  };
  const governance = new GovernanceEngine(() => new Date("2026-12-20T12:00:00.000Z"));
  const service = createConsoleService({
    ctx,
    get config() {
      return liveCfg;
    },
    descriptors: () => buildKnowledgeBaseDescriptors(liveCfg.knowledgeBases.custom),
    index: index as never,
    wiki,
    governance,
    ...(overrides.health ? { health: overrides.health } : {}),
    ...(overrides.restartRequired ? { restartRequired: overrides.restartRequired } : {}),
    degraded: () => ["host:jobs"],
  });
  return {
    service,
    update,
    saveSelection,
    settings,
    modelController,
    agentDefaultModel,
    liveCfg: () => liveCfg,
    revision: () => revision,
  };
}

export async function expectConsoleError(
  fn: () => Promise<unknown>,
  code: string,
): Promise<ConsoleError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConsoleError);
    expect((err as ConsoleError).code).toBe(code);
    return err as ConsoleError;
  }
  throw new Error(`expected ConsoleError ${code}`);
}
