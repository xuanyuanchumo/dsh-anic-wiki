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
      descriptors.map((kb) => kb.id),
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
        validateSettingsPatch(
          raw,
          descriptors.map((kb) => kb.id),
        ).ok,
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

  it("validates model switch identifiers strictly", () => {
    expect(
      validateModelSwitchRequest({
        provider: "openai",
        model: "gpt-5.2-codex",
        reasoningEffort: "high",
      }),
    ).toEqual({
      ok: true,
      value: { provider: "openai", model: "gpt-5.2-codex", reasoningEffort: "high" },
    });
    for (const raw of [
      null,
      { provider: "", model: "m" },
      { provider: "p", model: "bad model" },
      { provider: "p", model: "m", reasoningEffort: "x".repeat(129) },
      { provider: "p", model: "m", extra: 1 },
      { provider: 1, model: "m" },
    ]) {
      expect(validateModelSwitchRequest(raw).ok).toBe(false);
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

  it("encodes/decodes model options losslessly and resolves effort choices", () => {
    const value = encodeModelOption("provider/a:b", "model/x:y");
    expect(decodeModelOption(value)).toEqual({ provider: "provider/a:b", model: "model/x:y" });
    expect(decodeModelOption("")).toBeNull();
    expect(decodeModelOption("no-separator")).toBeNull();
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
