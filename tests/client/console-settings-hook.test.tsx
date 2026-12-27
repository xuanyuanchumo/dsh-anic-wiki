// @vitest-environment jsdom
/**
 * 设置 Hook 生命周期回归：反馈历史等待设置快照就绪后再加载；卸载后保存成功不再触发状态刷新回调。
 */
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render, waitFor } from "@testing-library/react";
import { createUiApi } from "../../src/client/api";
import { useConsoleSettings } from "../../src/client/use-console-settings";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import type { SettingsDto } from "../../src/shared/dto";

interface PendingCall {
  url: string;
  method: string;
  resolve: (body: unknown, status?: number) => void;
}

function deferredFetcher() {
  const pending: PendingCall[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      pending.push({
        url,
        method: init?.method ?? "GET",
        resolve: (body, status = 200) =>
          resolve(
            new Response(JSON.stringify(body), {
              status,
              headers: { "content-type": "application/json" },
            }),
          ),
      });
    });
  });
  return { pending, fetcher };
}

const cfg = normalizeConfig({}).cfg;
const SETTINGS: SettingsDto = {
  editable: true,
  settingsReason: "ok",
  revision: 3,
  degraded: [],
  config: buildSettingsConfigDto(cfg, buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom)),
  model: {
    canSwitch: false,
    reason: "model_unavailable",
    current: null,
    groups: [],
    failures: [],
  },
};

describe("useConsoleSettings lifecycle", () => {
  it("loads feedback history only after settings resolves and skips onConfigSaved after unmount", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const holder: { current: ReturnType<typeof useConsoleSettings> | null } = { current: null };
    const aliveRef = { current: true };
    const onConfigSaved = vi.fn();
    function Harness() {
      const next = useConsoleSettings({ api, aliveRef, tab: "settings", onConfigSaved });
      holder.current = next;
      useEffect(
        () => () => {
          aliveRef.current = false;
        },
        [],
      );
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0]!.url).toContain("/settings");

    await act(async () => {
      pending[0]!.resolve(SETTINGS);
      await Promise.resolve();
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1]!.url).toContain("/feedback");
    await act(async () => {
      pending[1]!.resolve({ items: [] });
      await Promise.resolve();
    });
    await waitFor(() => expect(holder.current?.feedbackHistory?.items).toEqual([]));
    expect(holder.current?.settingsData?.revision).toBe(3);

    let savePromise!: Promise<unknown>;
    act(() => {
      savePromise = holder.current!.saveConfig({});
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2]!.method).toBe("POST");
    expect(pending[2]!.url).toContain("/config");
    view.unmount();
    await act(async () => {
      pending[2]!.resolve({ ...SETTINGS, revision: 4 });
      await savePromise;
    });
    expect(onConfigSaved).not.toHaveBeenCalled();
  });
});
