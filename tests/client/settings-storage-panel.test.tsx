// @vitest-environment jsdom
/**
 * 设置页存储与私有仓库分组 UI 测试：字段交互、最小 patch、非法地址拦截、待重载提示（FR-51/52）。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { normalizeConfig } from "../../src/config-normalize";
import {
  buildKnowledgeBaseDescriptors,
  defaultKnowledgeBaseSummaries,
} from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import type { SettingsConfigDto, SettingsDto, StatusDto } from "../../src/shared/dto";

const statusDto: StatusDto = {
  version: "0.8.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 12, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 0, chunks: 0 },
  compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 11, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
  storage: {
    mode: "local",
    snapshotPolicy: "portable",
    packs: [],
  },
};

const baseCfg = normalizeConfig({
  storage: {
    dataRoot: "C:/private/secret-root",
    git: {
      branch: "main",
      autoInit: true,
      commitStrategy: "onApproval",
      remote: {
        enabled: false,
        url: "https://github.com/owner/repo.git",
        syncMode: "manual",
        retry: { max: 3, backoffMs: 500 },
      },
    },
  },
}).cfg;
const baseConfigDto = buildSettingsConfigDto(
  baseCfg,
  buildKnowledgeBaseDescriptors(baseCfg.knowledgeBases.custom),
);

function makeSettings(
  config: SettingsConfigDto,
  overrides: Partial<SettingsDto> = {},
): SettingsDto {
  return {
    editable: true,
    settingsReason: "ok",
    revision: 4,
    degraded: [],
    config,
    model: {
      canSwitch: false,
      reason: "model_unavailable",
      current: null,
      groups: [],
      failures: [],
    },
    ...overrides,
  };
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("settings storage and private repository panel", () => {
  it("edits git/private remote config and submits a minimal normalized patch", async () => {
    const posts: Array<Record<string, unknown>> = [];
    let settings = makeSettings(baseConfigDto);
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url.includes("/config")) {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          expectedRevision: number;
          patch: {
            storage?: {
              mode?: string;
              snapshotPolicy?: string;
              git?: {
                branch?: string;
                commitStrategy?: string;
                remote?: {
                  enabled?: boolean;
                  url?: string;
                  syncMode?: string;
                  retry?: { max?: number; backoffMs?: number };
                };
              };
            };
          };
        };
        posts.push(body as unknown as Record<string, unknown>);
        const next = normalizeConfig({
          storage: {
            ...baseCfg.storage,
            ...(body.patch.storage?.mode ? { mode: body.patch.storage.mode } : {}),
            ...(body.patch.storage?.snapshotPolicy
              ? { snapshotPolicy: body.patch.storage.snapshotPolicy }
              : {}),
            git: {
              ...baseCfg.storage.git,
              ...(body.patch.storage?.git?.branch ? { branch: body.patch.storage.git.branch } : {}),
              ...(body.patch.storage?.git?.commitStrategy
                ? { commitStrategy: body.patch.storage.git.commitStrategy }
                : {}),
              remote: {
                ...baseCfg.storage.git.remote,
                ...body.patch.storage?.git?.remote,
                retry: {
                  ...baseCfg.storage.git.remote.retry,
                  ...body.patch.storage?.git?.remote?.retry,
                },
              },
            },
          },
        }).cfg;
        const config = buildSettingsConfigDto(
          next,
          buildKnowledgeBaseDescriptors(next.knowledgeBases.custom),
        );
        settings = makeSettings(config, {
          revision: 5,
          restartRequired: ["storage.mode", "storage.snapshotPolicy", "storage.git.branch"],
        });
        return json(settings);
      }
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) return json(settings);
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} initialTab="settings" fetcher={fetcher} />);
    expect(await screen.findByText("存储与私有仓库")).toBeTruthy();
    expect(screen.queryByText(/secret-root/)).toBeNull();
    expect(screen.getByLabelText("存储形态")).toBeTruthy();
    expect(screen.getByLabelText("证据快照策略")).toBeTruthy();
    expect(screen.getByLabelText("Git 受管分支")).toBeTruthy();
    expect(screen.getByLabelText("提交策略（Git 模式）")).toBeTruthy();
    expect(screen.getByLabelText("私有仓库地址")).toBeTruthy();
    expect(screen.getByText(/自动初始化 开启/)).toBeTruthy();

    // 启用远端但清空地址：客户端本地拦截，不发出写请求
    fireEvent.click(screen.getByLabelText("启用用户自有 GitHub 私有仓库同步（默认关闭）"));
    fireEvent.change(screen.getByLabelText("私有仓库地址"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect((await screen.findByRole("alert")).textContent).toContain("启用私有仓库同步前");
    expect(posts).toHaveLength(0);
    expect(screen.getByText(/本地目录不启用私有仓库/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("存储形态"), { target: { value: "git" } });
    expect(screen.getByText(/保存并重载为 Git 模式后私有仓库才生效/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("证据快照策略"), { target: { value: "pages_only" } });
    fireEvent.change(screen.getByLabelText("Git 受管分支"), { target: { value: "feature/kb" } });
    fireEvent.change(screen.getByLabelText("提交策略（Git 模式）"), {
      target: { value: "manual" },
    });
    fireEvent.change(screen.getByLabelText("私有仓库地址"), {
      target: { value: "git@github.com:owner/repo" },
    });
    fireEvent.change(screen.getByLabelText("远端同步时机"), {
      target: { value: "afterCommit" },
    });
    fireEvent.change(screen.getByLabelText("网络重试次数（0–10）"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("重试退避（毫秒）"), { target: { value: "1200" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    expect(await screen.findByRole("status")).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEqual({
      expectedRevision: 4,
      patch: {
        storage: {
          mode: "git",
          snapshotPolicy: "pages_only",
          git: {
            branch: "feature/kb",
            commitStrategy: "manual",
            remote: {
              enabled: true,
              url: "git@github.com:owner/repo.git",
              syncMode: "afterCommit",
              retry: { max: 5, backoffMs: 1200 },
            },
          },
        },
      },
    });
    expect(
      await screen.findByText(/需重载插件后生效：存储形态、证据快照策略、Git 受管分支/),
    ).toBeTruthy();
    expect(screen.getAllByText("需重载")).toHaveLength(3);
  });

  it("hides storage group for old host DTOs and disables controls when read-only", async () => {
    const oldCfg = { ...baseConfigDto };
    delete oldCfg.storage;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) return json(makeSettings(oldCfg));
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { unmount } = render(
      <Workbench refreshIntervalMs={0} initialTab="settings" fetcher={fetcher} />,
    );
    expect(await screen.findByText("相关配置")).toBeTruthy();
    expect(screen.queryByText("存储与私有仓库")).toBeNull();
    unmount();

    const readOnlyFetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) {
        return json(
          makeSettings(baseConfigDto, { editable: false, settingsReason: "settings_readonly" }),
        );
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} initialTab="settings" fetcher={readOnlyFetcher} />);
    expect(await screen.findByText("存储与私有仓库")).toBeTruthy();
    expect((screen.getByLabelText("存储形态") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("私有仓库地址") as HTMLInputElement).disabled).toBe(true);
  });
});
