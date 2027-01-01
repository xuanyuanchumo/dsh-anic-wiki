/**
 * 离线知识来源清单与漂移检查单测（FR-59）：哈希/字段/版本/时效/缺项检测。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error 纯 ESM 脚本不提供类型声明，测试仅按运行时契约导入
import { checkStarterDrift } from "../../scripts/check-starter-drift.mjs";

const STARTER = path.join(process.cwd(), "packs", "starter");
const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function copyStarter() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "awiki-starter-"));
  tempDirs.push(dir);
  const packDir = path.join(dir, "starter");
  await fs.cp(STARTER, packDir, { recursive: true });
  return packDir;
}

const NOW = new Date("2027-01-02T00:00:00Z");

describe("checkStarterDrift", () => {
  it("accepts the repository starter pack with sources manifest", () => {
    const res = checkStarterDrift({ packDir: STARTER, now: NOW });
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.summary).toMatchObject({
      packId: "anic-wiki.starter",
      version: "1.2.0",
      entries: 13,
      sources: 13,
      fresh: 13,
    });
  });

  it("reports stale reviewedAt/checkedAt when past maxAgeDays and warns near expiry", () => {
    const stale = checkStarterDrift({
      packDir: STARTER,
      now: new Date("2027-12-22T00:00:00Z"),
    });
    expect(stale.ok).toBe(false);
    expect(stale.errors.join("\n")).toMatch(/过期/);

    const near = checkStarterDrift({
      packDir: STARTER,
      now: new Date(NOW.getTime() + 170 * 24 * 60 * 60 * 1000),
    });
    expect(near.ok).toBe(true);
    expect(near.warnings.length).toBeGreaterThan(0);
  });

  it("detects content hash drift, manifest version drift and missing source records", async () => {
    const packDir = await copyStarter();
    const doc = path.join(packDir, "docs", "Java平台与运行机制.md");
    await fs.appendFile(doc, "\n漂移内容\n", "utf8");
    const tampered = checkStarterDrift({ packDir, now: NOW });
    expect(tampered.ok).toBe(false);
    expect(tampered.errors.join("\n")).toMatch(/sha256 漂移|字节数漂移/);

    const freshDir = await copyStarter();
    const packPath = path.join(freshDir, "pack.json");
    const manifest = JSON.parse(await fs.readFile(packPath, "utf8"));
    manifest.version = "1.3.0";
    await fs.writeFile(packPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const versionDrift = checkStarterDrift({ packDir: freshDir, now: NOW });
    expect(versionDrift.errors.join("\n")).toContain("reviewedPackVersion");

    const missingDir = await copyStarter();
    const sourcesPath = path.join(missingDir, "sources.json");
    const sources = JSON.parse(await fs.readFile(sourcesPath, "utf8"));
    sources.sources = sources.sources.slice(0, 12);
    await fs.writeFile(sourcesPath, `${JSON.stringify(sources, null, 2)}\n`, "utf8");
    const missing = checkStarterDrift({ packDir: missingDir, now: NOW });
    expect(missing.errors.join("\n")).toContain("sources.json 缺少条目来源记录");

    const badTypeDir = await copyStarter();
    const badPackPath = path.join(badTypeDir, "pack.json");
    const badManifest = JSON.parse(await fs.readFile(badPackPath, "utf8"));
    badManifest.entries[0].docType = "bogus";
    await fs.writeFile(badPackPath, `${JSON.stringify(badManifest, null, 2)}\n`, "utf8");
    expect(checkStarterDrift({ packDir: badTypeDir, now: NOW }).errors.join("\n")).toContain(
      "非法知识类型",
    );
  });

  it("rejects insecure URLs, invalid dates and missing sources.json", async () => {
    const packDir = await copyStarter();
    const sourcesPath = path.join(packDir, "sources.json");
    const sources = JSON.parse(await fs.readFile(sourcesPath, "utf8"));
    sources.sources[0].sourceUrl = "http://example.com/a";
    sources.sources[0].checkedAt = "2026-13-40";
    await fs.writeFile(sourcesPath, `${JSON.stringify(sources, null, 2)}\n`, "utf8");
    const res = checkStarterDrift({ packDir, now: NOW });
    expect(res.ok).toBe(false);
    expect(res.errors.join("\n")).toContain("https 公网地址");
    expect(res.errors.join("\n")).toContain("checkedAt 必须为 YYYY-MM-DD");

    await fs.rm(sourcesPath);
    const noSources = checkStarterDrift({ packDir, now: NOW });
    expect(noSources.ok).toBe(false);
    expect(noSources.errors).toContain("缺少 sources.json");
  });
});
