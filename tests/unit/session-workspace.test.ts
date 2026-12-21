/**
 * 会话工作区根解析与 FileGuard 动态根测试：宿主 exec 路径提取、realpath 校验、默认回退与只读根单调授予。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { createWorkspaceResolver, extractSessionCwd } from "../../src/host/session-workspace";

const tempDirs: string[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("extractSessionCwd", () => {
  const abs = path.resolve(os.tmpdir(), "anic-cwd-sample");

  it("reads exec.agent.session.header.cwd and alt host shapes", () => {
    expect(extractSessionCwd({ agent: { session: { header: { cwd: abs } } } })).toBe(abs);
    expect(extractSessionCwd({ session: { header: { cwd: ` ${abs} ` } } })).toBe(abs);
    expect(extractSessionCwd({ header: { cwd: abs } })).toBe(abs);
  });

  it("rejects missing, non-string, relative, overlong and NUL cwd values", () => {
    expect(extractSessionCwd(undefined)).toBeUndefined();
    expect(extractSessionCwd({})).toBeUndefined();
    expect(extractSessionCwd({ agent: { session: { header: { cwd: 42 } } } })).toBeUndefined();
    expect(
      extractSessionCwd({ agent: { session: { header: { cwd: "relative/dir" } } } }),
    ).toBeUndefined();
    expect(extractSessionCwd({ agent: { session: { header: { cwd: "" } } } })).toBeUndefined();
    expect(
      extractSessionCwd({
        agent: { session: { header: { cwd: `${abs}${path.sep}x`.repeat(300) } } },
      }),
    ).toBeUndefined();
    expect(
      extractSessionCwd({ agent: { session: { header: { cwd: `${abs}\0evil` } } } }),
    ).toBeUndefined();
  });
});

describe("createWorkspaceResolver", () => {
  it("resolves an existing session workspace, grants guard root and records currentDir", async () => {
    const base = await makeTemp("anic-cwd-");
    const fallback = path.join(base, "default");
    const session = path.join(base, "session");
    await fs.mkdir(fallback, { recursive: true });
    await fs.mkdir(session, { recursive: true });
    const guard = new FileGuard([fallback]);
    const resolver = createWorkspaceResolver(guard, fallback);
    expect(resolver.currentDir()).toBe(path.resolve(fallback));

    const resolved = await resolver.resolve({
      agent: { session: { header: { cwd: session } } },
    });
    expect(resolved.source).toBe("session");
    expect(resolved.dir).toBe(await fs.realpath(session));
    expect(guard.roots).toContain(await fs.realpath(session));
    expect(resolver.currentDir()).toBe(await fs.realpath(session));

    // 再次解析同一目录不重复追加根
    const countBefore = guard.roots.length;
    await resolver.resolve({ agent: { session: { header: { cwd: session } } } });
    expect(guard.roots.length).toBe(countBefore);
  });

  it("falls back to default cwd for missing, relative, file or non-existent session roots", async () => {
    const base = await makeTemp("anic-cwd-");
    const fallback = path.join(base, "default");
    await fs.mkdir(fallback, { recursive: true });
    const filePath = path.join(base, "not-a-dir.txt");
    await fs.writeFile(filePath, "x", "utf8");
    const guard = new FileGuard([fallback]);
    const resolver = createWorkspaceResolver(guard, fallback);

    for (const exec of [
      undefined,
      {},
      { agent: { session: { header: { cwd: "relative" } } } },
      { agent: { session: { header: { cwd: filePath } } } },
      { agent: { session: { header: { cwd: path.join(base, "missing") } } } },
    ]) {
      const resolved = await resolver.resolve(exec);
      expect(resolved).toEqual({ dir: path.resolve(fallback), source: "default" });
    }
    expect(resolver.currentDir()).toBe(path.resolve(fallback));
  });

  it("addRoot rejects relative paths and grants access only after explicit host root grant", async () => {
    const base = await makeTemp("anic-cwd-");
    const rootA = path.join(base, "a");
    const rootB = path.join(base, "b");
    await fs.mkdir(rootA, { recursive: true });
    await fs.mkdir(rootB, { recursive: true });
    const secret = path.join(rootB, "note.md");
    await fs.writeFile(secret, "secret-body", "utf8");
    const guard = new FileGuard([rootA]);
    guard.addRoot("relative/path");
    expect(guard.roots).toEqual([path.resolve(rootA)]);
    await expect(guard.readTextIfExists(secret)).rejects.toMatchObject({ code: "AW_PATH_DENIED" });

    guard.addRoot(rootB);
    await expect(guard.readTextIfExists(secret)).resolves.toBe("secret-body");
  });
});
