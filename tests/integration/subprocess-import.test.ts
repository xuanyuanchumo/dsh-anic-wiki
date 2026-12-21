/**
 * 运行期 subprocess 文档提取集成测试：awiki_import 自动识别 docx/pdf 并经宿主 subprocess 适配器提取。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("subprocess import runtime integration", () => {
  it("imports docx via host subprocess and reports pdf extractor failures", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-sub-"));
    tempDirs.push(dir);
    const tools = new Map<string, ToolDefinition>();
    const spawns: string[][] = [];
    const services: Record<string, unknown> = {
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool);
          return () => tools.delete(tool.name);
        },
      },
      approval: { request: async () => "approved" },
      subprocess: {
        spawn: (spec: { argv: string[] }) => {
          spawns.push([...spec.argv]);
          const tool = spec.argv[0];
          const ok = tool === "pandoc";
          return {
            done: Promise.resolve({ exitCode: ok ? 0 : 1 }),
            terminate: () => undefined,
            collected: {
              stdout: { readFrom: () => ({ text: ok ? "DOCX 宿主提取内容" : "" }) },
              stderr: { readFrom: () => ({ text: ok ? "" : "no pdftotext" }) },
            },
          };
        },
      },
    };
    const ctx = {
      logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
      get: (name: string) => services[name],
      on: () => () => undefined,
      effect: (fn: () => unknown) => fn(),
    };
    const handle = await createRuntime(
      ctx,
      {},
      {
        now: () => new Date("2026-12-18T08:00:00.000Z"),
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
        idSeed: "sub",
      },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => tools.get(name)!.execute(args, {}, {});

    const docx = path.join(dir, "manual.docx");
    await fs.writeFile(docx, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const imported = await exec("awiki_import", { path: docx });
    expect(imported.ok).toBe(true);
    expect((imported.data as { outcome: string }).outcome).toBe("imported");
    expect(spawns[0]?.[0]).toBe("pandoc");
    const search = await exec("awiki_search", { query: "宿主提取内容", topK: 3 });
    expect(search.ok).toBe(true);
    expect((search.data as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const pdf = path.join(dir, "paper.pdf");
    await fs.writeFile(pdf, Buffer.from("%PDF-1.7"));
    const failed = await exec("awiki_import", { path: pdf });
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe("AW_IMPORT_UNSUPPORTED");
    expect(failed.text).toContain("提取失败");
    expect(spawns.map((argv) => argv[0])).toEqual(["pandoc", "pdftotext", "pdftotext"]);

    const status = await exec("awiki_status", {});
    const data = status.data as {
      host: { caps: { total: number; missing: string[] } };
    };
    expect(data.host.caps.total).toBe(14);
    expect(data.host.caps.missing).not.toContain("subprocess");
  });

  it("forwards host tool abort signal to subprocess extraction and returns AW_DEGRADED", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-sub-abort-"));
    tempDirs.push(dir);
    const tools = new Map<string, ToolDefinition>();
    let terminated = false;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const services: Record<string, unknown> = {
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool);
          return () => tools.delete(tool.name);
        },
      },
      subprocess: {
        spawn: () => {
          let finish!: (value: { exitCode: number }) => void;
          const done = new Promise<{ exitCode: number }>((resolve) => {
            finish = resolve;
          });
          signalStarted();
          return {
            done,
            terminate: () => {
              terminated = true;
              finish({ exitCode: 1 });
            },
            collected: {
              stdout: { readFrom: () => ({ text: "" }) },
              stderr: { readFrom: () => ({ text: "" }) },
            },
          };
        },
      },
    };
    const ctx = {
      logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
      get: (name: string) => services[name],
      on: () => () => undefined,
      effect: (fn: () => unknown) => fn(),
    };
    const handle = await createRuntime(
      ctx,
      {},
      {
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
      },
    );
    handles.push(handle);
    const pdf = path.join(dir, "cancel.pdf");
    await fs.writeFile(pdf, Buffer.from("%PDF-1.7"));
    const ac = new AbortController();
    const pending = tools.get("awiki_import")!.execute({ path: pdf }, { signal: ac.signal });
    await started;
    ac.abort();
    const result = await pending;
    expect(terminated).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("AW_DEGRADED");
    expect(result.degraded).toBe(true);
    expect(result.text).toContain("提取已取消");
  });
});
