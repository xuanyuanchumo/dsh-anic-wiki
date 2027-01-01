/**
 * 设置/反馈/模型切换纯校验与配置投影单测。
 */
import { describe, expect, it } from "vite-plus/test";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import {
  FEEDBACK_KIND_VALUES,
  buildSettingsConfigDto,
  validateFeedbackRequest,
  validateModelSwitchRequest,
  validateSettingsPatch,
} from "../../src/shared/settings";
import {
  buildSettingsPatch,
  currentModelOption,
  decodeModelOption,
  draftFromSettingsConfig,
  encodeModelOption,
  modelChoices,
} from "../../src/client/settings-form";
import type { SettingsDto } from "../../src/shared/dto";

const cfg = normalizeConfig({
  knowledgeBases: {
    defaultWrite: "project",
    recallScope: ["general", "project"],
    custom: [{ id: "ops-runbook", label: "运维手册", description: "值班经验" }],
  },
  compilation: { llm: { enabled: true } },
  governance: { approvalRequired: true },
}).cfg;
const descriptors = buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom);

describe("settings pure validation", () => {
  it("projects sanitized effective config including custom knowledge bases", () => {
    const dto = buildSettingsConfigDto(cfg, descriptors);
    expect(dto.model).toEqual({ mode: "inherit" });
    expect(dto.knowledgeBases.defaultWrite).toBe("project");
    expect(dto.knowledgeBases.recallScope).toEqual(["general", "project"]);
    expect(dto.knowledgeBases.items.map((kb) => kb.id)).toEqual([
      "general",
      "experience",
      "project",
      "ops-runbook",
    ]);
    expect(dto.compilation.llmEnabled).toBe(true);
    expect(dto.governance.approvalRequired).toBe(true);
    expect(dto.governance.proposalRetentionDays).toBeGreaterThan(0);
    expect(dto.ui.routePrefix).toBe("/api/anic-wiki");
  });

  it("normalizes plugin model config fail-soft and defaults to inherit", () => {
    const fallback = normalizeConfig({});
    expect(fallback.cfg.model).toEqual({
      mode: "inherit",
      provider: "",
      model: "",
      reasoningEffort: "",
    });
    expect(fallback.degraded).toEqual([]);

    const custom = normalizeConfig({
      model: { mode: "custom", provider: "openai", model: "gpt-b", reasoningEffort: "high" },
    });
    expect(custom.cfg.model).toEqual({
      mode: "custom",
      provider: "openai",
      model: "gpt-b",
      reasoningEffort: "high",
    });
    expect(custom.degraded).toEqual([]);

    // inherit 下忽略残留字段
    const inherit = normalizeConfig({
      model: { mode: "inherit", provider: "openai", model: "gpt-b", reasoningEffort: "high" },
    });
    expect(inherit.cfg.model).toEqual({
      mode: "inherit",
      provider: "",
      model: "",
      reasoningEffort: "",
    });
    expect(inherit.degraded).toEqual([]);

    // 非法 custom 回退 inherit 并记录 degraded
    for (const raw of [
      { mode: "custom" },
      { mode: "custom", provider: "bad provider", model: "m" },
      { mode: "custom", provider: "p", model: "bad model" },
      { mode: "custom", provider: "p", model: "m", reasoningEffort: "bad effort" },
      { mode: "auto" },
      { mode: "custom", provider: 1, model: "m" },
    ]) {
      const res = normalizeConfig({ model: raw });
      expect(res.degraded.length).toBeGreaterThan(0);
      if (raw.mode === "custom" && raw.provider === "p" && raw.model === "m") {
        // 仅推理强度非法：保留模型选择，清空非法档位
        expect(res.cfg.model.mode).toBe("custom");
        expect(res.cfg.model.reasoningEffort).toBe("");
      } else {
        expect(res.cfg.model.mode).toBe("inherit");
      }
    }
  });

  it("accepts allowlisted patches and rejects unknown or out-of-range fields", () => {
    const ok = validateSettingsPatch(
      {
        expectedRevision: 2,
        patch: {
          knowledgeBases: { defaultWrite: "general", recallScope: ["project", "project"] },
          compilation: { autoCapture: { mode: "off" }, llm: { enabled: false } },
          recall: { enabled: false, route: "both", topK: 3, wikiTopK: 7 },
          governance: { proposalRetentionDays: 14, proposalMaxCount: 80 },
          observability: { enabled: false, retentionDays: 7 },
          audit: { sessionRecords: false },
          ui: { maxSearchResults: 8, refreshIntervalMs: 500 },
        },
      },
      {
        descriptors,
        defaultWrite: "project",
        recallScope: ["general", "project"],
      },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.knowledgeBases?.recallScope).toEqual(["project"]);
      expect(ok.value.ui).toEqual({ maxSearchResults: 8, refreshIntervalMs: 500 });
    }

    const cases: unknown[] = [
      { patch: {}, expectedRevision: 1 },
      { patch: { unknown: true }, expectedRevision: 1 },
      { patch: { knowledgeBases: { defaultWrite: "nope" } }, expectedRevision: 1 },
      { patch: { knowledgeBases: { recallScope: ["nope"] } }, expectedRevision: 1 },
      { patch: { knowledgeBases: { recallScope: "general" } }, expectedRevision: 1 },
      { patch: { recall: { topK: 0 } }, expectedRevision: 1 },
      { patch: { recall: { topK: 11 } }, expectedRevision: 1 },
      { patch: { recall: { wikiTopK: 1.5 } }, expectedRevision: 1 },
      { patch: { recall: { route: "magic" } }, expectedRevision: 1 },
      { patch: { compilation: { llm: { enabled: "yes" } } }, expectedRevision: 1 },
      { patch: { compilation: { autoCapture: { mode: "auto" } } }, expectedRevision: 1 },
      { patch: { ui: { refreshIntervalMs: 200 } }, expectedRevision: 1 },
      { patch: { ui: { maxSearchResults: 99 } }, expectedRevision: 1 },
      { patch: { observability: { retentionDays: 0 } }, expectedRevision: 1 },
      { patch: { governance: { proposalMaxCount: 501 } }, expectedRevision: 1 },
      { patch: { recall: { enabled: true } }, expectedRevision: 1, extra: 1 },
    ];
    for (const raw of cases) {
      expect(
        validateSettingsPatch(raw, {
          descriptors,
          defaultWrite: "project",
          recallScope: ["general", "project"],
        }).ok,
      ).toBe(false);
    }
  });

  it("validates feedback inputs and trims text without accepting control characters", () => {
    expect(FEEDBACK_KIND_VALUES).toEqual(["wrong", "missing", "stale", "misjudged"]);
    const ok = validateFeedbackRequest({
      kind: "stale",
      targetId: "  doc-1#c2  ",
      note: "  已经过时  ",
    });
    expect(ok).toEqual({
      ok: true,
      value: { kind: "stale", targetId: "doc-1#c2", note: "已经过时" },
    });
    expect(validateFeedbackRequest({ kind: "stale", targetId: "doc-1", note: "" }).ok).toBe(true);
    for (const raw of [
      null,
      { kind: "other", targetId: "doc" },
      { kind: "wrong", targetId: "   " },
      { kind: "wrong", targetId: "a\nb" },
      { kind: "wrong", targetId: "x".repeat(201) },
      { kind: "wrong", targetId: "doc", note: "x".repeat(501) },
      { kind: "wrong", targetId: "doc", note: 42 },
      { kind: "wrong", targetId: "doc", extra: true },
    ]) {
      expect(validateFeedbackRequest(raw).ok).toBe(false);
    }
  });

  it("validates custom knowledge-base patches and rejects dangling references atomically", () => {
    const ctx = {
      descriptors,
      defaultWrite: "project",
      recallScope: ["general", "project"],
    };
    const added = validateSettingsPatch(
      {
        expectedRevision: 3,
        patch: {
          knowledgeBases: {
            custom: [
              {
                id: "team-notes",
                label: "团队知识库",
                description: "协作约定",
                captureMode: "off",
              },
            ],
            defaultWrite: "team-notes",
            recallScope: ["general", "team-notes"],
          },
        },
      },
      ctx,
    );
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.value.knowledgeBases?.custom).toEqual([
        { id: "team-notes", label: "团队知识库", description: "协作约定", captureMode: "off" },
      ]);
      expect(added.value.knowledgeBases?.defaultWrite).toBe("team-notes");
      expect(added.value.knowledgeBases?.recallScope).toEqual(["general", "team-notes"]);
    }

    // 删除仍被默认写入指向的自定义库且未同步改写默认写入 -> kb_in_use
    const keepDefault = validateSettingsPatch(
      { expectedRevision: 3, patch: { knowledgeBases: { custom: [] } } },
      { descriptors, defaultWrite: "ops-runbook", recallScope: ["general", "project"] },
    );
    expect(keepDefault).toEqual({ ok: false, reason: "kb_in_use" });

    // 删除仍被召回范围引用的自定义库且未同步改写范围 -> kb_in_use
    const keepScope = validateSettingsPatch(
      { expectedRevision: 3, patch: { knowledgeBases: { custom: [] } } },
      { descriptors, defaultWrite: "project", recallScope: ["general", "ops-runbook"] },
    );
    expect(keepScope).toEqual({ ok: false, reason: "kb_in_use" });

    const removed = validateSettingsPatch(
      {
        expectedRevision: 3,
        patch: {
          knowledgeBases: { custom: [], defaultWrite: "general", recallScope: ["general"] },
        },
      },
      { descriptors, defaultWrite: "ops-runbook", recallScope: ["general", "ops-runbook"] },
    );
    expect(removed).toEqual({
      ok: true,
      value: {
        knowledgeBases: { custom: [], defaultWrite: "general", recallScope: ["general"] },
      },
    });

    // 新引用必须在同一次 patch 重建后的注册表内
    const unknownRef = validateSettingsPatch(
      {
        expectedRevision: 3,
        patch: { knowledgeBases: { custom: [], defaultWrite: "ops-runbook" } },
      },
      ctx,
    );
    expect(unknownRef).toEqual({ ok: false, reason: "unknown_kb" });

    for (const custom of [
      [{ id: "general", label: "占用", description: "", captureMode: "proposal" }],
      [{ id: "Team", label: "大写", description: "", captureMode: "proposal" }],
      [{ id: "team", label: "a".repeat(41), description: "", captureMode: "proposal" }],
      [{ id: "team", label: "换\n行", description: "", captureMode: "proposal" }],
      [{ id: "team", label: "名", description: "x".repeat(201), captureMode: "proposal" }],
      [{ id: "team", label: "名", description: "", captureMode: "auto" }],
      [{ id: "team", label: "名", description: "", extra: 1 }],
      [
        { id: "team", label: "一", description: "" },
        { id: "team", label: "二", description: "" },
      ],
    ]) {
      expect(
        validateSettingsPatch({ expectedRevision: 3, patch: { knowledgeBases: { custom } } }, ctx),
      ).toEqual({ ok: false, reason: "invalid_custom_kb" });
    }
  });

  it("validates model switch identifiers strictly", () => {
    expect(
      validateModelSwitchRequest({
        provider: "openai",
        model: "gpt-5.2-codex",
        reasoningEffort: "high",
      }),
    ).toEqual({
      ok: true,
      value: {
        mode: "custom",
        provider: "openai",
        model: "gpt-5.2-codex",
        reasoningEffort: "high",
      },
    });
    expect(validateModelSwitchRequest({ mode: "inherit" })).toEqual({
      ok: true,
      value: { mode: "inherit" },
    });
    expect(validateModelSwitchRequest({ mode: "custom", provider: "p", model: "m" })).toEqual({
      ok: true,
      value: { mode: "custom", provider: "p", model: "m" },
    });
    for (const raw of [
      null,
      { provider: "", model: "m" },
      { provider: "p", model: "bad model" },
      { provider: "p", model: "m", reasoningEffort: "x".repeat(129) },
      { provider: "p", model: "m", extra: 1 },
      { provider: 1, model: "m" },
      { mode: "inherit", provider: "p", model: "m" },
      { mode: "inherit", reasoningEffort: "high" },
      { mode: "bogus" },
      { mode: "custom" },
    ]) {
      expect(validateModelSwitchRequest(raw).ok).toBe(false);
    }
  });

  it("accepts allowlisted model patches and rejects invalid shapes or identifiers", () => {
    const ctx = { descriptors, defaultWrite: "project", recallScope: ["general", "project"] };
    expect(
      validateSettingsPatch(
        {
          expectedRevision: 1,
          patch: { model: { mode: "custom", provider: "p", model: "m", reasoningEffort: "low" } },
        },
        ctx,
      ),
    ).toEqual({
      ok: true,
      value: { model: { mode: "custom", provider: "p", model: "m", reasoningEffort: "low" } },
    });
    expect(
      validateSettingsPatch({ expectedRevision: 1, patch: { model: { mode: "inherit" } } }, ctx),
    ).toEqual({
      ok: true,
      value: { model: { mode: "inherit" } },
    });
    for (const model of [
      null,
      "inherit",
      { mode: "inherit", provider: "p" },
      { mode: "custom", provider: "bad provider", model: "m" },
      { mode: "custom", provider: "p", model: "" },
      { mode: "custom", provider: "p", model: "m", reasoningEffort: "bad effort" },
      { mode: "custom", provider: "p", model: "m", extra: 1 },
      { mode: "auto" },
    ]) {
      expect(validateSettingsPatch({ expectedRevision: 1, patch: { model } }, ctx).ok).toBe(false);
    }
  });
});

describe("settings client form diff", () => {
  const configDto = buildSettingsConfigDto(cfg, descriptors);

  it("returns no patch for pristine draft and minimal diff for single change", () => {
    const draft = draftFromSettingsConfig(configDto);
    expect(buildSettingsPatch(draft, configDto).ok).toBe(false);
    const single = buildSettingsPatch({ ...draft, llmEnabled: !draft.llmEnabled }, configDto);
    expect(single).toEqual({
      ok: true,
      patch: { compilation: { llm: { enabled: !draft.llmEnabled } } },
    });
    const scope = buildSettingsPatch(
      { ...draft, recallScopeAll: true, recallScope: [] },
      configDto,
    );
    expect(scope).toEqual({ ok: true, patch: { knowledgeBases: { recallScope: [] } } });
  });

  it("rejects invalid draft ranges locally with readable reason", () => {
    const draft = draftFromSettingsConfig(configDto);
    expect(buildSettingsPatch({ ...draft, topK: 0 }, configDto).ok).toBe(false);
    expect(buildSettingsPatch({ ...draft, refreshIntervalMs: 300 }, configDto).ok).toBe(false);
    expect(
      buildSettingsPatch({ ...draft, recallScopeAll: false, recallScope: [] }, configDto).ok,
    ).toBe(false);
    expect(buildSettingsPatch({ ...draft, defaultWrite: "missing" }, configDto).ok).toBe(false);
    expect(buildSettingsPatch({ ...draft, proposalMaxCount: 0 }, configDto).ok).toBe(false);
  });

  it("diffs custom knowledge bases and validates add/remove drafts locally", () => {
    const draft = draftFromSettingsConfig(configDto);
    expect(draft.custom).toEqual([
      { id: "ops-runbook", label: "运维手册", description: "值班经验", captureMode: "proposal" },
    ]);
    const nextCustom = [
      ...draft.custom,
      { id: "team-notes", label: "团队知识库", description: "", captureMode: "off" as const },
    ];
    expect(
      buildSettingsPatch({ ...draft, custom: nextCustom, defaultWrite: "team-notes" }, configDto),
    ).toEqual({
      ok: true,
      patch: { knowledgeBases: { custom: nextCustom, defaultWrite: "team-notes" } },
    });
    expect(
      buildSettingsPatch(
        { ...draft, custom: [], defaultWrite: "general", recallScope: ["general"] },
        configDto,
      ),
    ).toEqual({
      ok: true,
      patch: {
        knowledgeBases: { custom: [], defaultWrite: "general", recallScope: ["general"] },
      },
    });

    const duplicate = buildSettingsPatch(
      {
        ...draft,
        custom: [
          ...draft.custom,
          { id: "ops-runbook", label: "重复", description: "", captureMode: "proposal" },
        ],
      },
      configDto,
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.reason).toContain("不能重复");
    const builtin = buildSettingsPatch(
      {
        ...draft,
        custom: [{ id: "general", label: "坏", description: "", captureMode: "proposal" }],
      },
      configDto,
    );
    expect(builtin.ok).toBe(false);
    if (!builtin.ok) expect(builtin.reason).toContain("内置");
    const emptyLabel = buildSettingsPatch(
      { ...draft, custom: [{ id: "team", label: " ", description: "", captureMode: "proposal" }] },
      configDto,
    );
    expect(emptyLabel.ok).toBe(false);
    // 移除自定义库但默认写入仍指向它时必须本地拦截
    expect(
      buildSettingsPatch({ ...draft, custom: [], defaultWrite: "ops-runbook" }, configDto).ok,
    ).toBe(false);
  });

  it("encodes/decodes model options losslessly and resolves effort choices", () => {
    const value = encodeModelOption("provider/a:b", "model/x:y");
    expect(value).toBe('["provider/a:b","model/x:y"]');
    expect(value).not.toMatch(/\s/);
    expect(decodeModelOption(value)).toEqual({ provider: "provider/a:b", model: "model/x:y" });
    expect(decodeModelOption(encodeModelOption("p", "model with space"))).toEqual({
      provider: "p",
      model: "model with space",
    });
    expect(decodeModelOption("")).toBeNull();
    expect(decodeModelOption("no-separator")).toBeNull();
    expect(decodeModelOption('["p"]')).toBeNull();
    expect(decodeModelOption('["p",""]')).toBeNull();
    expect(decodeModelOption('{"provider":"p","model":"m"}')).toBeNull();
    const settings: SettingsDto = {
      editable: true,
      settingsReason: "ok",
      revision: 1,
      degraded: [],
      config: configDto,
      model: {
        canSwitch: true,
        reason: "ok",
        current: { provider: "p", model: "m1", reasoningEffort: "high" },
        groups: [
          {
            id: "p",
            name: "Provider",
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
            ],
          },
        ],
        failures: [],
      },
    };
    expect(currentModelOption(settings)).toBe(encodeModelOption("p", "m1"));
    expect(modelChoices(settings, encodeModelOption("p", "m1"))).toEqual({
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
      defaultEffort: "low",
    });
    expect(modelChoices(settings, encodeModelOption("p", "nope"))).toEqual({ efforts: [] });
  });
});
