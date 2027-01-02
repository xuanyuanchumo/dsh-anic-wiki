/**
 * 第十九轮（v0.18.0）FR-91 生命周期元数据修复：来源整组替换/清空、适用范围规范化/清空、
 * 有效期规范化与顺序校验、取代关系同库/归档/环校验与解除、refreshUpdated 与提案记录/存储语义。
 */
import { describe, expect, it } from "vite-plus/test";
import type { PagePatch, PageRecord, ProposalRecord } from "../../src/contracts/ports";
import { DomainError } from "../../src/contracts/errors";
import { mergeApplicabilityFields } from "../../src/shared/applicability";
import { resolvePatchedSources } from "../../src/shared/page-patch";
import { parseProposalRecord } from "../../src/shared/proposal-record";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import {
  applyLifecycleMetadata,
  normalizeLifecycleSources,
} from "../../src/tools/lifecycle-fields";

const NOW = "2027-01-02T00:00:00.000Z";

function makePage(overrides: Partial<PageRecord> = {}): PageRecord {
  return {
    pageId: "primary-page",
    kbId: "general",
    title: "主页面",
    type: "concept",
    aliases: [],
    tags: [],
    summary: "摘要",
    body: "## Key Facts\n\n- 事实\n",
    sources: ["aaaaaaaaaaaaaaaa#0"],
    updated: "2026-01-01T00:00:00.000Z",
    contentHash: "c".repeat(64),
    sha256: "d".repeat(64),
    ...overrides,
  };
}

function patchOf(existing: PageRecord): PagePatch {
  return {
    operation: "update",
    kbId: existing.kbId ?? "general",
    title: existing.title,
    type: existing.type,
    aliases: [...existing.aliases],
    tags: [...existing.tags],
    summary: existing.summary,
    body: existing.body,
    sources: [...existing.sources],
    ...(existing.appliesTo ? { appliesTo: existing.appliesTo } : {}),
    ...(existing.validFrom ? { validFrom: existing.validFrom } : {}),
    ...(existing.validUntil ? { validUntil: existing.validUntil } : {}),
    ...(existing.supersededBy ? { supersededBy: existing.supersededBy } : {}),
  };
}

async function expectBad(fn: () => unknown, part: string): Promise<void> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe("AW_BAD_REQUEST");
    expect((err as DomainError).message).toContain(part);
    return;
  }
  throw new Error(`expected AW_BAD_REQUEST containing ${part}`);
}

const peers = (): PageRecord[] => [
  makePage({ pageId: "primary-page" }),
  makePage({ pageId: "peer-general", title: "同库替代页" }),
  makePage({ pageId: "peer-archived", archived: true }),
  makePage({ pageId: "peer-project", kbId: "project" }),
  makePage({ pageId: "peer-to-primary", supersededBy: "primary-page" }),
  makePage({ pageId: "chain-b", supersededBy: "chain-c" }),
  makePage({ pageId: "chain-c", supersededBy: "primary-page" }),
];

describe("round 19 lifecycle metadata remediation", () => {
  it("normalizes sources as traceable, bounded and deduped list; rejects invalid entries", () => {
    const docA = `${"a".repeat(16)}#0`;
    const docB = `${"b".repeat(16)}#3@${"c".repeat(16)}`;
    const listed = normalizeLifecycleSources([
      ` ${docA} `,
      docA,
      "session:0123456789abcdef",
      "[[peer-general]]",
      docB,
    ]);
    expect(listed).toEqual([docA, "session:0123456789abcdef", "[[peer-general]]", docB]);
    expect(normalizeLifecycleSources([])).toEqual([]);
    const twenty = Array.from({ length: 20 }, (_, i) => `${"a".repeat(16)}#${i}`);
    expect(normalizeLifecycleSources(twenty)).toHaveLength(20);
    return Promise.all([
      expectBad(() => normalizeLifecycleSources("not-array"), "sources 必须为字符串数组"),
      expectBad(() => normalizeLifecycleSources(["not a trace"]), "sources 含非法或过长引用"),
      expectBad(() => normalizeLifecycleSources(["session:short"]), "sources 含非法或过长引用"),
      expectBad(() => normalizeLifecycleSources([""]), "sources 含非法或过长引用"),
      expectBad(
        () => normalizeLifecycleSources([`[[${"x".repeat(170)}]]`]),
        "sources 含非法或过长引用",
      ),
      expectBad(
        () => normalizeLifecycleSources([...twenty, `${"a".repeat(16)}#20`]),
        "sources 最多 20 条",
      ),
      expectBad(() => normalizeLifecycleSources([1] as unknown[]), "sources 必须为字符串数组"),
    ]);
  });

  it("validates and normalizes appliesTo, timestamps, refreshUpdated and clears them explicitly", async () => {
    const existing = makePage({
      appliesTo: { language: "java" },
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2030-01-01T00:00:00.000Z",
    });
    const load = async () => peers();
    const patch = patchOf(existing);
    const result = await applyLifecycleMetadata(
      {
        appliesTo: { language: "JDK", versionRange: ">=18 <21", environment: " Browser " },
        validFrom: "2027-01-01",
        validUntil: "2027-12-31T08:00:00+08:00",
        refreshUpdated: true,
      },
      existing,
      patch,
      "general",
      load,
    );
    expect(result).toEqual({
      changed: true,
      fields: ["appliesTo", "validFrom", "validUntil", "refreshUpdated"],
    });
    expect(patch.appliesTo).toEqual({
      language: "java",
      versionRange: ">=18 <21",
      environment: "browser",
    });
    expect(patch.validFrom).toBe("2027-01-01T00:00:00.000Z");
    expect(patch.validUntil).toBe("2027-12-31T00:00:00.000Z");

    const cleared = patchOf(existing);
    const clearedResult = await applyLifecycleMetadata(
      { appliesTo: {}, validFrom: "", validUntil: "" },
      existing,
      cleared,
      "general",
      load,
    );
    expect(clearedResult.changed).toBe(true);
    expect(cleared.appliesTo).toEqual({});
    expect(cleared.validFrom).toBe("");
    expect(cleared.validUntil).toBe("");
    expect(mergeApplicabilityFields(cleared, existing).appliesTo).toBeUndefined();
    expect(mergeApplicabilityFields(cleared, existing).validFrom).toBeUndefined();
    expect(mergeApplicabilityFields(cleared, existing).validUntil).toBeUndefined();

    const untouched = patchOf(existing);
    const noop = await applyLifecycleMetadata({}, existing, untouched, "general", load);
    expect(noop).toEqual({ changed: false, fields: [] });
    expect(
      await applyLifecycleMetadata({ refreshUpdated: false }, existing, untouched, "general", load),
    ).toEqual({
      changed: false,
      fields: [],
    });

    const orderBad = patchOf(existing);
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { validFrom: "2028-01-01", validUntil: "2027-01-01" },
          existing,
          orderBad,
          "general",
          load,
        ),
      "validFrom 必须早于 validUntil",
    );
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { validFrom: "2027-02-30" },
          existing,
          patchOf(existing),
          "general",
          load,
        ),
      "validFrom 非合法 ISO",
    );
    await expectBad(
      () =>
        applyLifecycleMetadata({ validUntil: 123 }, existing, patchOf(existing), "general", load),
      "validUntil 必须为 ISO",
    );
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { appliesTo: { unknown: "x" } },
          existing,
          patchOf(existing),
          "general",
          load,
        ),
      "appliesTo 非法",
    );
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { appliesTo: { versionRange: "latest" } },
          existing,
          patchOf(existing),
          "general",
          load,
        ),
      "appliesTo 非法",
    );
    await expectBad(
      () => applyLifecycleMetadata({ appliesTo: [] }, existing, patchOf(existing), "general", load),
      "appliesTo 必须为对象",
    );
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { refreshUpdated: "yes" },
          existing,
          patchOf(existing),
          "general",
          load,
        ),
      "refreshUpdated 必须为布尔值",
    );
  });

  it("validates supersededBy same-kb/existence/archived/cycle and supports clearing", async () => {
    const existing = makePage({ pageId: "primary-page" });
    const load = async () => peers();
    const set = (raw: unknown) => {
      const patch = patchOf(existing);
      return applyLifecycleMetadata({ supersededBy: raw }, existing, patch, "general", load).then(
        (res) => ({ res, patch }),
      );
    };
    const ok = await set(" peer-general ");
    expect(ok.patch.supersededBy).toBe("peer-general");
    expect(ok.res.fields).toEqual(["supersededBy"]);

    const cleared = await set("");
    expect(cleared.patch.supersededBy).toBe("");
    const existingSuperseded = makePage({ supersededBy: "peer-general" });
    expect(
      mergeApplicabilityFields(cleared.patch, existingSuperseded).supersededBy,
    ).toBeUndefined();

    await expectBad(() => set("primary-page"), "不能指向自身");
    await expectBad(() => set("no-such-page"), "目标页面不存在");
    await expectBad(() => set("peer-project"), "只能指向同库页面");
    await expectBad(() => set("peer-archived"), "不能指向已归档页面");
    await expectBad(() => set("peer-to-primary"), "取代环");
    await expectBad(() => set("Bad ID!"), "supersededBy 非法");
    await expectBad(() => set(42), "supersededBy 必须为字符串");
    const existingInChain = makePage({ pageId: "chain-c" });
    const chainPatch = patchOf(existingInChain);
    await expectBad(
      () =>
        applyLifecycleMetadata(
          { supersededBy: "chain-b" },
          existingInChain,
          chainPatch,
          "general",
          async () => [
            ...peers(),
            makePage({ pageId: "chain-b", supersededBy: "chain-c" }),
            makePage({ pageId: "chain-c" }),
          ],
        ),
      "取代环",
    );
  });

  it("replaces sources only when replaceSources is true and keeps default union semantics", () => {
    const current = { sources: ["a", "b"] };
    expect(resolvePatchedSources({ sources: ["b", "c"] }, current)).toEqual(["a", "b", "c"]);
    expect(resolvePatchedSources({ sources: ["b", "c"], replaceSources: true }, current)).toEqual([
      "b",
      "c",
    ]);
    expect(resolvePatchedSources({ sources: [], replaceSources: true }, current)).toEqual([]);
    expect(resolvePatchedSources({ sources: [] }, current)).toEqual(["a", "b"]);
    expect(resolvePatchedSources({ sources: ["x"], replaceSources: true })).toEqual(["x"]);
  });

  it("preserves replaceSources and empty appliesTo through proposal record parsing", () => {
    const patch: PagePatch = {
      ...patchOf(makePage()),
      sources: ["[[peer-general]]"],
      replaceSources: true,
      appliesTo: {},
      validFrom: "",
      validUntil: "",
      supersededBy: "",
    };
    const record: ProposalRecord = {
      proposalId: "p-round190000001",
      kind: "page",
      kbId: "general",
      targetPageId: "primary-page",
      baseSha256: "d".repeat(64),
      patch,
      sources: ["[[peer-general]]"],
      summary: "更新页面：主页面",
      origin: "lifecycle",
      originRef: "lifecycle:update:primary-page:0123456789abcdef",
      status: "pending",
      createdAt: NOW,
      expiresAt: "2027-01-09T00:00:00.000Z",
    };
    const ok = parseProposalRecord(record, record.proposalId);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.record.patch.replaceSources).toBe(true);
      expect(ok.record.patch.appliesTo).toEqual({});
      expect(ok.record.patch.validFrom).toBe("");
      expect(ok.record.patch.validUntil).toBe("");
      expect(ok.record.patch.supersededBy).toBe("");
    }
    const bad = parseProposalRecord(
      { ...record, patch: { ...patch, replaceSources: "yes" } },
      record.proposalId,
    );
    expect(bad.ok).toBe(false);
  });

  it("memory wiki store applies replacement/clearing fields and refreshes updated on commit", async () => {
    const existing = makePage({
      appliesTo: { environment: "node" },
      validUntil: "2020-01-01T00:00:00.000Z",
      supersededBy: "old-peer",
    });
    const store = new MemoryWikiStore([existing]);
    const patch: PagePatch = {
      ...patchOf(existing),
      sources: [`${"b".repeat(16)}#1`, "[[peer-general]]"],
      replaceSources: true,
      appliesTo: {},
      validFrom: "2027-01-01T00:00:00.000Z",
      validUntil: "",
      supersededBy: "",
    };
    const record: ProposalRecord = {
      proposalId: "p-round190000002",
      kind: "page",
      targetPageId: existing.pageId,
      baseSha256: existing.sha256,
      patch,
      sources: patch.sources,
      summary: "更新页面：主页面",
      origin: "lifecycle",
      originRef: "lifecycle:update:primary-page:fedcba9876543210",
      status: "pending",
      createdAt: "2027-01-03T00:00:00.000Z",
      expiresAt: "2027-01-10T00:00:00.000Z",
    };
    const committed = await store.commit(record, "2027-01-03T00:00:00.000Z");
    expect(committed.pageId).toBe("primary-page");
    const updated = await store.getPage("primary-page");
    expect(updated?.sources).toEqual([`${"b".repeat(16)}#1`, "[[peer-general]]"]);
    expect(updated?.appliesTo).toBeUndefined();
    expect(updated?.validFrom).toBe("2027-01-01T00:00:00.000Z");
    expect(updated?.validUntil).toBeUndefined();
    expect(updated?.supersededBy).toBeUndefined();
    expect(updated?.updated).toBe("2027-01-03T00:00:00.000Z");
  });
});
