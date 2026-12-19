/**
 * 会话治理记录写入与宿主能力探测测试（对齐 DSH 0.3 外部插件边界）。
 */
import { describe, expect, it } from "vite-plus/test";
import { defaultSaveSessionRecord, hostVersion } from "../../src/host/session-records";
import { probeHost } from "../../src/host/host-probe";

describe("session records and host probe", () => {
  it("treats seq=0 as success and only uses explicit session writer methods", async () => {
    let seenType = "";
    let seenPayload: Record<string, unknown> | undefined;
    const session = {
      appendPluginRecord: async (type: string, data: Record<string, unknown>) => {
        seenType = type;
        seenPayload = data;
        return 0;
      },
    };
    await expect(
      defaultSaveSessionRecord(session, "plugin:anic-wiki/approval", { proposalId: "p-1" }),
    ).resolves.toBe(true);
    expect(seenType).toBe("plugin:anic-wiki/approval");
    expect(seenPayload?.proposalId).toBe("p-1");
    expect(typeof seenPayload?.v).toBe("string");

    await expect(defaultSaveSessionRecord({}, "plugin:anic-wiki/approval", {})).resolves.toBe(
      false,
    );
    await expect(defaultSaveSessionRecord(null, "plugin:anic-wiki/approval", {})).resolves.toBe(
      false,
    );
    await expect(
      defaultSaveSessionRecord(
        {
          appendPluginRecord: async () => {
            throw new Error("denied");
          },
        },
        "plugin:anic-wiki/approval",
        {},
      ),
    ).resolves.toBe(false);
    await expect(
      defaultSaveSessionRecord(
        { recordPluginEvent: async () => 3 },
        "plugin:anic-wiki/approval",
        {},
      ),
    ).resolves.toBe(true);
    await expect(
      defaultSaveSessionRecord(
        { appendPluginRecord: async () => false },
        "plugin:anic-wiki/approval",
        {},
      ),
    ).resolves.toBe(false);
  });

  it("probes sessionRecords only when an explicit writer seam exists", () => {
    const base = { on: () => () => undefined };
    expect(probeHost({ ...base, get: () => undefined }).present.sessionRecords).toBe(false);
    expect(
      probeHost({
        ...base,
        get: (name: string) =>
          name === "sessionRecords" ? { append: () => undefined } : undefined,
      }).present.sessionRecords,
    ).toBe(true);
    expect(
      probeHost({
        ...base,
        get: (name: string) => (name === "sessions" ? { appendPluginRecord: () => 0 } : undefined),
      }).present.sessionRecords,
    ).toBe(true);
    const realish = probeHost({
      ...base,
      get: (name: string) => (name === "sessions" ? { get: () => undefined } : undefined),
    });
    expect(realish.present.sessionRecords).toBe(false);
    expect(realish.missing).toContain("sessionRecords");
  });

  it("reads host version from public services or the read-only pluginPackages table", () => {
    const makeCtx = (services: Record<string, unknown>, baseUrl?: string) => ({
      baseUrl,
      get: (name: string) => services[name],
    });
    expect(hostVersion(makeCtx({ app: { version: "0.3.0-rc.4" } }))).toBe("0.3.0-rc.4");
    expect(
      hostVersion(
        makeCtx({
          hostInfo: { version: "not-semver" },
          pluginPackages: {
            resolution: {
              entries: [
                { name: "@deepseek-ai/dsh-other", version: "1.0.0" },
                { name: "@deepseek-ai/dsh-app-boot", version: "0.3.0-rc.5" },
              ],
            },
          },
        }),
      ),
    ).toBe("0.3.0-rc.5");
    expect(
      hostVersion(
        makeCtx(
          {
            pluginPackages: {
              packageOf: (name: string) =>
                name === "@deepseek-ai/dsh-desktop-host" ? { version: "0.4.0" } : undefined,
            },
          },
          "file:///plugin/entry.js",
        ),
      ),
    ).toBe("0.4.0");
    expect(
      hostVersion(
        makeCtx({
          pluginPackages: {
            get resolution(): never {
              throw new Error("revoked");
            },
          },
        }),
      ),
    ).toBe("unknown");
    expect(hostVersion({ get: () => undefined })).toBe("unknown");
  });
});
