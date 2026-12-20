// @vitest-environment jsdom
/**
 * 模型切换卡片回归：跨模型不携带不支持的推理强度；未声明默认档位时支持提供方默认；同模型档位比较正确。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ModelSwitchCard } from "../../src/client/views/ModelSwitchCard";
import { encodeModelOption } from "../../src/client/settings-form";
import type { ModelSwitchRequestDto, SettingsDto } from "../../src/shared/dto";
import type { MutationOutcome } from "../../src/client/workbench-utils";

function makeModelSettings(overrides: Partial<SettingsDto["model"]> = {}): SettingsDto["model"] {
  return {
    canSwitch: true,
    reason: "ok",
    current: { provider: "p", model: "m-current", reasoningEffort: "max" },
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

describe("ModelSwitchCard effort handling", () => {
  it("uses the target model's default effort instead of the current model's unsupported effort", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-next") },
    });
    const effort = screen.getByLabelText("推理强度") as HTMLSelectElement;
    expect(effort.value).toBe("high");
    fireEvent.click(screen.getByRole("button", { name: "切换默认模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ provider: "p", model: "m-next", reasoningEffort: "high" });
    expect(await screen.findByText(/已切换宿主默认模型为 p \/ m-next/)).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: "切换默认模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ provider: "p", model: "m-defaultless" });
  });

  it("submits an explicit effort chosen under a provider-default model", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-defaultless") },
    });
    fireEvent.change(screen.getByLabelText("推理强度"), { target: { value: "low" } });
    fireEvent.click(screen.getByRole("button", { name: "切换默认模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      provider: "p",
      model: "m-defaultless",
      reasoningEffort: "low",
    });
  });

  it("compares the current model's effort with the selected effort and allows changing it", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    const submit = screen.getByRole("button", { name: "切换默认模型" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("推理强度"), { target: { value: "low" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ provider: "p", model: "m-current", reasoningEffort: "low" });
  });

  it("omits reasoningEffort for models without declared efforts", async () => {
    const { calls } = renderCard(makeSettings(makeModelSettings()));
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m-plain") },
    });
    expect(screen.queryByLabelText("推理强度")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "切换默认模型" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ provider: "p", model: "m-plain" });
  });
});
