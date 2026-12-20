/**
 * 引擎层单测（一）：捕获队列/截断/跳过策略、导入格式与幂等。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeConfig } from "../../src/config";
import type { PageRecord, ProposalRecord, QueueItem, WikiStore } from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { FileGuard } from "../../src/stores/file-guard";
import { QueueStore } from "../../src/stores/queue-store";
import type { ProposalStore } from "../../src/stores/proposal-store";
import {
  CaptureQueue,
  buildDailyProposal,
  originRefOf,
  skipReason,
  truncateCapture,
} from "../../src/engines/capture-queue";
import { ImportService, extractText } from "../../src/engines/import-service";

const NOW = new Date("2026-12-17T08:00:00.000Z");
const now = () => NOW;
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-eng-"));
  tmpDirs.push(dir);
  return dir;
}

function makePage(pageId: string, overrides: Partial<PageRecord> = {}): PageRecord {
  const body = overrides.body ?? "## Key Facts\n\n- 事实\n";
  return {
    pageId,
    ...(overrides.kbId !== undefined ? { kbId: overrides.kbId } : {}),
    title: overrides.title ?? pageId,
    type: overrides.type ?? "concept",
    aliases: overrides.aliases ?? [],
    tags: overrides.tags ?? [],
    summary: overrides.summary ?? "",
    body,
    sources: overrides.sources ?? [],
    updated: overrides.updated ?? NOW.toISOString(),
    contentHash: overrides.contentHash ?? sha256Hex(body),
    sha256: overrides.sha256 ?? sha256Hex(pageId),
  };
}

function makeProposal(overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return {
    proposalId: "p-test",
    kind: "page",
    targetPageId: "daily-2026-12-17",
    baseSha256: null,
    patch: {
      operation: "create",
      title: "T",
      type: "concept",
      aliases: [],
      tags: [],
      summary: "S",
      body: "## Key Facts\n- x",
      sources: [],
    },
    sources: [],
    summary: "S",
    origin: "capture",
    originRef: "ref",
    status: "pending",
    createdAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
    ...overrides,
  };
}

describe("capture queue", () => {
  it("truncates oversized captures safely by code points and UTF-8 bytes", () => {
    const longUser = "😀".repeat(900);
    const longAssistant = "a".repeat(2500);
    const res = truncateCapture(`  ${longUser}  `, ` ${longAssistant} `);
    expect(res.truncated).toBe(true);
    expect(Array.from(res.userText).length).toBeLessThanOrEqual(800);
    expect(res.assistantText.length).toBeLessThanOrEqual(2400);
    expect(res.userText).toContain("…");
    expect(
      Buffer.byteLength(res.userText) + Buffer.byteLength(res.assistantText),
    ).toBeLessThanOrEqual(4100);

    const chinese = truncateCapture("短".repeat(1200), "助".repeat(100));
    expect(chinese.truncated).toBe(true);
    expect(
      Buffer.byteLength(chinese.userText) + Buffer.byteLength(chinese.assistantText),
    ).toBeLessThanOrEqual(4096);

    const small = truncateCapture("  hello  ", "  world  ");
    expect(small).toEqual({ userText: "hello", assistantText: "world", truncated: false });
  });

  it("evaluates skip policies and daily proposals", () => {
    expect(skipReason({ mode: "off", userText: "决定方案" })).toBe("skipped:disabled");
    expect(skipReason({ mode: "proposal", kbCaptureMode: "off", userText: "决定方案" })).toBe(
      "skipped:kb_capture_off",
    );
    expect(skipReason({ mode: "off", kbCaptureMode: "off", userText: "决定方案" })).toBe(
      "skipped:disabled",
    );
    expect(skipReason({ mode: "proposal", memorySaveCalled: true, userText: "x" })).toBe(
      "skipped:memory_save_called",
    );
    expect(skipReason({ mode: "proposal", userText: "ok" })).toBe("skipped:meta_instruction");
    expect(skipReason({ mode: "proposal", userText: "我们决定了架构方案，记录在案" })).toBeNull();
    expect(skipReason({ mode: "proposal", userText: "x".repeat(50), vaultAvailable: false })).toBe(
      "skipped:no_vault",
    );
    expect(originRefOf("s", 1, 2)).toHaveLength(16);

    const item: QueueItem = {
      key: "k1",
      sessionHash: "h",
      turn: 2,
      seq: 2,
      state: "pending",
      attempts: 0,
      reason: "eligible",
      enqueuedAt: NOW.toISOString(),
      userText: "u",
      assistantText: "a",
    };
    const create = buildDailyProposal(item, NOW, null);
    expect(create.patch.operation).toBe("create");
    expect(create.targetPageId).toBe("daily-2026-12-17");
    expect(create.patch.body).toContain("## Turn 2");
    expect(create.kbId).toBe("general");
    expect(create.patch.kbId).toBe("general");
    const scoped = buildDailyProposal({ ...item, kbId: "ops" }, NOW, null);
    expect(scoped.kbId).toBe("ops");
    expect(scoped.patch.kbId).toBe("ops");
    expect(scoped.targetPageId).toBe("daily-ops-2026-12-17");
    const append = buildDailyProposal(item, NOW, "sha-old");
    expect(append.patch.operation).toBe("append");
    expect(append.baseSha256).toBe("sha-old");
  });

  it("enqueues idempotently, skips, and drains proposals", async () => {
    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const queue = new QueueStore(path.join(dir, "queue.json"), guard);
    await queue.load(NOW.toISOString());
    const saved: ProposalRecord[] = [];
    const proposals = {
      findByOriginRef: async () => undefined,
      save: async (p: ProposalRecord) => {
        saved.push(p);
      },
    } as unknown as ProposalStore;
    const events: Array<Record<string, unknown>> = [];
    let page: PageRecord | undefined;
    const wiki = {
      kind: "memory",
      getPage: async () => page,
    } as unknown as WikiStore;
    const cq = new CaptureQueue({
      queue,
      proposals,
      wiki,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
      onProposal: async () => undefined,
    });
    const base = {
      sessionId: "sess",
      sessionHash: "hash",
      turn: 1,
      seq: 1,
      userText: "我们决定采用双平面架构方案并记录关键结论",
      assistantText: "好的",
      kbId: "ops",
    };
    expect((await cq.enqueueTurn({ ...base, mode: "off" })).outcome).toBe("skipped");
    expect((await cq.enqueueTurn({ ...base, kbCaptureMode: "off" })).reason).toBe(
      "skipped:kb_capture_off",
    );
    expect((await cq.enqueueTurn({ ...base, memorySaveCalled: true })).reason).toBe(
      "skipped:memory_save_called",
    );
    const first = await cq.enqueueTurn(base);
    expect(first.outcome).toBe("queued");
    expect(queue.list().find((it) => it.key === first.key)?.kbId).toBe("ops");
    const dup = await cq.enqueueTurn(base);
    expect(dup.outcome).toBe("duplicate");
    page = makePage("daily-2026-12-17");
    expect(await cq.drain(5)).toBe(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.patch.operation).toBe("append");
    expect(saved[0]?.kbId).toBe("ops");
    expect(saved[0]?.patch.kbId).toBe("ops");
    expect(await cq.processNext()).toBe(false);
    expect(events.some((e) => e.outcome === "proposal_created" && e.kbId === "ops")).toBe(true);
    const reloaded = new QueueStore(path.join(dir, "queue.json"), guard);
    await reloaded.load(NOW.toISOString());
    expect(reloaded.list().find((it) => it.key === first.key)?.kbId).toBe("ops");

    // 已存在同 originRef 提案：直接 complete 并记录 duplicate
    const secondKey = originRefOf("sess", 2, 2);
    await queue.add({ ...itemFor(secondKey, 2), userText: base.userText });
    const republished: ProposalRecord[] = [];
    const retryQueue = new CaptureQueue({
      queue,
      proposals: {
        findByOriginRef: async () => ({ ...makeProposal(), status: "pending" }),
      } as unknown as ProposalStore,
      wiki,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
      onProposal: async (p) => {
        republished.push(p);
      },
    });
    expect(await retryQueue.processNext()).toBe(true);
    expect(republished).toHaveLength(1);
    expect(republished[0]?.status).toBe("pending");

    // 已提交提案不重复发布，直接 complete 并记录 duplicate
    const thirdKey = originRefOf("sess", 3, 3);
    await queue.add({ ...itemFor(thirdKey, 3), userText: base.userText });
    let committedRetried = 0;
    const dupQueue = new CaptureQueue({
      queue,
      proposals: {
        findByOriginRef: async () => ({ ...makeProposal(), status: "committed" }),
      } as unknown as ProposalStore,
      wiki,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
      onProposal: async () => {
        committedRetried += 1;
      },
    });
    expect(await dupQueue.processNext()).toBe(true);
    expect(committedRetried).toBe(0);
    expect(events.some((e) => e.reason === "proposal_exists")).toBe(true);
  });

  it("isolates daily capture targets across knowledge bases sharing a date", async () => {
    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const queue = new QueueStore(path.join(dir, "queue.json"), guard);
    await queue.load(NOW.toISOString());
    const saved: ProposalRecord[] = [];
    const pages = new Map<string, PageRecord>([
      [
        "daily-2026-12-17",
        makePage("daily-2026-12-17", {
          type: "daily",
          kbId: "general",
          sha256: "legacy-sha",
        }),
      ],
    ]);
    const cq = new CaptureQueue({
      queue,
      proposals: {
        findByOriginRef: async () => undefined,
        save: async (p: ProposalRecord) => {
          saved.push(p);
        },
      } as unknown as ProposalStore,
      wiki: {
        kind: "memory",
        getPage: async (id: string) => pages.get(id),
      } as unknown as WikiStore,
      now,
    });
    const enqueue = (sessionId: string, kbId: string) =>
      cq.enqueueTurn({
        sessionId,
        sessionHash: "hash",
        turn: 1,
        seq: 1,
        userText: "我们决定记住这个跨知识库编年史隔离方案并长期保留",
        assistantText: "好的",
        kbId,
      });
    await enqueue("sess-ops-1", "ops");
    expect(await cq.drain(5)).toBe(1);
    expect(saved[0]?.targetPageId).toBe("daily-ops-2026-12-17");
    expect(saved[0]?.baseSha256).toBeNull();
    expect(saved[0]?.patch.operation).toBe("create");
    expect(saved[0]?.kbId).toBe("ops");

    pages.set(
      "daily-ops-2026-12-17",
      makePage("daily-ops-2026-12-17", {
        type: "daily",
        kbId: "ops",
        sha256: "ops-sha",
      }),
    );
    await enqueue("sess-ops-2", "ops");
    await cq.drain(5);
    expect(saved[1]?.targetPageId).toBe("daily-ops-2026-12-17");
    expect(saved[1]?.baseSha256).toBe("ops-sha");
    expect(saved[1]?.patch.operation).toBe("append");

    await enqueue("sess-general-1", "general");
    await cq.drain(5);
    expect(saved[2]?.targetPageId).toBe("daily-2026-12-17");
    expect(saved[2]?.baseSha256).toBe("legacy-sha");
    expect(saved[2]?.patch.operation).toBe("append");
    expect(saved[2]?.kbId).toBe("general");
  });

  it("handles queue full and worker retry/dead states", async () => {
    const events: Array<Record<string, unknown>> = [];
    const fullQueue = {
      add: async () => ({ ok: false }),
      claim: async () => null,
    } as unknown as QueueStore;
    const cqFull = new CaptureQueue({
      queue: fullQueue,
      proposals: {} as ProposalStore,
      wiki: {} as WikiStore,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
    });
    const out = await cqFull.enqueueTurn({
      sessionId: "s",
      sessionHash: "h",
      turn: 1,
      seq: 1,
      userText: "决定方案：这是一个足够长的用户消息，用于绕过元指令过滤并测试队列满的情况",
      assistantText: "a",
    });
    expect(out.outcome).toBe("skipped");
    expect(out.reason).toBe("skipped:queue_full");

    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const queue = new QueueStore(path.join(dir, "q.json"), guard);
    await queue.load(NOW.toISOString());
    await queue.add({
      ...itemFor("fail-key", 1),
      key: "fail-key",
      userText: "决定方案：足够长的用户消息，用于触发 worker 失败重试与死信状态",
    });
    const cqFail = new CaptureQueue({
      queue,
      proposals: {
        findByOriginRef: async () => undefined,
        save: async () => {
          throw new Error("disk full");
        },
      } as unknown as ProposalStore,
      wiki: { getPage: async () => undefined } as unknown as WikiStore,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
    });
    expect(await cqFail.processNext()).toBe(true);
    expect(await cqFail.processNext()).toBe(true);
    expect(await cqFail.processNext()).toBe(true);
    expect(queue.list()[0]?.state).toBe("dead");
    expect(events.some((e) => e.outcome === "dead")).toBe(true);
  });
});

function itemFor(key: string, turn: number): QueueItem {
  return {
    key,
    sessionHash: "h",
    turn,
    seq: turn,
    state: "pending",
    attempts: 0,
    reason: "eligible",
    enqueuedAt: NOW.toISOString(),
    userText: "u",
    assistantText: "a",
  };
}

describe("import service", () => {
  it("extracts JSON/YAML/TXT and reports malformed JSON", () => {
    const json = JSON.stringify({ a: 1, b: [true, null, { c: "x" }], d: { e: 2 } });
    expect(extractText(json, "json", "a.json")).toContain("a: 1");
    expect(extractText(json, "json", "a.json")).toContain("b[0]: true");
    expect(extractText(json, "json", "a.json")).toContain("d.e: 2");
    expect(extractText("plain", "txt", "a.txt")).toBe("plain");
    expect(extractText("k: v", "yaml", "a.yaml")).toBe("k: v");
    expect(extractText("# t", "md", "a.md")).toBe("# t");
    expect(() => extractText("{bad", "json", "bad.json")).toThrow(/不是合法 JSON/);
  });

  it("imports, skips unchanged, replaces changed and rejects bad formats", async () => {
    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const index = new MemoryLexicalIndex();
    await index.open();
    const events: Array<Record<string, unknown>> = [];
    const imported: string[] = [];
    const svc = new ImportService({
      index,
      guard,
      config: normalizeConfig({}).cfg,
      now,
      emit: (e) => events.push(e as unknown as Record<string, unknown>),
      onImported: async (info) => {
        imported.push(info.outcome);
      },
    });
    const md = path.join(dir, "doc.md");
    await fs.writeFile(md, "# A\n\n## B\n\n内容。\n", "utf8");
    const first = await svc.importDocument({ path: md });
    expect(first.outcome).toBe("imported");
    expect(first.chunks).toBeGreaterThan(0);
    expect(svc.indexVersion).toBe(1);
    const again = await svc.importDocument({ path: md });
    expect(again.outcome).toBe("unchanged");
    expect(events.some((e) => e.reason === "same_sha")).toBe(true);

    await fs.writeFile(md, "# A\n\n## B\n\n更新后的内容。\n", "utf8");
    await expect(svc.importDocument({ path: md, replace: false })).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
    });
    const replaced = await svc.importDocument({ path: md, replace: true });
    expect(replaced.outcome).toBe("replaced");
    expect(svc.indexVersion).toBe(2);
    expect(imported).toEqual(["imported", "replaced"]);

    const weird = path.join(dir, "notes.docx");
    await fs.writeFile(weird, "x", "utf8");
    await expect(svc.importDocument({ path: weird })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
    const pdf = path.join(dir, "x.pdf");
    await fs.writeFile(pdf, "x", "utf8");
    await expect(svc.importDocument({ path: pdf })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
    const jsonFile = path.join(dir, "bad.json");
    await fs.writeFile(jsonFile, "{oops", "utf8");
    await expect(svc.importDocument({ path: jsonFile })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
    const unknown = path.join(dir, "plain.xyz");
    await fs.writeFile(unknown, "纯文本", "utf8");
    expect((await svc.importDocument({ path: unknown })).outcome).toBe("imported");
    const yml = path.join(dir, "a.yml");
    await fs.writeFile(yml, "k: v\n", "utf8");
    expect((await svc.importDocument({ path: yml })).outcome).toBe("imported");
    const expFile = path.join(dir, "exp.md");
    await fs.writeFile(expFile, "# 经验\n\n## 结论\n\n经验文档内容。\n", "utf8");
    const expImported = await svc.importDocument({ path: expFile, kbId: "experience" });
    expect(expImported.kbId).toBe("experience");
    expect((await index.getDocument(expImported.docId))?.kbId).toBe("experience");
    await expect(svc.importDocument({ path: expFile, kbId: "ghost" })).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
    });
    index.close();

    const tinyDir = await tempDir();
    const tinySvc = new ImportService({
      index: new MemoryLexicalIndex(),
      guard: new FileGuard([tinyDir]),
      config: normalizeConfig({ evidence: { maxSourceBytes: 1024 } }).cfg,
      now,
    });
    const big = path.join(tinyDir, "big.txt");
    await fs.writeFile(big, "x".repeat(2048), "utf8");
    await expect(tinySvc.importDocument({ path: big })).rejects.toMatchObject({
      code: "AW_IMPORT_TOO_LARGE",
    });
  });
});
