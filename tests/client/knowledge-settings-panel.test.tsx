// @vitest-environment jsdom
/**
 * 知识库页 / 设置页 / 宿主设置分区前端测试：懒加载、配置受控保存与冲突、模型切换、反馈提交、只读降级。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { encodeModelOption } from "../../src/client/settings-form";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import type { KnowledgeBaseDetailDto, SettingsDto, StatusDto } from "../../src/shared/dto";

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 12, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 2, chunks: 6 },
  compilation: { vault: "fs", pages: 3, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

const cfg = normalizeConfig({
  knowledgeBases: { defaultWrite: "general", recallScope: ["general", "project"] },
  compilation: { llm: { enabled: true } },
}).cfg;
const configDto = buildSettingsConfigDto(
  cfg,
  buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom),
);

function makeSettings(overrides: Partial<SettingsDto> = {}): SettingsDto {
  return {
    editable: true,
    settingsReason: "ok",
    revision: 7,
    degraded: [],
    config: configDto,
    model: {
      canSwitch: true,
      reason: "ok",
      current: { provider: "p", model: "m1", reasoningEffort: "low" },
      groups: [
        {
          id: "p",
          name: "Provider P",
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
            { id: "m2", name: "Model 2", reasoningEfforts: [] },
          ],
        },
      ],
      failures: [],
    },
    ...overrides,
  };
}

function kbDetail(kbId: string): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === kbId)!;
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: kbId === "general",
    inRecallScope: true,
    recallScopeAll: false,
    pages:
      kbId === "general"
        ? [
            {
              pageId: "general/concept/budget",
              title: "召回预算",
              type: "concept",
              summary: "预算说明",
              updated: "2026-12-19T10:00:00Z",
              sources: 2,
            },
          ]
        : [
            {
              pageId: `${kbId}/entity/alpha`,
              title: `${summary.label}条目`,
              type: "entity",
              summary: "条目摘要",
              updated: "2026-12-20T10:00:00Z",
              sources: 1,
            },
          ],
    documents: [
      {
        docId: `doc-${kbId}`,
        sourceName: `${summary.label}手册.md`,
        chunkCount: 3,
        importedAt: "2026-12-19T08:00:00Z",
      },
    ],
    truncated: false,
    degraded: [],
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("knowledge base page", () => {
  it("lazy-loads KB detail, switches KB, handles truncation and jumps to filtered search", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb?kb=")) {
        const u = new URL(url, "http://localhost");
        const kb = u.searchParams.get("kb")!;
        return json({ ...kbDetail(kb), truncated: u.searchParams.get("limit") === "50" });
      }
      if (url.includes("/search"))
        return json({ items: [], truncated: false, degradedReasons: [] });
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 6 片段");
    expect(urls.some((u) => u.includes("/kb?"))).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    expect(await screen.findByText("召回预算")).toBeTruthy();
    expect(screen.getByText("通用知识库手册.md")).toBeTruthy();
    expect(screen.getAllByText("默认写入").length).toBeGreaterThan(0);
    expect(screen.getByText("召回范围 · 已收窄")).toBeTruthy();
    const repoLink = screen.getByRole("link", { name: "GitHub 仓库" });
    expect(repoLink.getAttribute("href")).toBe("https://github.com/xuanyuanchumo/dsh-anic-wiki");
    expect(repoLink.getAttribute("target")).toBe("_blank");
    expect(repoLink.getAttribute("rel")).toContain("noopener");
    expect(screen.getByRole("link", { name: "问题反馈" }).getAttribute("href")).toBe(
      "https://github.com/xuanyuanchumo/dsh-anic-wiki/issues",
    );
    expect(screen.getByText("版本 0.1.0")).toBeTruthy();
    expect(screen.getByRole("region", { name: "知识库顶部卡片" })).toBeTruthy();
    expect(urls.some((u) => u.includes("/kb?kb=general&limit=20"))).toBe(true);

    fireEvent.change(screen.getByLabelText("每类显示条数"), { target: { value: "50" } });
    expect(await screen.findByText(/仅显示前 50 条/)).toBeTruthy();
    expect(urls.some((u) => u.includes("/kb?kb=general&limit=50"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /项目知识库/ }));
    expect(await screen.findByText("项目知识库手册.md")).toBeTruthy();
    expect(screen.getByText("项目知识库条目")).toBeTruthy();
    expect(urls.some((u) => u.includes("/kb?kb=project&limit=50"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "在检索中筛选" }));
    expect(screen.getByRole("tab", { name: "检索" }).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByLabelText("知识库范围") as HTMLSelectElement).value).toBe("project");
  });

  it("opens KB detail from status card and shows stale-safe error with retry", async () => {
    let failKb = true;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb?kb=")) {
        if (failKb) return json({ error: "unavailable" }, 503);
        return json(kbDetail("project"));
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 6 片段");
    const detailButtons = screen.getAllByRole("button", { name: /查看.*知识库详情/ });
    fireEvent.click(detailButtons[2]!); // 项目知识库
    expect(screen.getByRole("tab", { name: "知识库" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    failKb = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("项目知识库手册.md")).toBeTruthy();
  });
});

describe("settings page", () => {
  it("saves allowlisted config diff, handles conflict, switches default model and submits hashed feedback", async () => {
    const posts: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
    let settings = makeSettings();
    let conflictNext = false;
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const rawBody = init.body;
        const body = JSON.parse(typeof rawBody === "string" ? rawBody : "{}") as Record<
          string,
          unknown
        >;
        posts.push({ url, body, headers: (init.headers ?? {}) as Record<string, string> });
        if (url.includes("/config")) {
          if (conflictNext) {
            conflictNext = false;
            return json({ error: "settings_conflict" }, 409);
          }
          const patch = body.patch as { compilation?: { llm?: { enabled: boolean } } };
          settings = makeSettings({
            revision: 8,
            config: {
              ...settings.config,
              compilation: {
                ...settings.config.compilation,
                llmEnabled: patch.compilation!.llm!.enabled,
              },
            },
          });
          return json(settings);
        }
        if (url.includes("/model")) {
          return json({ current: { provider: "p", model: "m2" } });
        }
        if (url.includes("/feedback")) {
          return json({
            recorded: true,
            kind: "stale",
            targetId: "trace-9",
            noteHash: "a".repeat(64),
            createdAt: "2026-12-20T12:00:00.000Z",
          });
        }
      }
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) return json(settings);
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 6 片段");
    fireEvent.click(screen.getByRole("tab", { name: "设置" }));
    expect(await screen.findByText("相关配置")).toBeTruthy();
    expect(screen.getByText("当前默认模型")).toBeTruthy();
    expect(screen.getByText("m1")).toBeTruthy();

    // 本地非法值不触发请求
    fireEvent.change(screen.getByLabelText("证据候选 topK"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(screen.getByText(/证据候选条数需为 1–10 的整数/)).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "还原修改" }));

    // 合法最小差异保存
    fireEvent.click(screen.getByLabelText("启用宿主 LLM 增强编译（失败自动回退确定性编译）"));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(
      await screen.findByText("配置已保存；带“需重载生效”提示的项目在重载插件后生效。"),
    ).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toContain("/api/anic-wiki/config");
    expect(posts[0]!.body).toEqual({
      expectedRevision: 7,
      patch: { compilation: { llm: { enabled: false } } },
    });
    expect(posts[0]!.headers["x-anic-wiki-request"]).toBe("1");
    expect(posts[0]!.headers["Content-Type"]).toBe("application/json");
    expect(screen.getByText("revision 8")).toBeTruthy();

    // 冲突提示
    conflictNext = true;
    fireEvent.click(screen.getByLabelText("启用本地观测事件与统计"));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText(/配置已被其他窗口修改/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "还原修改" }));

    // 模型切换：m2 无推理强度
    fireEvent.change(screen.getByLabelText("模型"), {
      target: { value: encodeModelOption("p", "m2") },
    });
    fireEvent.click(screen.getByRole("button", { name: "切换默认模型" }));
    expect(await screen.findByText(/已切换宿主默认模型为 p \/ m2/)).toBeTruthy();
    const modelPost = posts.find((p) => p.url.includes("/model"))!;
    expect(modelPost.body).toEqual({ provider: "p", model: "m2" });
    expect(screen.getByText("m2")).toBeTruthy();

    // 反馈：仅保存哈希，提交后清空说明
    fireEvent.change(screen.getByLabelText("反馈类型"), { target: { value: "stale" } });
    fireEvent.change(screen.getByLabelText(/目标 ID/), { target: { value: " trace-9 " } });
    fireEvent.change(screen.getByLabelText(/补充说明/), {
      target: { value: "说明原文不应出现在结果" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交反馈" }));
    expect(await screen.findByText("反馈已记录到本地观测账本（仅保存说明哈希）。")).toBeTruthy();
    const fbPost = posts.find((p) => p.url.includes("/feedback"))!;
    expect(fbPost.body).toEqual({
      kind: "stale",
      targetId: "trace-9",
      note: "说明原文不应出现在结果",
    });
    expect(screen.getByText(/noteHash aaaaaaaaaaaaaaaa/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("说明原文不应出现在结果");
    expect((screen.getByLabelText(/补充说明/) as HTMLTextAreaElement).value).toBe("");
    const link = screen.getByRole("link", { name: "在 GitHub 提交问题" });
    expect(link.getAttribute("href")).toBe("https://github.com/xuanyuanchumo/dsh-anic-wiki/issues");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("renders settings surface with initial settings tab, readonly notice and close action", async () => {
    const settings = makeSettings({ editable: false, settingsReason: "namespace_missing" });
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) return json(settings);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const close = vi.fn();
    const { container } = render(
      <Workbench
        refreshIntervalMs={0}
        surface="settings"
        initialTab="settings"
        onBack={close}
        fetcher={fetcher}
      />,
    );
    expect(await screen.findByText("相关配置")).toBeTruthy();
    expect(screen.getByText("宿主设置")).toBeTruthy();
    expect(screen.getByText(/配置当前只读/)).toBeTruthy();
    expect(screen.getByText(/未在宿主设置中找到 Anic Wiki 的配置命名空间/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(container.querySelector('[data-anic-wiki-surface="settings"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("shows structured settings load error and retries successfully", async () => {
    let fail = true;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) {
        return fail ? json({ error: "unavailable" }, 503) : json(makeSettings());
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} initialTab="settings" fetcher={fetcher} />);
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("相关配置")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("revision 7")).toBeTruthy());
  });

  it("manages custom knowledge bases from settings and submits an atomic config patch", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    let revision = 7;
    let custom: Array<{
      id: string;
      label: string;
      description: string;
      captureMode: "proposal" | "off";
    }> = [];
    let defaultWrite = "general";
    let recallScope = ["general", "project"];
    let settings = makeSettings();
    const rebuild = (): void => {
      const nextCfg = normalizeConfig({
        knowledgeBases: { defaultWrite, recallScope, custom },
      }).cfg;
      const config = buildSettingsConfigDto(
        nextCfg,
        buildKnowledgeBaseDescriptors(nextCfg.knowledgeBases.custom),
      );
      settings = makeSettings({ revision, config });
    };
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url.includes("/config")) {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
          expectedRevision: number;
          patch: {
            knowledgeBases?: {
              custom?: typeof custom;
              defaultWrite?: string;
              recallScope?: string[];
            };
          };
        };
        posts.push({ url, body: body as unknown as Record<string, unknown> });
        const kb = body.patch.knowledgeBases ?? {};
        if (kb.custom !== undefined) custom = kb.custom;
        if (kb.defaultWrite !== undefined) defaultWrite = kb.defaultWrite;
        if (kb.recallScope !== undefined) recallScope = kb.recallScope;
        revision += 1;
        rebuild();
        return json(settings);
      }
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) return json(settings);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} initialTab="settings" fetcher={fetcher} />);
    expect(await screen.findByText("知识库路由与扩展")).toBeTruthy();
    expect(
      screen.getByText("尚未配置自定义知识库；可在下方填写 ID、名称与用途后添加。"),
    ).toBeTruthy();

    // 本地非法 ID 被拦截并显示可读错误，不产生写入请求
    fireEvent.change(screen.getByLabelText("新知识库 ID"), { target: { value: "Bad_ID" } });
    fireEvent.change(screen.getByLabelText("新知识库名称"), { target: { value: "坏 ID" } });
    fireEvent.click(screen.getByRole("button", { name: "添加自定义知识库" }));
    expect(screen.getByRole("alert").textContent).toContain("小写 kebab-case");
    expect(posts).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("新知识库 ID"), { target: { value: "team-notes" } });
    fireEvent.change(screen.getByLabelText("新知识库名称"), { target: { value: "团队知识库" } });
    fireEvent.change(screen.getByLabelText("新知识库用途说明"), {
      target: { value: "团队协作约定" },
    });
    fireEvent.change(screen.getByLabelText("新知识库捕获模式"), { target: { value: "off" } });
    fireEvent.click(screen.getByRole("button", { name: "添加自定义知识库" }));
    expect((screen.getByLabelText("新知识库 ID") as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText("自定义知识库 team-notes 名称")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("默认写入知识库"), { target: { value: "team-notes" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(
      await screen.findByText("配置已保存；带“需重载生效”提示的项目在重载插件后生效。"),
    ).toBeTruthy();
    expect(posts.at(-1)?.body).toEqual({
      expectedRevision: 7,
      patch: {
        knowledgeBases: {
          custom: [
            {
              id: "team-notes",
              label: "团队知识库",
              description: "团队协作约定",
              captureMode: "off",
            },
          ],
          defaultWrite: "team-notes",
        },
      },
    });

    // 编辑名称后保存只发送 custom 整表
    fireEvent.change(screen.getByLabelText("自定义知识库 team-notes 名称"), {
      target: { value: "团队手册" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.at(-1)?.body).toEqual({
      expectedRevision: 8,
      patch: {
        knowledgeBases: {
          custom: [
            {
              id: "team-notes",
              label: "团队手册",
              description: "团队协作约定",
              captureMode: "off",
            },
          ],
        },
      },
    });

    // 移除被默认写入引用的库时自动回退到 general，并随保存原子提交
    fireEvent.click(screen.getByRole("button", { name: "移除自定义知识库 team-notes" }));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts.at(-1)?.body).toEqual({
      expectedRevision: 9,
      patch: { knowledgeBases: { custom: [], defaultWrite: "general" } },
    });
    expect(
      await screen.findByText("尚未配置自定义知识库；可在下方填写 ID、名称与用途后添加。"),
    ).toBeTruthy();
  });

  it("shows feedback history, refreshes the model catalog and degrades history errors inline", async () => {
    let settingsGets = 0;
    let feedbackGets = 0;
    let feedbackFail = false;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/settings")) {
        settingsGets += 1;
        return json(makeSettings());
      }
      if (url.includes("/feedback")) {
        feedbackGets += 1;
        if (feedbackFail) return json({ error: "feedback_unavailable" }, 503);
        return json({
          items: [
            {
              kind: "wrong",
              targetId: "trace-old",
              noteHash: "b".repeat(64),
              createdAt: "2026-12-20T11:00:00.000Z",
            },
          ],
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} initialTab="settings" fetcher={fetcher} />);
    expect(await screen.findByText("trace-old")).toBeTruthy();
    expect(screen.getByText(/noteHash bbbbbbbbbbbbbbbb/)).toBeTruthy();
    expect(feedbackGets).toBe(1);
    const settingsBefore = settingsGets;
    fireEvent.click(screen.getByRole("button", { name: "刷新模型目录" }));
    await waitFor(() => expect(settingsGets).toBeGreaterThan(settingsBefore));

    feedbackFail = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新记录" }));
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    await waitFor(() => expect(feedbackGets).toBeGreaterThanOrEqual(2));
  });
});
