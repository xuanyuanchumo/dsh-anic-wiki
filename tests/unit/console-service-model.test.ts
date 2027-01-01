/**
 * ConsoleService 模型切换单测：插件自有模型写入、继承回退、只读/冲突与错误状态映射。
 */
import { describe, expect, it } from "vite-plus/test";
import { expectConsoleError, makeHarness } from "./console-service-harness";

describe("ConsoleService model switch", () => {
  it("saves validated selection into the plugin namespace only and applies model default reasoning effort", async () => {
    const { service, agentDefaultModel, update, liveCfg, revision } = makeHarness();
    const res = await service.switchModel({ provider: "openai", model: "gpt-b" });
    expect(agentDefaultModel.saveSelection).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      "dsh-anic-wiki",
      {
        model: { mode: "custom", provider: "openai", model: "gpt-b", reasoningEffort: "" },
      },
      3,
    );
    expect(res).toEqual({
      current: { provider: "openai", model: "gpt-b" },
      source: "plugin",
      hostCurrent: { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
      config: { mode: "custom", provider: "openai", model: "gpt-b" },
      revision: 4,
    });
    expect(liveCfg().model).toEqual({
      mode: "custom",
      provider: "openai",
      model: "gpt-b",
      reasoningEffort: "",
    });
    expect(revision()).toBe(4);
    // 宿主默认模型保持原值，不受插件模型选择影响
    expect(agentDefaultModel.currentSelection()).toEqual({
      provider: "openai",
      model: "gpt-a",
      reasoningEffort: "low",
    });

    const res2 = await service.switchModel({
      provider: "openai",
      model: "gpt-a",
      reasoningEffort: "high",
    });
    expect(agentDefaultModel.saveSelection).not.toHaveBeenCalled();
    expect(res2).toEqual({
      current: { provider: "openai", model: "gpt-a", reasoningEffort: "high" },
      source: "plugin",
      hostCurrent: { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
      config: { mode: "custom", provider: "openai", model: "gpt-a", reasoningEffort: "high" },
      revision: 5,
    });
    const snapshot = await service.readSettingsSnapshot();
    expect(snapshot.revision).toBe(5);
    expect(snapshot.model).toMatchObject({
      source: "plugin",
      current: { provider: "openai", model: "gpt-a", reasoningEffort: "high" },
      hostCurrent: { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
    });
  });

  it("restores read-only inherit without writing host defaults and tolerates a missing host default", async () => {
    const { service, agentDefaultModel, update, liveCfg, modelController } = makeHarness();
    await service.switchModel({ provider: "openai", model: "gpt-b" });
    modelController.catalog.mockClear();
    const back = await service.switchModel({ mode: "inherit" });
    expect(modelController.catalog).not.toHaveBeenCalled();
    expect(back).toEqual({
      current: { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
      source: "host",
      hostCurrent: { provider: "openai", model: "gpt-a", reasoningEffort: "low" },
      config: { mode: "inherit" },
      revision: 5,
    });
    expect(liveCfg().model).toEqual({
      mode: "inherit",
      provider: "",
      model: "",
      reasoningEffort: "",
    });
    expect(agentDefaultModel.saveSelection).not.toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith(
      "dsh-anic-wiki",
      { model: { mode: "inherit", provider: "", model: "", reasoningEffort: "" } },
      4,
    );

    const bare = makeHarness();
    bare.agentDefaultModel.currentSelection.mockReturnValue(null as never);
    const res = await bare.service.switchModel({ mode: "inherit" });
    expect(res).toEqual({
      current: null,
      source: "host",
      hostCurrent: null,
      config: { mode: "inherit" },
      revision: 4,
    });
  });

  it("rejects unknown provider/model/effort and empty catalog", async () => {
    const { service, saveSelection, update } = makeHarness();
    await expectConsoleError(
      () => service.switchModel({ provider: "nope", model: "gpt-a" }),
      "model_unknown",
    );
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-a", reasoningEffort: "ultra" }),
      "model_unknown",
    );
    await expectConsoleError(
      () => service.switchModel({ mode: "inherit", provider: "openai", model: "gpt-a" }),
      "invalid_body",
    );
    await expectConsoleError(() => service.switchModel({ mode: "bogus" }), "invalid_body");
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "bad model" }),
      "model_unknown",
    );
    const empty = makeHarness({ catalogEmpty: true });
    const emptyErr = await expectConsoleError(
      () => empty.service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_unavailable",
    );
    expect(emptyErr.status).toBe(503);
    expect(saveSelection).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("maps readonly and missing settings namespace write failures to stable 403/503 errors", async () => {
    const readOnly = makeHarness({ readOnly: true });
    const denied = await expectConsoleError(
      () =>
        readOnly.service.updateConfig({
          expectedRevision: 3,
          patch: { recall: { enabled: false } },
        }),
      "settings_readonly",
    );
    expect(denied.status).toBe(403);
    expect(readOnly.update).not.toHaveBeenCalled();

    const missing = makeHarness();
    missing.settings.describe.mockReturnValue([]);
    const unavailable = await expectConsoleError(
      () =>
        missing.service.updateConfig({
          expectedRevision: 3,
          patch: { recall: { enabled: false } },
        }),
      "settings_unavailable",
    );
    expect(unavailable.status).toBe(503);
    expect(missing.update).not.toHaveBeenCalled();
  });

  it("fails with model_switch_unavailable when plugin config is not writable and settings_conflict on revision races", async () => {
    const { service, agentDefaultModel, update } = makeHarness();
    update.mockRejectedValueOnce(Object.assign(new Error("nope"), { code: "settings_readonly" }));
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_switch_unavailable",
    );
    update.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), { code: "SETTINGS_CONFLICT" }),
    );
    await expectConsoleError(
      () => service.switchModel({ provider: "openai", model: "gpt-b" }),
      "settings_conflict",
    );
    expect(agentDefaultModel.saveSelection).not.toHaveBeenCalled();

    const readOnly = makeHarness({ readOnly: true });
    const snapshot = await readOnly.service.readSettingsSnapshot();
    expect(snapshot.editable).toBe(false);
    expect(snapshot.model.canSwitch).toBe(false);
    expect(snapshot.model.reason).toBe("settings_readonly");
    await expectConsoleError(
      () => readOnly.service.switchModel({ provider: "openai", model: "gpt-b" }),
      "model_switch_unavailable",
    );
    expect(readOnly.agentDefaultModel.saveSelection).not.toHaveBeenCalled();
  });
});
