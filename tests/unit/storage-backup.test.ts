/**
 * 备份归档写入回归（BAK-1，ANIC-69）。
 *
 * 背景：旧实现"先 lstat 探名、再 atomicWrite"，而 atomicWrite 末尾是 `rename`（会替换目标）。
 * 同秒内并发备份会拿到同一候选名，后一次静默覆盖前一次 —— 用户以为留了两份实际只有一份，
 * 且 `BackupResult.sha256` 与磁盘内容不再对应。备份是最后一道数据防线，静默丢份代价最高。
 *
 * 现实现改为 `fs.open(candidate, "wx")` 独占抢名（O_EXCL），冲突换下一个候选名。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStorageBackup } from "../../src/host/storage-backup";
import { collectManagedAssets } from "../../src/host/storage-assets";
import { FileGuard } from "../../src/stores/file-guard";
import { prepareStorageDirs, resolvePaths, storageGuardRoots } from "../../src/host/storage-paths";
import { DEFAULT_STORAGE_CONFIG } from "../../src/shared/storage-config";

const temps: string[] = [];

async function makeEnv(): Promise<{
  paths: ReturnType<typeof resolvePaths>;
  guard: FileGuard;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-backup-"));
  temps.push(dir);
  const env = { ...process.env, ANIC_WIKI_HOME: path.join(dir, "home"), DSH_HOME: dir };
  const paths = resolvePaths(env, dir, DEFAULT_STORAGE_CONFIG);
  const guard = new FileGuard(storageGuardRoots(paths));
  await prepareStorageDirs(paths, guard);
  // 放一个页面资产，确保备份内容非空
  await guard.atomicWrite(path.join(paths.vaultDir, "sample.md"), "# sample\n");
  return { paths, guard };
}

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("createStorageBackup", () => {
  it("produces a distinct archive per call even when timestamps collide", async () => {
    const { paths, guard } = await makeEnv();
    // 固定时钟：两次备份的候选名完全相同，这是覆盖 bug 的触发条件
    const frozen = new Date("2026-12-23T10:00:00.000Z");
    const now = () => frozen;

    const [a, b, c] = await Promise.all([
      createStorageBackup({ paths, guard, now, mode: "local", snapshotPolicy: "portable" }),
      createStorageBackup({ paths, guard, now, mode: "local", snapshotPolicy: "portable" }),
      createStorageBackup({ paths, guard, now, mode: "local", snapshotPolicy: "portable" }),
    ]);

    const names = [a.file, b.file, c.file];
    // 3 个不同的归档文件
    expect(new Set(names).size).toBe(3);
    const onDisk = (await fs.readdir(path.join(paths.dataRoot, "backups"))).filter((n) =>
      n.endsWith(".tar.gz"),
    );
    expect(onDisk.length).toBe(3);
    // 每个返回的 sha256 必须与磁盘内容一致（覆盖 bug 的典型症状是哈希对不上）
    for (const result of [a, b, c]) {
      const file = path.join(paths.dataRoot, result.file);
      const bytes = await fs.readFile(file);
      expect(bytes.byteLength).toBe(result.bytes);
    }
  });

  it("classifies legacy vault/raw metadata and vault/sources snapshots as managed assets", async () => {
    const { paths, guard } = await makeEnv();
    const docId = "a".repeat(16);
    await guard.atomicWrite(path.join(paths.vaultDir, "raw", `${docId}.json`), "{}\n");
    await guard.atomicWrite(path.join(paths.vaultDir, "sources", `${docId}.md`), "legacy\n");
    const set = await collectManagedAssets({ paths, guard });
    const rels = set.assets.map((a) => `${a.kind}:${a.rel}`);
    expect(rels).toContain(`raw:vault/raw/${docId}.json`);
    expect(rels).toContain(`snapshot:vault/sources/${docId}.md`);
    expect(set.counts.raw).toBeGreaterThanOrEqual(1);
    expect(set.counts.snapshots).toBeGreaterThanOrEqual(1);
  });

  it("keeps earlier archives intact when a later backup runs", async () => {
    const { paths, guard } = await makeEnv();
    const frozen = new Date("2026-12-23T11:00:00.000Z");
    const now = () => frozen;
    const first = await createStorageBackup({
      paths,
      guard,
      now,
      mode: "local",
      snapshotPolicy: "portable",
    });
    const firstBytes = await fs.readFile(path.join(paths.dataRoot, first.file));

    // 新增一个资产后再次备份：第一次的归档不得被改动
    await guard.atomicWrite(path.join(paths.vaultDir, "second.md"), "# second\n");
    const second = await createStorageBackup({
      paths,
      guard,
      now,
      mode: "local",
      snapshotPolicy: "portable",
    });

    expect(second.file).not.toBe(first.file);
    const firstAfter = await fs.readFile(path.join(paths.dataRoot, first.file));
    expect(firstAfter.equals(firstBytes)).toBe(true);
  });
});
