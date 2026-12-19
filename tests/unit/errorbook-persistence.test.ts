/**
 * Error Book 持久化单测：加载/保存、关闭态、损坏备份、200 上限淘汰。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ERRORBOOK_MAX } from "../../src/contracts/constants";
import { FileGuard } from "../../src/stores/file-guard";
import { ErrorBookStore, errorIdOf } from "../../src/stores/errorbook-store";

const NOW = "2026-12-18T08:00:00.000Z";
const tmpDirs: string[] = [];

async function tempVault(): Promise<{ dir: string; file: string; guard: FileGuard }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-eb-"));
  tmpDirs.push(dir);
  const vault = path.join(dir, "vault");
  await fs.mkdir(vault, { recursive: true });
  return {
    dir: vault,
    file: path.join(vault, ".errorbook", "errorbook.json"),
    guard: new FileGuard([dir]),
  };
}

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe("error book persistence", () => {
  it("persists entries, stage transitions and closed status across reloads", async () => {
    const { file, guard } = await tempVault();
    const store = new ErrorBookStore({ guard, filePath: file });
    await store.load(NOW);
    const added = store.add("incomplete_page", "concept-foo", "缺少 Related Pages", NOW);
    expect(added.status).toBe("open");
    expect(added.closedAt).toBeNull();
    store.openConstraint(added.errorId, "补齐三节", "2026-12-18T08:01:00.000Z");
    store.advance(added.errorId, "verify_close", undefined, "2026-12-18T08:02:00.000Z");
    const closed = store.close(added.errorId, "2026-12-18T08:03:00.000Z");
    expect(closed.stage).toBe("closed");
    expect(closed.status).toBe("closed");
    expect(closed.closedAt).toBe("2026-12-18T08:03:00.000Z");
    await store.flush();

    const raw = JSON.parse(await fs.readFile(file, "utf8")) as {
      schemaVersion: number;
      errors: Array<Record<string, unknown>>;
    };
    expect(raw.schemaVersion).toBe(1);
    expect(raw.errors[0]).toMatchObject({
      errorId: added.errorId,
      stage: "closed",
      errorType: "incomplete_page",
      targetPageId: "concept-foo",
      constraint: "补齐三节",
      status: "closed",
      closedAt: "2026-12-18T08:03:00.000Z",
    });

    const reloaded = new ErrorBookStore({ guard, filePath: file });
    await reloaded.load("2026-12-18T09:00:00.000Z");
    expect(reloaded.openCount()).toBe(0);
    expect(reloaded.list()).toHaveLength(1);
    expect(reloaded.list()[0]!.stage).toBe("closed");
    expect(reloaded.list()[0]!.closedAt).toBe("2026-12-18T08:03:00.000Z");
  });

  it("backs up a corrupt file and rebuilds an empty store", async () => {
    const { dir, file, guard } = await tempVault();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{not-json", "utf8");
    const store = new ErrorBookStore({ guard, filePath: file });
    await store.load(NOW);
    expect(store.list()).toHaveLength(0);
    const names = await fs.readdir(path.join(dir, ".errorbook"));
    expect(names.some((n) => n.startsWith("errorbook.json.corrupt-"))).toBe(true);
    const rebuilt = JSON.parse(await fs.readFile(file, "utf8")) as {
      schemaVersion: number;
      errors: unknown[];
    };
    expect(rebuilt).toEqual({ schemaVersion: 1, errors: [] });
  });

  it("caps entries at ERRORBOOK_MAX and evicts oldest closed entries first", async () => {
    const { file, guard } = await tempVault();
    const store = new ErrorBookStore({ guard, filePath: file });
    await store.load(NOW);
    const first = store.add("dangling_link", "p-0", "d0", "2026-12-18T00:00:00.000Z");
    for (const stage of ["attribute", "constrain", "inject", "verify_close"] as const) {
      store.advance(first.errorId, stage, "约束", "2026-12-18T00:00:01.000Z");
    }
    store.close(first.errorId, "2026-12-18T00:00:02.000Z");
    for (let i = 1; i <= ERRORBOOK_MAX; i += 1) {
      store.add(
        "dangling_link",
        `p-${i}`,
        `d${i}`,
        `2026-12-18T00:01:${String(i % 60).padStart(2, "0")}.000Z`,
      );
    }
    await store.flush();
    expect(store.list()).toHaveLength(ERRORBOOK_MAX);
    expect(store.list().some((e) => e.errorId === first.errorId)).toBe(false);
    expect(store.list().some((e) => e.errorId === errorIdOf("dangling_link", "p-1", "d1"))).toBe(
      true,
    );

    const reloaded = new ErrorBookStore({ guard, filePath: file });
    await reloaded.load(NOW);
    expect(reloaded.list()).toHaveLength(ERRORBOOK_MAX);
  });

  it("works without persistence options and rejects illegal transitions", () => {
    const memory = new ErrorBookStore();
    const entry = memory.add("malformed_ref", "p", "bad", NOW);
    expect(() => memory.close(entry.errorId, NOW)).toThrow(/verify_close/);
    expect(() => memory.advance("missing", "attribute", undefined, NOW)).toThrow(/不存在/);
  });
});
