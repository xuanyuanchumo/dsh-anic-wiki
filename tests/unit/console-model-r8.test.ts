/**
 * 第八轮宿主模型目录回归：截断按 Unicode 码点安全边界，不拆代理对；
 * 宿主 currentSelection 抛错时诚实降级为空当前模型而不影响设置快照。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { readModelSettings, sanitizeSelection } from "../../src/host/console-model";

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function ctxWith(services: Record<string, unknown>) {
  return { get: (name: string) => services[name] };
}

describe("console-model Unicode-safe truncation (round 8)", () => {
  it("never splits surrogate pairs at model/name/description/effort boundaries", () => {
    const selection = sanitizeSelection({
      provider: `${"p".repeat(127)}😀tail`,
      model: `${"m".repeat(127)}😀tail`,
      reasoningEffort: `${"e".repeat(127)}😀tail`,
    });
    expect(selection).not.toBeNull();
    for (const value of Object.values(selection!)) {
      expect(hasLoneSurrogate(value)).toBe(false);
      expect(Array.from(value).length).toBeLessThanOrEqual(128);
    }
    expect(sanitizeSelection({ provider: "p", model: "m" })).toEqual({ provider: "p", model: "m" });
  });

  it("reads catalog fields with code-point limits and degrades on throwing currentSelection", async () => {
    const longName = `${"a".repeat(199)}😀tail`;
    const longDesc = `${"d".repeat(499)}🚀tail`;
    const controller = {
      catalog: async () => ({
        groups: [
          {
            id: "p",
            name: "Provider",
            models: [
              {
                id: "m",
                name: longName,
                description: longDesc,
                reasoning: {
                  efforts: [{ id: "low", name: `${"l".repeat(119)}😀tail` }],
                  defaultEffort: "low",
                },
              },
            ],
          },
        ],
        failures: [],
      }),
    };
    const result = await readModelSettings(
      ctxWith({ modelController: controller, agentDefaultModel: { currentSelection: () => null } }),
    );
    const model = result.groups[0]!.models[0]!;
    expect(hasLoneSurrogate(model.name)).toBe(false);
    expect(Array.from(model.name).length).toBeLessThanOrEqual(200);
    expect(model.name.startsWith("a".repeat(199))).toBe(true);
    expect(hasLoneSurrogate(model.description ?? "")).toBe(false);
    expect(Array.from(model.description ?? "").length).toBeLessThanOrEqual(500);
    expect(hasLoneSurrogate(model.reasoningEfforts[0]!.name)).toBe(false);

    const throwing = await readModelSettings(
      ctxWith({
        agentDefaultModel: {
          currentSelection: vi.fn(() => {
            throw new Error("host offline");
          }),
        },
      }),
    );
    expect(throwing.current).toBeNull();
    expect(throwing.hostCurrent).toBeNull();
    expect(throwing.source).toBe("host");
    expect(throwing.canSwitch).toBe(true);
    expect(throwing.reason).toBe("ok");

    // 插件配置命名空间不可写时如实降级为只读，与宿主默认模型服务是否存在无关
    const readOnly = await readModelSettings(
      ctxWith({ agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "m" }) } }),
      { pluginWritable: false, writableReason: "settings_readonly" },
    );
    expect(readOnly.canSwitch).toBe(false);
    expect(readOnly.reason).toBe("settings_readonly");
    expect(readOnly.current).toEqual({ provider: "p", model: "m" });

    // 插件独立配置优先于宿主默认模型，宿主 currentSelection 抛错也不影响生效模型
    const independent = await readModelSettings(
      ctxWith({
        agentDefaultModel: {
          currentSelection: () => {
            throw new Error("host offline");
          },
        },
      }),
      {
        pluginConfig: {
          mode: "custom",
          provider: "openai",
          model: "gpt-b",
          reasoningEffort: "high",
        },
      },
    );
    expect(independent.source).toBe("plugin");
    expect(independent.current).toEqual({
      provider: "openai",
      model: "gpt-b",
      reasoningEffort: "high",
    });
    expect(independent.hostCurrent).toBeNull();
    expect(independent.config).toEqual({
      mode: "custom",
      provider: "openai",
      model: "gpt-b",
      reasoningEffort: "high",
    });
  });
});
