// @vitest-environment jsdom
/**
 * 本项目模型卡片回归：跨模型不携带不支持的推理强度；未声明默认档位时支持提供方默认；
 * 同模型档位比较正确；保存只提交插件自有配置（inherit/custom），绝不触碰宿主默认模型。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ModelSwitchCard } from "../../src/client/views/ModelSwitchCard";
import { encodeModelOption } from "../../src/client/settings-form";
import type { ModelSwitchRequestDto, SettingsDto } from "../../src/shared/dto";
import type { MutationOutcome } from "../../src/client/workbench-utils";

function makeModelSettings(overrides: Partial<SettingsDto["model"]> = {}): SettingsDto["model"] {
  const hostCurrent = { provider: "p", model: "m-current", reasoningEffort: "max" };
  return {
    canSwitch: true,
    reason: "ok",
    current: hostCurrent,
    source: "host",
    hostCurrent,
    config: { mode: "inherit" },
    groups: [
      {
        id: "p",
        name: "Provider",
        models: [
          {
            id: "m-current",
            name: "Current",
            reasoningEfforts: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
              { id: "max", name: "Max" },
            ],
            defaultReasoningEffort: "high",
          },
          {
            id: "m-next",
            name: "Next",
            reasoningEfforts: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
            ],
            defaultReasoningEffort: "high",
          },
          {
            id: "m-defaultless",
            name: "Defaultless",
            reasoningEfforts: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
            ],
          },
          { id: "m-plain", name: "Plain", reasoningEfforts: [] },
        ],
      },
    ],
    failures: [],
    ...overrides,
  };
}

function makeSettings(model: SettingsDto["model"]): SettingsDto {
  return {
    editable: true,
    settingsReason: "ok",
    revision: 1,
    degraded: [],
    config: {} as SettingsDto["config"],
    model,
  };
}

function renderCard(settings: SettingsDto) {
  const calls: ModelSwitchRequestDto[] = [];
  const onSwitchModel = vi.fn(async (input: ModelSwitchRequestDto): Promise<MutationOutcome> => {
    calls.push(input);
    return { ok: true, value: undefined };
  });
  render(<ModelSwitchCard settings={settings} onSwitchModel={onSwitchModel} />);
  return { calls, onSwitchModel };
}

function pluginSettings(
  selection: { provider: string; model: string; reasoningEffort?: string },
  overrides: Partial<SettingsDto["model"]> = {},
): SettingsDto {
  const model = makeModelSettings({
    current: selection,
    source: "plugin",
    hostCurrent: { provider: "p", model: "m-current", reasoningEffort: "max" },
    config: { mode: "custom", ...selection },
    ...overrides,
  });
  return makeSettings(model);
}

describe("ModelSwitchCard effort handling", () => {
  it("uses the target model's default effort instead of the current model's unsupported effort", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-next") },
    });
    const effort = screen.getByLabelText("推理强度") as HTMLSelectElement;
    expect(effort.value).toBe("high");
    fireEvent.click(screen.getByRole("button", { name: "保存本项目模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      mode: "custom",
      provider: "p",
      model: "m-next",
      reasoningEffort: "high",
    });
    expect(await screen.findByText(/已保存本项目独立模型 p \/ m-next/)).toBeTruthy();
  });

  it("offers provider-default (no reasoningEffort) when the target model declares no default", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-defaultless") },
    });
    const effort = screen.getByLabelText("推理强度") as HTMLSelectElement;
    expect(effort.value).toBe("");
    expect(screen.getByRole("option", { name: "提供方默认" })).toBeTruthy();
    expect(screen.getByText(/由提供方按模型默认策略处理/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存本项目模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ mode: "custom", provider: "p", model: "m-defaultless" });
  });

  it("submits an explicit effort chosen under a provider-default model", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-defaultless") },
    });
    fireEvent.change(screen.getByLabelText("推理强度"), { target: { value: "low" } });
    fireEvent.click(screen.getByRole("button", { name: "保存本项目模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      mode: "custom",
      provider: "p",
      model: "m-defaultless",
      reasoningEffort: "low",
    });
  });

  it("compares the current model's effort with the selected effort and allows changing it", async () => {
    const { calls } = renderCard(
      pluginSettings({ provider: "p", model: "m-current", reasoningEffort: "max" }),
    );
    const submit = screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("推理强度"), { target: { value: "low" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      mode: "custom",
      provider: "p",
      model: "m-current",
      reasoningEffort: "low",
    });
  });

  it("omits reasoningEffort for models without declared efforts", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-plain") },
    });
    expect(screen.queryByLabelText("推理强度")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存本项目模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ mode: "custom", provider: "p", model: "m-plain" });
  });

  it("follows the host default read-only by default and can pin the same model as plugin-owned", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    expect(screen.getByText("当前生效模型")).toBeTruthy();
    expect(screen.getByText("继承宿主默认（只读）")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "恢复跟随宿主默认模型" })).toBeNull();
    const submit = screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      mode: "custom",
      provider: "p",
      model: "m-current",
      reasoningEffort: "max",
    });
    expect(screen.getByText(/不会改变宿主默认模型或新会话/)).toBeTruthy();
  });

  it("shows the host default only as a reference and restores inherit without touching host settings", async () => {
    const { calls } = renderCard(
      pluginSettings({ provider: "p", model: "m-next", reasoningEffort: "low" }),
    );
    expect(screen.getByText("本项目独立配置")).toBeTruthy();
    expect(screen.getByText("宿主默认模型（仅参考）")).toBeTruthy();
    expect(screen.getByText("本项目使用独立配置，不受宿主默认模型影响。")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "恢复跟随宿主默认模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ mode: "inherit" });
    expect(await screen.findByText(/已恢复跟随宿主默认模型/)).toBeTruthy();
  });

  it("degrades honestly when the plugin config namespace is read-only", () => {
    const settings = makeSettings(
      makeModelSettings({ canSwitch: false, reason: "settings_readonly" }),
    );
    render(<ModelSwitchCard settings={settings} onSwitchModel={vi.fn()} />);
    expect(screen.getByText(/插件配置当前不可写/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("keeps restore-inherit available when the host returns no model catalog", async () => {
    const settings = pluginSettings(
      { provider: "p", model: "m-next", reasoningEffort: "low" },
      { groups: [] },
    );
    const { calls } = renderCard(settings);
    expect(screen.getByText(/宿主未返回可用模型目录/)).toBeTruthy();
    expect(screen.getByText(/可恢复为跟随宿主默认模型/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存本项目模型" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "恢复跟随宿主默认模型" }));
    await waitFor(() => expect(calls).toEqual([{ mode: "inherit" }]));
    expect(await screen.findByText(/已恢复跟随宿主默认模型/)).toBeTruthy();
  });

  it("disables saving when the current host selection is not in the catalog", () => {
    const settings = makeSettings(
      makeModelSettings({ current: { provider: "p", model: "m-legacy" }, hostCurrent: null }),
    );
    render(<ModelSwitchCard settings={settings} onSwitchModel={vi.fn()} />);
    expect(screen.getByText(/当前：p \/ m-legacy（不在目录中）/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "恢复跟随宿主默认模型" })).toBeNull();
  });

  it("treats a legacy Host without source/config as read-only inherit and blocks saving", () => {
    const model = makeModelSettings();
    delete (model as Partial<SettingsDto["model"]>).source;
    delete (model as Partial<SettingsDto["model"]>).hostCurrent;
    delete (model as Partial<SettingsDto["model"]>).config;
    render(<ModelSwitchCard settings={makeSettings(model)} onSwitchModel={vi.fn()} />);
    expect(screen.getByText("继承宿主默认（只读）")).toBeTruthy();
    expect(screen.getByText(/当前宿主模型设置接口为旧版，仅只读跟随宿主默认模型/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "恢复跟随宿主默认模型" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: "保存本项目模型" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
