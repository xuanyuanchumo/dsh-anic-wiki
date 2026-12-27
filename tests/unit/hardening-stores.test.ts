/**
 * 审计加固单测（存储层）：FileGuard 逐段守卫、Vault 四层布局/受管索引/并发、提案维护配额、队列终态裁剪、观测竞态与统计规范化。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { VaultFsStore } from "../../src/adapters/vault-fs-store";
import { ProposalStore } from "../../src/stores/proposal-store";
import { QueueStore } from "../../src/stores/queue-store";
import { StatsStore } from "../../src/stores/stats-store";
import { createObservabilityRuntime } from "../../src/host/observability-runtime";
import { localDateKey } from "../../src/core/temporal";
import type { ProposalRecord, QueueItem } from "../../src/contracts/ports";

const tempDirs: string[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-hardening-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function proposal(overrides: Partial<ProposalRecord> & { proposalId: string }): ProposalRecord {
  return {
    kind: "page",
    targetPageId: "demo-page",
    baseSha256: null,
    patch: {
      operation: "create",
      title: "Demo",
      type: "concept",
      aliases: [],
      tags: [],
      summary: "demo",
      body: "## Key Facts\n\n- demo\n\n## Related Pages\n\n## Related Sources\n",
      sources: [],
    },
    sources: [],
    summary: "demo",
    origin: "compile",
    originRef: "origin",
    status: "pending",
    createdAt: "2026-02-09T00:00:00.000Z",
    expiresAt: "2026-02-20T00:00:00.000Z",
    ...overrides,
  };
}

function queueItem(key: string, state: QueueItem["state"], enqueuedAt: string): QueueItem {
  return {
    key,
    sessionHash: "s",
    turn: 1,
    seq: 1,
    state,
    attempts: state === "pending" ? 0 : 1,
    reason: "test",
    enqueuedAt,
  };
}

describe("FileGuard hardening", () => {
  it("rejects symlink dirs, non-dir intermediates, oversized reads and cleans dirs", async () => {
    const root = await makeTemp();
    const outside = await makeTemp();
    await fs.writeFile(path.join(outside, "secret.txt"), "secret", "utf8");
    const guard = new FileGuard([root]);
    const linkDir = path.join(root, "linked");
    await fs.symlink(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
    await expect(guard.atomicWrite(path.join(linkDir, "escape.md"), "x")).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });
    await expect(guard.removeDir(linkDir)).rejects.toMatchObject({ code: "AW_PATH_DENIED" });
    await expect(guard.readTextIfExists(linkDir)).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("secret");

    const blocker = path.join(root, "blocker");
    await fs.writeFile(blocker, "file", "utf8");
    await expect(guard.atomicWrite(path.join(blocker, "child.md"), "x")).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });

    const file = path.join(root, "big.txt");
    await fs.writeFile(file, "1234567890", "utf8");
    await expect(guard.readTextIfExists(file, { maxBytes: 4 })).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });
    expect(await guard.readTextIfExists(file, { maxBytes: 10 })).toBe("1234567890");
    expect(await guard.listDir(path.join(root, "missing"))).toEqual([]);
    await guard.atomicWrite(path.join(root, "nested", "a.txt"), "ok");
    expect(await guard.listDir(path.join(root, "nested"))).toEqual(["a.txt"]);
    await guard.remove(path.join(root, "nested", "a.txt"));
    await guard.removeDir(path.join(root, "nested"));
    expect(await guard.readTextIfExists(path.join(root, "nested", "a.txt"))).toBeUndefined();
  });
});

describe("VaultFsStore hardening", () => {
  it("reads chancelu subdirs, preserves frontmatter/index, dedupes and commits concurrently", async () => {
    const vault = await makeTemp();
    const guard = new FileGuard([vault]);
    for (const dir of ["entities", "concepts", "chronicle/daily"]) {
      await fs.mkdir(path.join(vault, dir), { recursive: true });
    }
    const alphaRaw = [
      "---",
      "pageId: alpha",
      "type: entity",
      "title: Alpha",
      "customField: keep-me",
      "---",
      "",
      "## Key Facts",
      "",
      "- alpha fact",
      "",
    ].join("\n");
    await fs.writeFile(path.join(vault, "entities", "alpha.md"), alphaRaw, "utf8");
    await fs.writeFile(path.join(vault, "alpha.md"), alphaRaw, "utf8");
    await fs.writeFile(path.join(vault, "overview.md"), "# Overview\n\nRoot intro\n", "utf8");
    await fs.writeFile(path.join(vault, "index.md"), "# My Index\n\nCustom intro\n", "utf8");
    await fs.writeFile(path.join(vault, "schema.md"), "schema should be ignored", "utf8");
    await fs.writeFile(path.join(vault, ".hidden.md"), "hidden", "utf8");
    const daily = (id: string, title: string) =>
      ["---", `pageId: ${id}`, "type: daily", `title: ${title}`, "---", "", `- ${title}`, ""].join(
        "\n",
      );
    await fs.writeFile(
      path.join(vault, "chronicle", "daily", "2026-12-18.md"),
      daily("daily-2026-12-18", "Day 18"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "chronicle", "2026-12-17.md"),
      daily("daily-2026-12-17", "Old Day"),
      "utf8",
    );

    const store = new VaultFsStore(vault, guard);
    const pages = await store.listPages();
    expect(pages.map((p) => p.pageId)).toEqual([
      "alpha",
      "daily-2026-12-17",
      "daily-2026-12-18",
      "overview",
    ]);
    expect(pages.find((p) => p.pageId === "alpha")?.title).toBe("Alpha");
    expect((await store.getPage("daily-2026-12-17"))?.title).toBe("Old Day");

    const existing = (await store.getPage("alpha"))!;
    const docId = "d".repeat(16);
    await store.commit(
      proposal({
        proposalId: "p-update-alpha",
        targetPageId: "alpha",
        baseSha256: existing.sha256,
        patch: {
          operation: "append",
          title: existing.title,
          type: existing.type,
          aliases: existing.aliases,
          tags: existing.tags,
          summary: existing.summary,
          body: "- appended fact\n",
          sources: [`${docId}#0`],
        },
        sources: [`${docId}#0`],
      }),
      "2026-12-19T01:00:00.000Z",
    );
    const alphaAfter = await fs.readFile(path.join(vault, "entities", "alpha.md"), "utf8");
    expect(alphaAfter).toMatch(/customField: "?keep-me"?/);
    expect(alphaAfter).toContain("alpha fact");
    expect(alphaAfter).toContain("appended fact");
    const indexAfter = await store.readIndex();
    expect(indexAfter).toContain("Custom intro");
    expect(indexAfter?.split("<!-- anic-wiki:index:start -->").length).toBe(2);
    expect(indexAfter).toContain("[[alpha]]");

    const beta = await store.commit(
      proposal({
        proposalId: "p-create-beta",
        targetPageId: "beta",
        patch: {
          operation: "create",
          title: "Beta",
          type: "concept",
          aliases: [],
          tags: [],
          summary: "beta",
          body: "## Key Facts\n\n- beta\n\n## Related Pages\n\n## Related Sources\n",
          sources: [`${docId}#0`],
        },
        sources: [`${docId}#0`],
      }),
      "2026-12-19T01:01:00.000Z",
    );
    expect(beta.pageId).toBe("beta");
    expect(await fs.readFile(path.join(vault, "concepts", "beta.md"), "utf8")).toMatch(
      /pageId: "?beta"?/,
    );

    const makeNew = (id: string, title: string) =>
      store.commit(
        proposal({
          proposalId: `p-${id}`,
          targetPageId: id,
          patch: {
            operation: "create",
            title,
            type: "concept",
            aliases: [],
            tags: [],
            summary: title,
            body: "## Key Facts\n\n- x\n\n## Related Pages\n\n## Related Sources\n",
            sources: [`${docId}#0`],
          },
          sources: [`${docId}#0`],
        }),
        "2026-12-19T01:02:00.000Z",
      );
    await Promise.all([makeNew("gamma", "Gamma"), makeNew("delta", "Delta")]);
    const finalPages = await store.listPages();
    expect(finalPages.some((p) => p.pageId === "gamma")).toBe(true);
    expect(finalPages.some((p) => p.pageId === "delta")).toBe(true);
    const finalIndex = await store.readIndex();
    expect(finalIndex).toContain("[[gamma]]");
    expect(finalIndex).toContain("[[delta]]");
    expect(finalIndex?.split("<!-- anic-wiki:index:start -->").length).toBe(2);
    expect(finalIndex).toContain("Custom intro");

    await expect(store.writeRawPointer("../evil", {})).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });
    await store.writeRawPointer(docId, { sourceName: "a.md" });
    expect(await guard.readTextIfExists(path.join(vault, "raw", `${docId}.json`))).toContain(
      "a.md",
    );
  }, 30_000);
});

describe("ProposalStore maintenance & quota", () => {
  it("expires, prunes retention/committed overflow and enforces quota", async () => {
    const vault = await makeTemp();
    const guard = new FileGuard([vault]);
    const nowMs = Date.parse("2026-02-10T00:00:00.000Z");
    const store = new ProposalStore(vault, guard, {
      retentionDays: 2,
      maxCount: 10,
      committedKeep: 1,
      now: () => nowMs,
    });
    const rows: ProposalRecord[] = [
      proposal({
        proposalId: "p-committed-new",
        status: "committed",
        createdAt: "2026-02-09T00:00:00.000Z",
      }),
      proposal({
        proposalId: "p-committed-old",
        status: "committed",
        createdAt: "2026-02-01T00:00:00.000Z",
      }),
      proposal({
        proposalId: "p-pending-expired",
        createdAt: "2026-02-09T00:00:00.000Z",
        expiresAt: "2026-02-09T12:00:00.000Z",
      }),
      proposal({
        proposalId: "p-pending-old",
        createdAt: "2026-02-01T00:00:00.000Z",
        expiresAt: "2026-02-02T00:00:00.000Z",
      }),
      proposal({
        proposalId: "p-pending-fresh",
        createdAt: "2026-02-09T00:00:00.000Z",
        expiresAt: "2026-02-20T00:00:00.000Z",
      }),
      proposal({
        proposalId: "p-denied-old",
        status: "denied",
        createdAt: "2026-02-01T00:00:00.000Z",
      }),
    ];
    for (const row of rows) await store.save(row);
    const result = await store.maintenance(nowMs);
    expect(result).toEqual({ expired: 2, removed: 3 });
    const remaining = (await store.listAll()).map((p) => p.proposalId).sort();
    expect(remaining).toEqual(["p-committed-new", "p-pending-expired", "p-pending-fresh"]);
    expect((await store.get("p-pending-expired"))?.status).toBe("expired");
    expect(await store.get("p-pending-old")).toBeUndefined();

    const quotaVault = await makeTemp();
    const quota = new ProposalStore(quotaVault, new FileGuard([quotaVault]), {
      maxCount: 2,
      now: () => nowMs,
    });
    await quota.save(proposal({ proposalId: "p-a", originRef: "a" }));
    await quota.save(proposal({ proposalId: "p-b", originRef: "b" }));
    await expect(quota.save(proposal({ proposalId: "p-c", originRef: "c" }))).rejects.toMatchObject(
      {
        code: "AW_QUOTA_EXCEEDED",
      },
    );
    await quota.save(proposal({ proposalId: "p-a", originRef: "a-updated" }));
    expect(await quota.pendingCount()).toBe(2);
  });

  it("skips oversized or mismatched proposal files and expires invalid expiresAt", async () => {
    const vault = await makeTemp();
    const guard = new FileGuard([vault]);
    const nowMs = Date.parse("2026-02-10T00:00:00.000Z");
    const store = new ProposalStore(vault, guard, { now: () => nowMs });
    await store.save(proposal({ proposalId: "p-good", expiresAt: "not-a-date" }));
    await store.save(proposal({ proposalId: "p-good2" }));
    await fs.mkdir(store.dir, { recursive: true });
    await fs.writeFile(
      path.join(store.dir, "p-mismatch.json"),
      JSON.stringify({ proposalId: "../escape" }),
      "utf8",
    );
    await fs.writeFile(
      path.join(store.dir, "p-huge.json"),
      JSON.stringify({ proposalId: "p-huge", pad: "x".repeat(600 * 1024) }),
      "utf8",
    );
    expect((await store.listAll()).map((p) => p.proposalId).sort()).toEqual(["p-good", "p-good2"]);
    expect(await store.get("p-mismatch")).toBeUndefined();
    expect(await store.get("p-huge")).toBeUndefined();
    const res = await store.maintenance(nowMs);
    expect(res.expired).toBe(1);
    expect((await store.get("p-good"))?.status).toBe("expired");
    expect((await store.get("p-good2"))?.status).toBe("pending");
  }, 30_000);
});

describe("QueueStore terminal retention & active quota", () => {
  it("keeps latest 50 per terminal state and limits only active items", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const store = new QueueStore(path.join(dir, "queue", "queue.json"), guard, 1000);
    await store.load("2026-01-01T00:00:00.000Z");
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    const items: QueueItem[] = [];
    const addMany = (state: QueueItem["state"], count: number) => {
      for (let i = 0; i < count; i += 1) {
        items.push(
          queueItem(
            `${state}-${String(i).padStart(3, "0")}`,
            state,
            new Date(base + i * 1000).toISOString(),
          ),
        );
      }
    };
    addMany("done", 60);
    addMany("dead", 55);
    addMany("failed", 52);
    await store.replaceAll(items);
    expect(await store.pruneDone()).toBe(17);
    expect(store.counts()).toMatchObject({ done: 50, dead: 50, failed: 50 });
    expect(store.has("done-000")).toBe(false);
    expect(store.has("done-010")).toBe(true);
    expect(store.has("done-059")).toBe(true);
    expect(store.has("dead-004")).toBe(false);
    expect(store.has("dead-005")).toBe(true);
    expect(store.has("failed-001")).toBe(false);
    expect(store.has("failed-002")).toBe(true);

    const dir2 = await makeTemp();
    const quota = new QueueStore(
      path.join(dir2, "queue", "queue.json"),
      new FileGuard([dir2]),
      1000,
    );
    await quota.load("2026-01-01T00:00:00.000Z");
    const pending: QueueItem[] = [];
    for (let i = 0; i < 100; i += 1) {
      pending.push(queueItem(`pending-${i}`, "pending", new Date(base + i * 1000).toISOString()));
    }
    await quota.replaceAll(pending);
    const blocked = await quota.add(
      queueItem("extra", "pending", new Date(base + 200_000).toISOString()),
    );
    expect(blocked).toEqual({ ok: false, reason: "queue_full" });
    await quota.complete("pending-5");
    const accepted = await quota.add(
      queueItem("extra", "pending", new Date(base + 200_000).toISOString()),
    );
    expect(accepted).toEqual({ ok: true });
    expect(
      (await quota.add(queueItem("extra", "pending", new Date(base + 201_000).toISOString())))
        .duplicate,
    ).toBe(true);
  });
});

describe("Observability runtime & StatsStore hardening", () => {
  it("flushes, cleans and replays bounded events across rapid disable/enable", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const obsDir = path.join(dir, "observability");
    const now = () => new Date("2026-12-19T08:00:00.000Z");
    let enabled = true;
    const runtime = createObservabilityRuntime({
      dir: obsDir,
      guard,
      now,
      enabled: () => enabled,
      retentionDays: () => 30,
    });
    runtime.emit({ ts: now().toISOString(), type: "recall", tokens: 10 });
    await runtime.flush();
    const firstFiles = await fs.readdir(obsDir);
    expect(firstFiles.some((f) => f.startsWith("events-"))).toBe(true);
    expect(firstFiles).toContain("stats.json");

    enabled = false;
    runtime.emit({ ts: now().toISOString(), type: "inject" });
    enabled = true;
    runtime.emit({ ts: now().toISOString(), type: "capture", traceId: "t-after" });
    await runtime.flush();
    const files = await fs.readdir(obsDir);
    const eventFile = files.find((f) => f === "events-2026-12-19.jsonl");
    expect(eventFile).toBeTruthy();
    const lines = (await fs.readFile(path.join(obsDir, eventFile!), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; traceId?: string });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.type).toBe("capture");
    expect(lines[0]?.traceId).toBe("t-after");
    await runtime.dispose();
    enabled = true;
    runtime.emit({ ts: now().toISOString(), type: "capture" });
    await runtime.dispose();
    expect(await fs.readdir(obsDir).catch(() => [])).toEqual([]);
  });

  it("normalizes corrupt stats buckets and counts CJK bytes", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const file = path.join(dir, "stats.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        days: {
          "bad-key": { recallCount: 1 },
          "2026-12-18": {
            counts: { recall: 2, bad: -1, str: "x" },
            recallCount: -5,
            injectCount: 1.9,
            tokensTotal: "oops",
          },
        },
      }),
      "utf8",
    );
    const store = new StatsStore(file, guard, 30);
    const snap = await store.snapshot();
    expect(Object.keys(snap.days)).toEqual(["2026-12-18"]);
    expect(snap.days["2026-12-18"]).toMatchObject({
      counts: { recall: 2 },
      recallCount: 0,
      injectCount: 1,
      tokensTotal: 0,
    });
    const now = new Date("2026-12-19T08:00:00.000Z");
    store.record({ ts: now.toISOString(), type: "recall", tokens: 30 }, now);
    await store.flush();
    const key = localDateKey(now);
    expect((await store.snapshot()).days[key]?.tokensTotal).toBe(30);
  });
});
