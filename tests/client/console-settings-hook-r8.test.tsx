// @vitest-environment jsdom
/**
 * 第八轮设置 Hook 竞态回归：保存配置/切换模型后忽略在途旧读取；
 * 提交反馈后忽略在途旧历史读取，确保写后状态不回退。
 */
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render, waitFor } from "@testing-library/react";
import { createUiApi } from "../../src/client/api";
import { useConsoleSettings } from "../../src/client/use-console-settings";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import type { FeedbackListDto, FeedbackResultDto, SettingsDto } from "../../src/shared/dto";

interface PendingCall {
  url: string;
  method: string;
  body?: string;
  resolve: (body: unknown, status?: number) => void;
}

function deferredFetcher() {
  const pending: PendingCall[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      pending.push({
        url,
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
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
const baseSettings: SettingsDto = {
  editable: true,
  settingsReason: "ok",
  revision: 3,
  degraded: [],
  config: buildSettingsConfigDto(cfg, buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom)),
  model: {
    canSwitch: true,
    reason: "ok",
    current: { provider: "p", model: "m1" },
    groups: [
      {
        id: "p",
        name: "Provider",
        models: [
          { id: "m1", name: "M1", reasoningEfforts: [] },
          { id: "m2", name: "M2", reasoningEfforts: [] },
        ],
      },
    ],
    failures: [],
  },
};

function mountHook() {
  const { pending, fetcher } = deferredFetcher();
  const api = createUiApi("", fetcher);
  const aliveRef = { current: true };
  const onConfigSaved = vi.fn();
  const holder: { current: ReturnType<typeof useConsoleSettings> | null } = { current: null };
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
  return { pending, holder, view, onConfigSaved };
}

async function resolveCall(call: PendingCall, body: unknown, status = 200) {
  await act(async () => {
    call.resolve(body, status);
    await Promise.resolve();
  });
}

describe("useConsoleSettings write/read races (round 8)", () => {
  it("keeps saved revision when an older settings read resolves late", async () => {
    const { pending, holder, view, onConfigSaved } = mountHook();
    await waitFor(() => expect(pending).toHaveLength(1));
    await resolveCall(pending[0]!, baseSettings);
    await waitFor(() => expect(holder.current?.settingsData?.revision).toBe(3));
    await waitFor(() => expect(pending).toHaveLength(2)); // initial feedback history GET

    // 重新加载设置（在途 GET），随后保存配置成功（POST rev4）。
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = holder.current!.loadSettings();
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    const staleGet = pending[2]!;
    expect(staleGet.method).toBe("GET");

    let savePromise!: Promise<unknown>;
    act(() => {
      savePromise = holder.current!.saveConfig({ recall: { enabled: false } });
    });
    await waitFor(() => expect(pending).toHaveLength(4));
    const post = pending[3]!;
    expect(post.method).toBe("POST");
    expect(post.url).toContain("/config");
    const saved: SettingsDto = { ...baseSettings, revision: 4 };
    await act(async () => {
      post.resolve(saved);
      await savePromise;
    });
    expect(holder.current?.settingsData?.revision).toBe(4);
    expect(onConfigSaved).toHaveBeenCalledTimes(1);
    expect(holder.current?.settingsLoading).toBe(false);

    // 旧读取晚到（仍携带旧 revision/旧配置）：不得覆盖保存结果。
    await resolveCall(staleGet, baseSettings);
    await act(async () => {
      await reloadPromise;
    });
    expect(holder.current?.settingsData?.revision).toBe(4);
    expect(holder.current?.settingsLoading).toBe(false);
    view.unmount();
  });

  it("keeps switched model when an older settings read resolves late", async () => {
    const { pending, holder, view } = mountHook();
    await waitFor(() => expect(pending).toHaveLength(1));
    await resolveCall(pending[0]!, baseSettings);
    await waitFor(() => expect(pending).toHaveLength(2));
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = holder.current!.loadSettings();
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    const staleGet = pending[2]!;

    let switchPromise!: Promise<unknown>;
    act(() => {
      switchPromise = holder.current!.switchModel({ provider: "p", model: "m2" });
    });
    await waitFor(() => expect(pending).toHaveLength(4));
    const post = pending[3]!;
    expect(post.method).toBe("POST");
    expect(post.url).toContain("/model");
    await act(async () => {
      post.resolve({
        current: { provider: "p", model: "m2" },
        source: "plugin",
        config: { mode: "custom", provider: "p", model: "m2" },
        revision: 4,
      });
      await switchPromise;
    });
    expect(holder.current?.settingsData?.model.current?.model).toBe("m2");
    expect(holder.current?.settingsData?.revision).toBe(4);
    expect(holder.current?.settingsData?.config.model).toEqual({
      mode: "custom",
      provider: "p",
      model: "m2",
    });
    await resolveCall(staleGet, baseSettings);
    await act(async () => {
      await reloadPromise;
    });
    expect(holder.current?.settingsData?.model.current?.model).toBe("m2");
    expect(holder.current?.settingsData?.revision).toBe(4);
    expect(holder.current?.settingsLoading).toBe(false);
    view.unmount();
  });

  it("uses the revision returned by model switch for the following config save", async () => {
    const { pending, holder, view, onConfigSaved } = mountHook();
    await waitFor(() => expect(pending).toHaveLength(1));
    await resolveCall(pending[0]!, baseSettings);
    await waitFor(() => expect(pending).toHaveLength(2));

    let switchPromise!: Promise<unknown>;
    act(() => {
      switchPromise = holder.current!.switchModel({ provider: "p", model: "m2" });
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    const switchPost = pending[2]!;
    expect(switchPost.url).toContain("/model");
    await act(async () => {
      switchPost.resolve({
        current: { provider: "p", model: "m2" },
        source: "plugin",
        config: { mode: "custom", provider: "p", model: "m2" },
        revision: 4,
      });
      await switchPromise;
    });
    expect(holder.current?.settingsData?.revision).toBe(4);

    let savePromise!: Promise<unknown>;
    act(() => {
      savePromise = holder.current!.saveConfig({ recall: { enabled: false } });
    });
    await waitFor(() => expect(pending).toHaveLength(4));
    const configPost = pending[3]!;
    expect(configPost.url).toContain("/config");
    expect(configPost.method).toBe("POST");
    expect(JSON.parse(configPost.body ?? "{}")).toMatchObject({ expectedRevision: 4 });
    await act(async () => {
      configPost.resolve({ ...baseSettings, revision: 5 });
      await savePromise;
    });
    expect(holder.current?.settingsData?.revision).toBe(5);
    expect(onConfigSaved).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("keeps a newly submitted feedback record when an older history read resolves late", async () => {
    const { pending, holder, view } = mountHook();
    await waitFor(() => expect(pending).toHaveLength(1));
    await resolveCall(pending[0]!, baseSettings);
    await waitFor(() => expect(pending).toHaveLength(2));
    const staleHistory = pending[1]!;
    expect(staleHistory.url).toContain("/feedback");

    const submitted: FeedbackResultDto = {
      recorded: true,
      kind: "wrong",
      targetId: "trace-r8",
      noteHash: "a".repeat(16),
      createdAt: "2026-12-26T08:00:00.000Z",
    };
    let submitPromise!: Promise<unknown>;
    act(() => {
      submitPromise = holder.current!.submitFeedback({ kind: "wrong", targetId: "trace-r8" });
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    const post = pending[2]!;
    expect(post.method).toBe("POST");
    expect(post.url).toContain("/feedback");
    await act(async () => {
      post.resolve(submitted);
      await submitPromise;
    });
    expect(holder.current?.feedbackHistory?.items).toHaveLength(1);

    // 服务端在该 GET 时还没看到新反馈；迟到的旧列表不得覆盖刚提交的记录。
    const oldList: FeedbackListDto = { items: [] };
    await resolveCall(staleHistory, oldList);
    expect(holder.current?.feedbackHistory?.items).toEqual([submitted]);
    expect(holder.current?.feedbackHistoryLoading).toBe(false);
    view.unmount();
  });
});
