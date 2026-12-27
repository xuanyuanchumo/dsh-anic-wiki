/**
 * 提案重放集成测试（FR-66）：真实 DSH ApprovalService 指纹下后台捕获保持 pending，
 * awiki_proposal 列表/重放经宿主审批提交，并覆盖幂等、拒绝、过期、记录校验与乐观锁冲突。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import { buildDailyProposal } from "../../src/engines/capture-queue";
import type { ProposalRecord, QueueItem } from "../../src/contracts/ports";
import type { ToolDefinition } from "../../src/tools/types";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-proposal-"));
  tempDirs.push(dir);
  return dir;
}

interface ApprovalFake {
  decision: "approved" | "denied" | "cancelled";
  calls: Array<Record<string, unknown>>;
}

function makeFakeCtx(approval: ApprovalFake) {
  const tools = new Map<string, ToolDefinition>();
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: {
      setPolicy: () => undefined,
      request: async (payload: Record<string, unknown>) => {
        approval.calls.push(payload);
        // 对齐真实 DSH ApprovalService：缺少活 agent 时无法发起审批。
        if (!payload.agent) return "unavailable";
        return approval.decision;
      },
    },
    systemPrompt: {
      context: () => () => undefined,
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools };
}

function captureItem(key: string, turn: number): QueueItem {
  return {
    key,
    sessionHash: "session-hash",
    turn,
    seq: 0,
    state: "pending",
    attempts: 0,
    reason: "capture",
    enqueuedAt: "2026-12-24T00:00:00.000Z",
    kbId: "general",
    userText: "我们决定采用分层设计并记录这个架构结论。",
    assistantText: "已记录：采用分层设计。",
  };
}

function createRecord(proposalId: string, targetPageId: string, title: string): ProposalRecord {
  return {
    proposalId,
    kind: "page",
    targetPageId,
    baseSha256: null,
    kbId: "general",
    patch: {
      operation: "create",
      kbId: "general",
      title,
      type: "concept",
      aliases: [],
      tags: ["test"],
      summary: "提案重放测试",
      body: `## ${title}\n\n正文内容\n`,
      sources: [],
    },
    sources: [],
    summary: "提案重放测试",
    origin: "memory_save",
    originRef: `test:${proposalId}`,
    status: "pending",
    createdAt: "2026-12-24T08:00:00.000Z",
    expiresAt: "2026-12-31T08:00:00.000Z",
  };
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("awiki_proposal replay integration", () => {
  it("lists background pending proposals, replays via host approval, and stays idempotent", async () => {
    const dir = await makeTemp();
    let current = new Date("2026-12-24T08:00:00.000Z");
    const approval: ApprovalFake = { decision: "approved", calls: [] };
    const { ctx, tools } = makeFakeCtx(approval);
    const handle = await createRuntime(
      ctx,
      { observability: { enabled: false }, ui: { enabled: false } },
      {
        now: () => current,
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
        idSeed: "proposal-replay",
      },
    );
    handles.push(handle);
    const { runtime } = handle;
    const call = async (args: unknown, exec?: unknown) =>
      tools.get("awiki_proposal")!.execute(args, exec ?? {}, {});

    // 后台捕获（无工具 exec）触发发布：宿主审批返回 unavailable，保持 pending。
    const background = buildDailyProposal(captureItem("cap-1", 1), current, null);
    await runtime.proposals.save(background);
    const bgPub = await runtime.publishProposal(background);
    expect(bgPub.status).toBe("pending");
    expect(await runtime.wiki.getPage(background.targetPageId)).toBeUndefined();

    const listed = await call({});
    expect(listed.ok).toBe(true);
    expect(listed.data).toMatchObject({ total: 1, truncated: false });
    expect((listed.data as { items: Array<Record<string, unknown>> }).items[0]).toMatchObject({
      proposalId: background.proposalId,
      targetPageId: background.targetPageId,
      title: "Daily 2026-12-24",
      operation: "create",
      origin: "capture",
      expired: false,
    });

    // 列表只展示通过白名单校验的 pending 提案；损坏字段/ID 不一致文件被隔离。
    const corruptListFile = path.join(runtime.proposals.dir, "p-corrupt-list01.json");
    await fs.writeFile(
      corruptListFile,
      JSON.stringify({ proposalId: "p-corrupt-list01", status: "pending" }),
      "utf8",
    );
    const mismatchListFile = path.join(runtime.proposals.dir, "p-mismatch-list01.json");
    await fs.writeFile(
      mismatchListFile,
      JSON.stringify({ ...background, proposalId: "p-other-list01", status: "pending" }),
      "utf8",
    );
    const listedClean = await call({});
    expect(listedClean.data).toMatchObject({ total: 1, truncated: false });
    expect(
      (listedClean.data as { items: Array<Record<string, unknown>> }).items.map(
        (item) => item.proposalId,
      ),
    ).toEqual([background.proposalId]);
    await fs.rm(corruptListFile, { force: true });
    await fs.rm(mismatchListFile, { force: true });

    // 无 exec.agent 时仍不能绕过真实宿主审批。
    const beforeCalls = approval.calls.length;
    const noAgent = await call({ proposalId: background.proposalId });
    expect(noAgent.ok).toBe(false);
    expect(noAgent.code).toBe("NOT_APPROVED");
    expect((noAgent.data as { status: string }).status).toBe("pending");
    // 适配器在缺少活 agent 时不伪造成一次宿主审批请求，提案维持 pending。
    expect(approval.calls.length).toBe(beforeCalls);
    expect(await runtime.wiki.getPage(background.targetPageId)).toBeUndefined();

    // 带活 agent 重放：经宿主审批提交，写入页面。
    const agentExec = { agent: { id: "agent-1" }, name: "awiki_proposal" };
    const committed = await call({ proposalId: background.proposalId }, agentExec);
    expect(committed.ok).toBe(true);
    expect(committed.data).toMatchObject({
      proposalId: background.proposalId,
      status: "committed",
      committed: true,
    });
    expect((committed.data as { sha256?: string }).sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(approval.calls.at(-1)?.agent).toEqual(agentExec.agent);
    const page = await runtime.wiki.getPage(background.targetPageId);
    expect(page?.body).toContain("我们决定采用分层设计");

    // 第二次重放幂等：不再次请求审批、不改写页面。
    const callsAfterCommit = approval.calls.length;
    const idempotent = await call({ proposalId: background.proposalId }, agentExec);
    expect(idempotent.ok).toBe(true);
    expect(idempotent.data).toMatchObject({
      proposalId: background.proposalId,
      status: "committed",
      committed: true,
      deduplicated: true,
    });
    expect(approval.calls.length).toBe(callsAfterCommit);
    expect((await runtime.wiki.getPage(background.targetPageId))?.sha256).toBe(page?.sha256);
  }, 30_000);

  it("handles denial, expiry, corrupt records and optimistic lock conflicts", async () => {
    const dir = await makeTemp();
    let current = new Date("2026-12-24T08:00:00.000Z");
    const approval: ApprovalFake = { decision: "denied", calls: [] };
    const { ctx, tools } = makeFakeCtx(approval);
    const handle = await createRuntime(
      ctx,
      { observability: { enabled: false }, ui: { enabled: false } },
      {
        now: () => current,
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
        idSeed: "proposal-edge",
      },
    );
    handles.push(handle);
    const { runtime } = handle;
    const call = async (args: unknown, exec?: unknown) =>
      tools.get("awiki_proposal")!.execute(args, exec ?? {}, {});
    const agentExec = { agent: { id: "agent-1" } };

    // 拒绝：状态回写 denied、不写页面、再次调用不再请求审批。
    const denied = buildDailyProposal(captureItem("cap-deny", 1), current, null);
    await runtime.proposals.save(denied);
    const deniedRes = await call({ proposalId: denied.proposalId }, agentExec);
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.code).toBe("NOT_APPROVED");
    expect((deniedRes.data as { status: string }).status).toBe("denied");
    expect(await runtime.wiki.getPage(denied.targetPageId)).toBeUndefined();
    expect((await runtime.proposals.get(denied.proposalId))?.status).toBe("denied");
    const callsAfterDenied = approval.calls.length;
    const deniedAgain = await call({ proposalId: denied.proposalId }, agentExec);
    expect(deniedAgain.ok).toBe(false);
    expect(approval.calls.length).toBe(callsAfterDenied);

    // 过期：pending 但 expiresAt 已过，标记 expired 且不写页面。
    current = new Date("2026-12-25T08:00:00.000Z");
    const expiring = buildDailyProposal(captureItem("cap-expire", 2), current, null);
    await runtime.proposals.save(expiring);
    current = new Date("2027-01-02T08:00:00.000Z");
    const expiredRes = await call({ proposalId: expiring.proposalId }, agentExec);
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.code).toBe("NOT_APPROVED");
    expect((expiredRes.data as { status: string }).status).toBe("expired");
    expect((await runtime.proposals.get(expiring.proposalId))?.status).toBe("expired");
    expect(await runtime.wiki.getPage(expiring.targetPageId)).toBeUndefined();

    // 非法 ID、缺失、损坏记录。
    const badId = await call({ proposalId: "../escape" });
    expect(badId.ok).toBe(false);
    expect(badId.code).toBe("AW_BAD_REQUEST");
    const missing = await call({ proposalId: "p-missing-0001" });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("AW_NOT_FOUND");
    const badFile = path.join(runtime.proposals.dir, "p-corrupt-0001.json");
    await fs.mkdir(runtime.proposals.dir, { recursive: true });
    await fs.writeFile(badFile, JSON.stringify({ proposalId: "p-corrupt-0001" }), "utf8");
    const corrupt = await call({ proposalId: "p-corrupt-0001" }, agentExec);
    expect(corrupt.ok).toBe(false);
    expect(corrupt.code).toBe("AW_STORE_CORRUPT");

    // 乐观锁冲突：已有页面与新建提案冲突，审批已通过但提交失败，提案保持 pending。
    current = new Date("2026-12-26T08:00:00.000Z");
    approval.decision = "approved";
    const winner = createRecord("p-lock-winner-0001", "concept-lock", "Lock Winner");
    await runtime.proposals.save(winner);
    const won = await call({ proposalId: winner.proposalId }, agentExec);
    expect(won.ok).toBe(true);
    const loser = createRecord("p-lock-loser-0001", "concept-lock", "Lock Loser");
    await runtime.proposals.save(loser);
    const conflict = await call({ proposalId: loser.proposalId }, agentExec);
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe("AW_WRITE_CONFLICT");
    expect((await runtime.proposals.get(loser.proposalId))?.status).toBe("pending");
    expect((await runtime.wiki.getPage("concept-lock"))?.title).toBe("Lock Winner");
  }, 30_000);
});
