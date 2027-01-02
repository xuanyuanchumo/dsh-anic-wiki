/**
 * 中文 Markdown 文件名回归（v0.14.0）：逻辑 pageId 保持 ASCII，中文标题落盘为中文文件名；
 * 覆盖读取兼容、更新保持原文件、同名冲突后缀、旧 ASCII 文件兼容与 lint 一致性豁免。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { VaultFsStore } from "../../src/adapters/vault-fs-store";
import {
  hasCjkText,
  isLocalizedPageFile,
  localizedPageStem,
} from "../../src/adapters/vault-page-format";
import { lintVault } from "../../src/engines/lint";
import { parseFrontmatter } from "../../src/core/frontmatter";
import type { ProposalRecord } from "../../src/contracts/ports";

const NOW = "2026-12-20T08:00:00.000Z";
const SRC_A = "aaaaaaaaaaaaaaaa#0";
const FULL_BODY = "## Key Facts\n\n- 事实\n\n## Related Pages\n\n## Related Sources\n";
const tmpDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-cn-name-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeProposal(
  proposalId: string,
  targetPageId: string,
  title: string,
  body = FULL_BODY,
  baseSha256: string | null = null,
): ProposalRecord {
  return {
    proposalId,
    kind: "page",
    targetPageId,
    baseSha256,
    patch: {
      operation: baseSha256 ? "update" : "create",
      title,
      type: "concept",
      aliases: [],
      tags: [],
      summary: "摘要",
      body,
      sources: [SRC_A],
      kbId: "general",
    },
    sources: [SRC_A],
    summary: "摘要",
    origin: "compile",
    originRef: "test",
    status: "pending",
    createdAt: NOW,
    expiresAt: "2026-12-27T08:00:00.000Z",
    kbId: "general",
  };
}

async function listMd(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(cur: string): Promise<void> {
    for (const ent of await fs.readdir(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.name.endsWith(".md"))
        out.push(path.relative(dir, full).split(path.sep).join("/"));
    }
  }
  await walk(dir);
  return out.sort();
}

describe("localized Chinese page filenames", () => {
  it("derives sanitized CJK stems from titles and falls back to pageId for ASCII titles", () => {
    expect(hasCjkText("预算-规范")).toBe(true);
    expect(hasCjkText("budget-policy")).toBe(false);
    expect(localizedPageStem("预算 管理：规范/说明", "budget-policy")).toBe("预算-管理-规范-说明");
    expect(localizedPageStem("API Budget", "api-budget")).toBe("api-budget");
    expect(localizedPageStem("   ", "blank-id")).toBe("blank-id");
    expect(localizedPageStem("../中文 evil", "safe-id")).toBe("中文-evil");
    expect(localizedPageStem("长".repeat(80), "long-id").length).toBeLessThanOrEqual(60);
    expect(isLocalizedPageFile("/vault/concepts/预算管理.md")).toBe(true);
    expect(isLocalizedPageFile("/vault/concepts/budget-policy.md")).toBe(false);
  });

  it("writes Chinese files, reads them by ASCII pageId, updates in place and handles name conflicts", async () => {
    const vault = await tempDir();
    const store = new VaultFsStore(vault, new FileGuard([vault]));

    await store.commit(makeProposal("p-1", "budget-policy", "预算管理规范"), NOW);
    const firstFile = path.join(vault, "concepts", "预算管理规范.md");
    const firstRaw = await fs.readFile(firstFile, "utf8");
    expect(parseFrontmatter(firstRaw).data.pageId).toBe("budget-policy");
    expect((await store.getPage("budget-policy"))?.title).toBe("预算管理规范");

    // 更新保持同一中文文件，不产生重复页面。
    const body2 = "## Key Facts\n\n- 更新事实\n\n## Related Pages\n\n## Related Sources\n";
    await store.commit(
      makeProposal(
        "p-2",
        "budget-policy",
        "预算管理规范",
        body2,
        (await store.getPage("budget-policy"))!.sha256,
      ),
      NOW,
    );
    expect(await fs.readFile(firstFile, "utf8")).toContain("更新事实");
    expect((await listMd(vault)).filter((f) => f.includes("预算管理规范"))).toHaveLength(1);

    // 不同 pageId 使用相同中文标题：追加 pageId 前 16 位短码，绝不覆盖已有页面。
    await store.commit(makeProposal("p-3", "budget-policy-two", "预算管理规范"), NOW);
    expect(await fs.readFile(firstFile, "utf8")).toContain('pageId: "budget-policy"');
    const conflictFile = path.join(vault, "concepts", "预算管理规范-budget-policy-tw.md");
    expect(parseFrontmatter(await fs.readFile(conflictFile, "utf8")).data.pageId).toBe(
      "budget-policy-two",
    );
    expect((await store.getPage("budget-policy-two"))?.title).toBe("预算管理规范");

    // 历史 ASCII 文件仍可读取，并与中文文件共存。
    await store.commit(makeProposal("p-4", "legacy-page", "Legacy English"), NOW);
    expect(
      parseFrontmatter(await fs.readFile(path.join(vault, "concepts", "legacy-page.md"), "utf8"))
        .data.pageId,
    ).toBe("legacy-page");
    expect((await store.getPage("legacy-page"))?.title).toBe("Legacy English");

    const sources = await store.listPageSources();
    expect(sources.find((s) => s.page.pageId === "budget-policy")?.filePageId).toBeUndefined();
    expect(sources.find((s) => s.page.pageId === "legacy-page")?.filePageId).toBe("legacy-page");
  });

  it("keeps Chinese-named vault pages lint-clean without ASCII filename mismatch", async () => {
    const vault = await tempDir();
    const store = new VaultFsStore(vault, new FileGuard([vault]));
    await store.commit(makeProposal("p-link", "related-topic", "关联主题"), NOW);
    const body =
      "## Key Facts\n\n- 事实\n\n## Related Pages\n\n- [[related-topic]]\n\n## Related Sources\n";
    await store.commit(makeProposal("p-cn", "budget-policy", "预算管理规范", body), NOW);
    const res = await lintVault({ wiki: store, now: () => new Date(NOW) });
    expect(res.issues.filter((issue) => issue.detail.includes("文件名"))).toEqual([]);
    expect(res.ok).toBe(true);
  });
});
