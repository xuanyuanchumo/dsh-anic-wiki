/**
 * 宿主设置适配、审批配置安全与召回解释 droppedPlanes 单测（FR-20/22、SEC-04）。
 */
import { describe, expect, it } from "vite-plus/test";
import { Config, createLiveConfig, normalizeConfig } from "../../src/config";
import { configureSettings } from "../../src/host/settings-adapter";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { RecallEngine } from "../../src/engines/recall";
import { explainRecall } from "../../src/engines/explain";
import { sha256Hex } from "../../src/core/hash";

describe("host settings adapter", () => {
  it("registers the automatic settings page with DSH presentation policy", () => {
    let seen: unknown[] | undefined;
    let calls = 0;
    const dispose = () => undefined;
    const ctx = {
      get: (name: string) =>
        name === "settings"
          ? {
              configure: (...args: unknown[]) => {
                calls += 1;
                seen = args;
                return dispose;
              },
            }
          : undefined,
    };
    const res = configureSettings(ctx);
    expect(res.configured).toBe(true);
    // dispose 被包装以跟踪 disposed 状态（重载时可重新 configure），故断言行为而非同一性。
    expect(typeof res.dispose).toBe("function");
    expect(seen).toEqual([{ auto: true }]);
    expect(calls).toBe(1);
    // 同一 ctx 存活注册期间复用，不重复调用宿主（宿主对重复 configure 是 fail-loud）。
    const again = configureSettings(ctx);
    expect(again.configured).toBe(true);
    expect(again.reused).toBe(true);
    expect(calls).toBe(1);
    // dispose 后允许重新 configure（模拟真实卸载再加载）。
    res.dispose();
    const third = configureSettings(ctx);
    expect(third.configured).toBe(true);
    expect(third.reused).toBeUndefined();
    expect(calls).toBe(2);
    expect(configureSettings({ get: () => undefined }).configured).toBe(false);
    const failing = configureSettings({
      get: () => ({
        configure: () => {
          throw new Error("boom");
        },
      }),
    });
    expect(failing.configured).toBe(false);
    expect(failing.error).toContain("boom");
  });

  it("reads DSH Schemastery volatile refs and reflects live updates", () => {
    const raw = (Config as (input?: unknown) => Record<string, any>)(undefined);
    const live = createLiveConfig(raw);
    expect(live.degraded()).toEqual([]);
    expect(live.config.recall.enabled).toBe(true);
    expect(live.config.recall.deadlineMs).toBeGreaterThan(0);
    expect(live.config.evidence.maxSourceBytes).toBeGreaterThan(1000);
    type Box<T> = { get(): T } & Record<symbol, ((value: T) => void) | undefined>;
    const writeBox = <T>(box: Box<T>, value: T): void => {
      const sym = Object.getOwnPropertySymbols(box).find((s) =>
        String(s).includes("volatile.write"),
      );
      const fn = sym ? box[sym] : undefined;
      if (!fn) throw new Error("missing volatile writer");
      fn(value);
    };
    const box = raw.recall.enabled as Box<boolean>;
    writeBox(box, false);
    expect(live.config.recall.enabled).toBe(false);
    writeBox(box, true);
    expect(live.config.recall.enabled).toBe(true);
    const bad = raw.observability.retentionDays as Box<number>;
    writeBox(bad, 0);
    expect(live.degraded()).toContain("config:observability.retentionDays");
    expect(live.config.observability.retentionDays).toBeGreaterThanOrEqual(1);
    // 顶层 ui 必须是 volatile 对象：DSH 只把顶层 volatile 字段投影到浏览器同步配置。
    const uiBox = raw.ui as Box<Record<string, any>>;
    expect(typeof uiBox.get).toBe("function");
    expect(uiBox.get().routePrefix).toBe("/api/anic-wiki");
    writeBox(uiBox, { ...uiBox.get(), maxSearchResults: 3, refreshIntervalMs: 2500 });
    expect(live.config.ui.maxSearchResults).toBe(3);
    expect(live.config.ui.refreshIntervalMs).toBe(2500);
  });

  it("refuses to disable approval and records a config degradation", () => {
    const { cfg, degraded } = normalizeConfig({ governance: { approvalRequired: false } });
    expect(cfg.governance.approvalRequired).toBe(true);
    expect(degraded).toContain("config:governance.approvalRequired");
  });
});

describe("recall explain droppedPlanes", () => {
  it("exposes droppedPlanes from the budget plan in trace and explain view", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    const chunks = Array.from({ length: 5 }, (_, i) => {
      const content = `知识库预算说明 ${i} ${"证据预算召回说明 ".repeat(30)}`;
      return {
        ordinal: i,
        headingPath: "# 知识库预算",
        content,
        contentHash: sha256Hex(content),
        start: i * 100,
        end: i * 100 + content.length,
      };
    });
    await index.replaceDocument(
      {
        docId: "doc-1",
        sourcePath: "doc-1.md",
        sourceName: "doc-1.md",
        sha256: sha256Hex("doc-1"),
        byteSize: 1024,
        chunks,
      },
      "2026-12-18T00:00:00.000Z",
    );
    const body = `## Key Facts\n\n- 知识库预算 ${"页面摘要内容 ".repeat(80)}`;
    const wiki = new MemoryWikiStore([
      {
        pageId: "kb-budget",
        title: "知识库预算",
        type: "concept",
        aliases: [],
        tags: ["预算"],
        summary: "知识库预算摘要 ".repeat(60),
        body,
        sources: [],
        updated: "2026-12-18T00:00:00.000Z",
        contentHash: sha256Hex(body),
        sha256: sha256Hex(body),
      },
    ]);
    const cfg = normalizeConfig({
      recall: {
        route: "both",
        maxTokens: 64,
        evidenceMaxTokens: 32,
        wikiMaxTokens: 32,
        topK: 5,
        wikiTopK: 3,
      },
    }).cfg;
    const recall = new RecallEngine({
      index,
      wiki,
      config: cfg,
      now: () => new Date("2026-12-18T00:00:00.000Z"),
    });
    const res = await recall.recall({ query: "知识库 预算", turn: 1 });
    expect(res.plan.droppedPlanes).not.toBeNull();
    expect(res.trace.droppedPlanes).toBe(res.plan.droppedPlanes);
    expect(explainRecall(recall)?.droppedPlanes).toBe(res.plan.droppedPlanes);
    expect(recall.listTraces(1)[0]?.droppedPlanes).toBe(res.plan.droppedPlanes);
    index.close();
  });
});
