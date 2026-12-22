/**
 * ConsoleService 单测：知识库详情、设置快照/写入、默认模型切换、反馈（含宿主能力降级与冲突）。
 */
import { describe, expect, it, vi } from "vite-plus/test";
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
};

function makeHarness(overrides: HarnessOverrides = {}) {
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
    agentDefaultModel,
    liveCfg: () => liveCfg,
    revision: () => revision,
  };
}

async function expectConsoleError(fn: () => Promise<unknown>, code: string): Promise<ConsoleError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConsoleError);
    expect((err as ConsoleError).code).toBe(code);
    return err as ConsoleError;
  }
  throw new Error(`expected ConsoleError ${code}`);
}

describe("ConsoleService knowledge base detail", () => {
  it("returns isolated KB detail with page/document lists and no local paths", async () => {
    const { service } = makeHarness();
    const detail = await service.getKnowledgeBaseDetail("general", 20);
    expect(detail.kb.id).toBe("general");
    expect(detail.kb.documents).toBe(2); // doc-general + doc-default whose documentKnowledgeBaseId falls back to general
    expect(detail.kb.pages).toBe(2);
    expect(detail.isDefaultWrite).toBe(false);
    expect(detail.inRecallScope).toBe(true);
    expect(detail.recallScopeAll).toBe(false);
    expect(detail.pages.map((p) => p.title)).toEqual(["召回预算", "编年史"]);
    expect(detail.pages[0]).toMatchObject({ type: "concept", sources: 2 });
    expect(detail.documents.map((d) => d.docId)).toEqual(["doc-general", "doc-default"]);
    expect(detail.documents.map((d) => d.sourceType)).toEqual(["web", "file"]);
    expect(detail.documents[1]!.sourceName).toBe("未命名文档");
    const json = JSON.stringify(detail);
    expect(json).not.toContain("/secret/");
    expect(json).not.toContain("sourcePath");
    expect(json).not.toContain("siteDomain");
    expect(detail.degraded).toEqual(["host:jobs"]);
    const project = await service.getKnowledgeBaseDetail("project", 20);
    expect(project.documents.map((d) => d.sourceType)).toEqual(["workspace_scan"]);
  });

  it("clamps limit, reports truncation, and rejects unknown KB", async () => {
    const { service } = makeHarness();
    const detail = await service.getKnowledgeBaseDetail("general", 1);
    expect(detail.pages).toHaveLength(1);
    expect(detail.documents).toHaveLength(1);
    expect(detail.truncated).toBe(true);
    await expectConsoleError(() => service.getKnowledgeBaseDetail("nope", 20), "unknown_kb");
  });
});

describe("ConsoleService health overview", () => {
  it("validates knowledge base scope and delegates to the health provider", async () => {
    const dto = {
      kb: "general",
      generatedAt: "2026-12-20T00:00:00.000Z",
      summary: { conflicts: 0, missingApplicability: 0, stale: 0 },
      conflictCandidates: [],
      missingApplicability: [],
      staleCandidates: [],
      baselineDrift: null,
      degraded: [],
    };
    const health = vi.fn(async (_kbId?: string) => dto);
    const { service } = makeHarness({ health });
    expect(await service.getHealthOverview(undefined)).toBe(dto);
    expect(health).toHaveBeenLastCalledWith(undefined);
    expect(await service.getHealthOverview(" general ")).toBe(dto);
    expect(health).toHaveBeenLastCalledWith("general");
    expect(await service.getHealthOverview("ALL")).toBe(dto);
    expect(health).toHaveBeenLastCalledWith(undefined);
    await expectConsoleError(() => service.getHealthOverview("nope"), "unknown_kb");
    await expectConsoleError(() => service.getHealthOverview("../x"), "unknown_kb");
  });

  it("reports health_unavailable when no health provider is wired", async () => {
    const { service } = makeHarness();
    await expectConsoleError(() => service.getHealthOverview(undefined), "health_unavailable");
  });
});

describe("ConsoleService settings snapshot and update", () => {
  it("reads effective config + model catalog and marks editable", async () => {
    const { service } = makeHarness();
    const dto = await service.readSettingsSnapshot();
    expect(dto.editable).toBe(true);
    expect(dto.settingsReason).toBe("ok");
    expect(dto.revision).toBe(3);
    expect(dto.config.knowledgeBases.defaultWrite).toBe("project");
    expect(dto.config.knowledgeBases.recallScope).toEqual(["general"]);
    expect(dto.model.canSwitch).toBe(true);
    expect(dto.model.current).toEqual({
      provider: "openai",
      model: "gpt-a",
      reasoningEffort: "low",
    });
    expect(dto.model.groups[0]!.models[0]).toMatchObject({
      id: "gpt-a",
      reasoningEfforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
      defaultReasoningEffort: "low",
    });
    expect(dto.model.failures).toEqual([{ id: "broken", name: "Broken", message: "unauthorized" }]);
  });

  it("degrades cleanly when host services are absent", async () => {
    const { service } = makeHarness({ withServices: false });
    const dto = await service.readSettingsSnapshot();
    expect(dto.editable).toBe(false);
    expect(dto.settingsReason).toBe("settings_unavailable");
    expect(dto.model).toMatchObject({ canSwitch: false, current: null, groups: [] });
    await expectConsoleError(
      () => service.updateConfig({ expectedRevision: 0, patch: { recall: { enabled: false } } }),
      "settings_unavailable",
    );
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_switch_unavailable",
    );
  });

  it("updates allowlisted config via host settings.update and bumps revision", async () => {
    const { service, update, revision, liveCfg } = makeHarness();
    const next = await service.updateConfig({
      expectedRevision: 3,
      patch: {
        knowledgeBases: { defaultWrite: "general" },
        recall: { enabled: false, topK: 4 },
      },
    });
    expect(update).toHaveBeenCalledWith(
      "dsh-anic-wiki",
      { knowledgeBases: { defaultWrite: "general" }, recall: { enabled: false, topK: 4 } },
      3,
    );
    expect(revision()).toBe(4);
    expect(liveCfg().knowledgeBases.defaultWrite).toBe("general");
    expect(next.editable).toBe(true);
    expect(next.revision).toBe(4);
    expect(next.config.knowledgeBases.defaultWrite).toBe("general");
  });

  it("updates storage/git config through settings.update and reports restart-required fields", async () => {
    const { service, update, liveCfg } = makeHarness({
      restartRequired: () => (liveCfg().storage.mode === "git" ? ["storage.mode"] : []),
    });
    const initial = await service.readSettingsSnapshot();
    expect(initial.restartRequired).toBeUndefined();
    expect(initial.config.storage?.mode).toBe("local");

    const next = await service.updateConfig({
      expectedRevision: 3,
      patch: {
        storage: {
          mode: "git",
          git: {
            branch: "feature/kb",
            remote: { enabled: true, url: "https://github.com/owner/repo" },
          },
        },
      },
    });
    expect(update).toHaveBeenCalledWith(
      "dsh-anic-wiki",
      {
        storage: {
          mode: "git",
          git: {
            branch: "feature/kb",
            remote: { enabled: true, url: "https://github.com/owner/repo.git" },
          },
        },
      },
      3,
    );
    expect(liveCfg().storage.git.remote.url).toBe("https://github.com/owner/repo.git");
    expect(next.restartRequired).toEqual(["storage.mode"]);
    expect(next.config.storage?.mode).toBe("git");
    expect(JSON.stringify(next)).not.toContain("dataRoot");

    const bad = await service
      .updateConfig({
        expectedRevision: 4,
        patch: { storage: { git: { remote: { url: "https://user:pat@github.com/o/r.git" } } } },
      })
      .catch((e) => e as ConsoleError);
    expect(bad).toMatchObject({ code: "invalid_patch" });
  });

  it("maps revision conflicts and rejects malformed/unknown patches without calling host", async () => {
    const { service, update } = makeHarness();
    await expectConsoleError(
      () => service.updateConfig({ expectedRevision: 1, patch: { recall: { topK: 5 } } }),
      "settings_conflict",
    );
    await expectConsoleError(
      () =>
        service.updateConfig({
          expectedRevision: 3,
          patch: { knowledgeBases: { defaultWrite: "nope" } },
        }),
      "unknown_kb",
    );
    await expectConsoleError(
      () => service.updateConfig({ expectedRevision: 3, patch: { unknown: true } }),
      "invalid_patch",
    );
    await expectConsoleError(
      () => service.updateConfig({ patch: { recall: { topK: 5 } } }),
      "invalid_body",
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("creates, edits and removes custom knowledge bases atomically with reference guards", async () => {
    const { service, update } = makeHarness();
    const created = await service.updateConfig({
      expectedRevision: 3,
      patch: {
        knowledgeBases: {
          custom: [
            {
              id: "team-notes",
              label: "团队知识库",
              description: "团队协作约定",
              captureMode: "off",
            },
          ],
          defaultWrite: "team-notes",
          recallScope: ["general", "team-notes"],
        },
      },
    });
    expect(created.revision).toBe(4);
    expect(created.config.knowledgeBases.defaultWrite).toBe("team-notes");
    expect(created.config.knowledgeBases.recallScope).toEqual(["general", "team-notes"]);
    const item = created.config.knowledgeBases.items.find((kb) => kb.id === "team-notes");
    expect(item).toMatchObject({
      label: "团队知识库",
      description: "团队协作约定",
      builtin: false,
      captureMode: "off",
      kind: "custom",
    });

    const edited = await service.updateConfig({
      expectedRevision: 4,
      patch: {
        knowledgeBases: {
          custom: [
            {
              id: "team-notes",
              label: "团队手册",
              description: "更新后的说明",
              captureMode: "proposal",
            },
          ],
        },
      },
    });
    expect(edited.revision).toBe(5);
    expect(edited.config.knowledgeBases.items.find((kb) => kb.id === "team-notes")?.label).toBe(
      "团队手册",
    );

    // 仍被 defaultWrite / recallScope 引用且未同步改写时必须拒绝，且不调用宿主
    await expectConsoleError(
      () =>
        service.updateConfig({
          expectedRevision: 5,
          patch: { knowledgeBases: { custom: [] } },
        }),
      "kb_in_use",
    );
    expect(update).toHaveBeenCalledTimes(2);

    // 同一次 patch 内回退默认写入并收敛召回范围后允许移除
    const removed = await service.updateConfig({
      expectedRevision: 5,
      patch: {
        knowledgeBases: { custom: [], defaultWrite: "general", recallScope: ["general"] },
      },
    });
    expect(removed.revision).toBe(6);
    expect(removed.config.knowledgeBases.items.map((kb) => kb.id)).toEqual([
      "general",
      "experience",
      "project",
    ]);
    expect(removed.config.knowledgeBases.defaultWrite).toBe("general");
    expect(removed.config.knowledgeBases.recallScope).toEqual(["general"]);
  });

  it("rejects malformed custom knowledge bases before touching host settings", async () => {
    const { service, update } = makeHarness();
    const badPatches: unknown[] = [
      { knowledgeBases: { custom: "nope" } },
      { knowledgeBases: { custom: [{ id: "general", label: "占用内置", description: "" }] } },
      { knowledgeBases: { custom: [{ id: "BAD_ID", label: "非法 ID", description: "" }] } },
      {
        knowledgeBases: {
          custom: [
            { id: "dup", label: "一", description: "" },
            { id: "dup", label: "二", description: "" },
          ],
        },
      },
      { knowledgeBases: { custom: [{ id: "team", label: "", description: "" }] } },
      { knowledgeBases: { custom: [{ id: "team", label: "名", description: "长".repeat(201) }] } },
      {
        knowledgeBases: {
          custom: [{ id: "team", label: "名", description: "", captureMode: "auto" }],
        },
      },
      { knowledgeBases: { custom: [{ id: "team", label: "名", description: "", extra: 1 }] } },
    ];
    for (const patch of badPatches) {
      await expectConsoleError(
        () => service.updateConfig({ expectedRevision: 3, patch }),
        "invalid_patch",
      );
    }
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ConsoleService model switch", () => {
  it("saves validated selection and applies model default reasoning effort", async () => {
    const { service, agentDefaultModel } = makeHarness();
    const res = await service.switchModel({ provider: "openai", model: "gpt-b" });
    expect(agentDefaultModel.saveSelection).toHaveBeenCalledWith({
      provider: "openai",
      model: "gpt-b",
    });
    expect(res.current).toEqual({ provider: "openai", model: "gpt-b" });

    const res2 = await service.switchModel({
      provider: "openai",
      model: "gpt-a",
      reasoningEffort: "high",
    });
    expect(res2.current).toEqual({
      provider: "openai",
      model: "gpt-a",
      reasoningEffort: "high",
    });
  });

  it("rejects unknown provider/model/effort and empty catalog", async () => {
    const { service, saveSelection } = makeHarness();
    await expectConsoleError(
      () => service.switchModel({ provider: "nope", model: "gpt-a" }),
      "model_unknown",
    );
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-a", reasoningEffort: "ultra" }),
      "model_unknown",
    );
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "bad model" }),
      "model_unknown",
    );
    const empty = makeHarness({ catalogEmpty: true });
    await expectConsoleError(
      () => empty.service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_unavailable",
    );
    expect(saveSelection).not.toHaveBeenCalled();
  });

  it("fails with model_switch_unavailable when host did not persist selection", async () => {
    const { service, agentDefaultModel } = makeHarness();
    agentDefaultModel.saveSelection.mockImplementationOnce(async () => undefined);
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_switch_unavailable",
    );
  });
});

describe("ConsoleService feedback", () => {
  it("records feedback with hashed note only and validates input", () => {
    const { service } = makeHarness();
    const rec = service.submitFeedback({
      kind: "wrong",
      targetId: "trace-1",
      note: "这里是私密原文",
    });
    expect(rec.recorded).toBe(true);
    expect(rec.targetId).toBe("trace-1");
    expect(rec.noteHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(rec)).not.toContain("私密原文");
    expect(() => service.submitFeedback({ kind: "bad", targetId: "x" })).toThrow(ConsoleError);
  });

  it("lists recent feedback newest-first without exposing note text and clamps limit", () => {
    const { service } = makeHarness();
    service.submitFeedback({ kind: "wrong", targetId: "trace-1", note: "私密原文一" });
    service.submitFeedback({ kind: "missing", targetId: "doc-2#c1", note: "私密原文二" });
    service.submitFeedback({ kind: "stale", targetId: "page-3" });
    const latest = service.listFeedback(1);
    expect(latest.items).toHaveLength(1);
    expect(latest.items[0]).toMatchObject({ kind: "stale", targetId: "page-3" });
    expect(latest.items[0]!.noteHash).toMatch(/^[0-9a-f]{16}$/);
    const all = service.listFeedback(20);
    expect(all.items.map((item) => item.targetId)).toEqual(["page-3", "doc-2#c1", "trace-1"]);
    expect(JSON.stringify(all)).not.toContain("私密原文");
    expect(service.listFeedback(0).items).toHaveLength(1);
    expect(service.listFeedback(Number.NaN).items).toHaveLength(3);
  });
});
