/**
 * 内置向量 lane 运行期闭环：开启 evidence.vector.enabled → 真实宿主 runtime 装配本地哈希 embedding lane
 * → hybrid 检索 RRF 融合命中 → 持久化向量缓存落盘 → 不再标记 degraded:vector；
 * 同时确认 NoneVectorLane 注入时仍显式降级（保持既有语义）。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRuntime } from "../../src/host/runtime";
import { NoneVectorLane } from "../../src/adapters/none-vector-lane";
import { handles, makeFakeCtx, makeTemp, resetRuntimeHarness } from "./runtime-helpers";

afterEach(resetRuntimeHarness);

describe("vector lane runtime flow", () => {
  it("wires the builtin local-hash lane, fuses hybrid hits and persists vector cache", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { recall: { enabled: true, deadlineMs: 300 }, evidence: { vector: { enabled: true } } },
      { now: () => new Date("2026-12-27T08:00:00.000Z"), env, cwd: dir, idSeed: "vec" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown = {}) => {
      const tool = state.tools.get(name);
      expect(tool, `tool ${name}`).toBeDefined();
      return tool!.execute(args, {}, {});
    };
    const docA = path.join(dir, "vector.md");
    const docB = path.join(dir, "garden.md");
    await fs.writeFile(
      docA,
      "# 向量检索\n\n本地哈希向量检索与词法召回通过 RRF 融合，无需网络模型与密钥。\n",
      "utf8",
    );
    await fs.writeFile(docB, "# 周末\n\n去公园浇花散步，享受阳光与微风。\n", "utf8");
    const impA = await exec("awiki_import", { path: docA });
    const impB = await exec("awiki_import", { path: docB });
    expect(impA.ok).toBe(true);
    expect(impB.ok).toBe(true);
    const idA = (impA.data as { docId: string }).docId;

    const search = await exec("awiki_search", {
      query: "本地哈希向量检索 RRF 融合",
      mode: "hybrid",
      topK: 5,
    });
    expect(search.ok).toBe(true);
    const searchData = search.data as {
      items: Array<{ docId: string; chunkId: number }>;
      degradedReasons: string[];
    };
    expect(searchData.degradedReasons).not.toContain("vector");
    expect(searchData.items[0]?.docId).toBe(idA);

    const status = await exec("awiki_status", {});
    const statusData = status.data as {
      degraded?: string[];
      storage?: { vectorCache?: { entries: number; models: number } };
    };
    expect(statusData.degraded ?? []).not.toContain("vector");
    expect((statusData.storage?.vectorCache?.entries ?? 0) > 0).toBe(true);

    // 二次 hybrid 检索走内存/持久化缓存，结果稳定。
    const again = await exec("awiki_search", {
      query: "本地哈希向量检索 RRF 融合",
      mode: "hybrid",
      topK: 5,
    });
    expect((again.data as { items: Array<{ docId: string }> }).items[0]?.docId).toBe(idA);
  }, 60_000);

  it("still degrades explicitly when an injected lane reports none", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { evidence: { vector: { enabled: true } } },
      {
        now: () => new Date("2026-12-27T08:00:00.000Z"),
        env,
        cwd: dir,
        idSeed: "vecnone",
        vectorLane: new NoneVectorLane("no_embedding_provider"),
      },
    );
    handles.push(handle);
    const tool = state.tools.get("awiki_status");
    const res = await tool!.execute({}, {}, {});
    expect(res.ok).toBe(true);
    expect((res.data as { degraded?: string[] }).degraded ?? []).toContain("vector");
  }, 60_000);
});
