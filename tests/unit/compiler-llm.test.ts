/**
 * 编译器 LLM 增强单测：配置门控、事实引用保留、可选审稿建议进 Error Book、失败回退确定性。
 */
import { describe, expect, it } from "vite-plus/test";
import { CompilerEngine } from "../../src/engines/compiler";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { ErrorBookStore } from "../../src/stores/errorbook-store";
import type {
  CompileLlmEnhanceResult,
  CompileLlmRequest,
  DraftLlmValidateResult,
  DraftLlmValidationRequest,
  LlmEnhancer,
  PageRecord,
  ProposalRecord,
} from "../../src/contracts/ports";
import type { ProposalStore } from "../../src/stores/proposal-store";

const NOW = new Date("2026-12-18T08:00:00.000Z");
const DOC_ID = "a".repeat(16);

function makePage(pageId: string, summary: string): PageRecord {
  return {
    pageId,
    title: pageId,
    type: "concept",
    aliases: [],
    tags: [],
    summary,
    body: "## Key Facts\n\n- 既有事实\n",
    sources: [`${DOC_ID}#9`],
    updated: NOW.toISOString(),
    contentHash: "h",
    sha256: "sha",
  };
}

interface HarnessOptions {
  available?: boolean;
  enhance?: (req: CompileLlmRequest) => ReturnType<LlmEnhancer["enhanceCompile"]>;
  validate?: (req: DraftLlmValidationRequest) => ReturnType<LlmEnhancer["validateDraft"]>;
  llmEnabled?: boolean | (() => boolean);
}

function setup(options: HarnessOptions = {}) {
  const saved: ProposalRecord[] = [];
  const proposals = {
    save: async (p: ProposalRecord) => {
      saved.push(p);
    },
  } as unknown as ProposalStore;
  const wiki = new MemoryWikiStore([makePage("other-page", "关联页面摘要")]);
  const errorBook = new ErrorBookStore();
  const enhanceCalls: CompileLlmRequest[] = [];
  const validateCalls: DraftLlmValidationRequest[] = [];
  const llm: LlmEnhancer = {
    available: options.available ?? true,
    enhanceCompile: async (req) => {
      enhanceCalls.push(req);
      return options.enhance
        ? options.enhance(req)
        : {
            ok: true,
            value: { summary: "LLM 摘要", facts: ["LLM 事实 A", "LLM 事实 B"] },
            provider: "fake-provider",
            model: "fake-model",
          };
    },
    validateDraft: async (req) => {
      validateCalls.push(req);
      return options.validate
        ? options.validate(req)
        : {
            ok: true,
            suggestions: [
              { errorType: "llm_content", detail: "事实缺少来源" },
              { errorType: "llm_consistency", detail: "与 other-page 矛盾" },
              { errorType: "llm_content", detail: "事实缺少来源" },
            ],
            provider: "fake-provider",
            model: "fake-model",
          };
    },
  };
  let n = 0;
  const compiler = new CompilerEngine({
    wiki,
    proposals,
    errorBook,
    now: () => NOW,
    idFactory: (p) => `${p}-${++n}`,
    llm,
    llmEnabled: options.llmEnabled ?? true,
  });
  const input = {
    summary: "原始摘要",
    targetPageId: "llm-page",
    title: "LLM 页面",
    relatedPageIds: ["other-page", "missing-page"],
    evidence: [
      { docId: DOC_ID, chunkId: 0, content: "  原始  事实一  " },
      { docId: DOC_ID, chunkId: 1, content: "原始事实二" },
    ],
    useLlm: true,
  };
  return { compiler, input, enhanceCalls, validateCalls, saved, errorBook };
}

describe("compiler llm enhancement", () => {
  it("applies summary/facts while preserving evidence refs and records review suggestions", async () => {
    const h = setup();
    const res = await h.compiler.compile(h.input);
    expect(res.ok).toBe(true);
    expect(res.degraded).toBeUndefined();
    expect(res.proposal?.patch.summary).toBe("LLM 摘要");
    expect(res.proposal?.patch.body).toContain("- LLM 事实 A [kb:aaaaaaaaaaaaaaaa#0]");
    expect(res.proposal?.patch.body).toContain("- LLM 事实 B [kb:aaaaaaaaaaaaaaaa#1]");
    expect(res.proposal?.sources).toEqual([`${DOC_ID}#0`, `${DOC_ID}#1`]);

    expect(h.enhanceCalls).toHaveLength(1);
    expect(h.enhanceCalls[0]).toEqual({
      title: "LLM 页面",
      summary: "原始摘要",
      facts: ["原始 事实一", "原始事实二"],
      sources: [`${DOC_ID}#0`, `${DOC_ID}#1`],
      relatedPageIds: ["other-page"],
    });
    expect(h.validateCalls).toHaveLength(1);
    expect(h.validateCalls[0]?.relatedPages).toEqual([
      { pageId: "other-page", summary: "关联页面摘要" },
    ]);
    expect(h.validateCalls[0]?.body).toContain("- LLM 事实 A [kb:aaaaaaaaaaaaaaaa#0]");
    expect(h.validateCalls[0]?.relatedPages).toEqual([
      { pageId: "other-page", summary: "关联页面摘要" },
    ]);

    // 去重后的两类建议进入 Error Book，不阻断确定性通过
    expect(res.llmSuggestions).toEqual([
      { errorType: "llm_content", detail: "事实缺少来源" },
      { errorType: "llm_consistency", detail: "与 other-page 矛盾" },
    ]);
    expect(h.errorBook.openCount()).toBe(2);
    expect(
      h.errorBook
        .open()
        .map((e) => e.errorType)
        .sort(),
    ).toEqual(["llm_consistency", "llm_content"]);
    expect(h.saved).toHaveLength(1);
  });

  it("respects config gate and per-call useLlm switch", async () => {
    const disabledConfig = setup({ llmEnabled: false });
    const res = await disabledConfig.compiler.compile(disabledConfig.input);
    expect(res.ok).toBe(true);
    expect(res.degraded).toBe(true);
    expect(res.llmReason).toBe("llm_disabled");
    expect(res.proposal?.patch.summary).toBe("原始摘要");
    expect(res.proposal?.patch.body).toContain("原始 事实一");
    expect(disabledConfig.enhanceCalls).toHaveLength(0);
    expect(disabledConfig.validateCalls).toHaveLength(0);

    const disabledCall = setup();
    const res2 = await disabledCall.compiler.compile({ ...disabledCall.input, useLlm: false });
    expect(res2.ok).toBe(true);
    expect(disabledCall.enhanceCalls).toHaveLength(0);
    expect(disabledCall.validateCalls).toHaveLength(0);
    expect(res2.proposal?.patch.summary).toBe("原始摘要");
  });

  it("falls back deterministically with degraded when llm is unavailable or enhancement fails", async () => {
    const unavailable = setup({ available: false });
    const res1 = await unavailable.compiler.compile(unavailable.input);
    expect(res1.ok).toBe(true);
    expect(res1.degraded).toBe(true);
    expect(res1.llmReason).toBe("llm_unavailable");
    expect(res1.proposal?.patch.body).toContain("原始 事实一");
    expect(unavailable.enhanceCalls).toHaveLength(0);
    expect(unavailable.validateCalls).toHaveLength(0);

    const failed = setup({
      enhance: async (): Promise<CompileLlmEnhanceResult> => ({
        ok: false,
        reason: "stream_error:boom",
      }),
    });
    const res2 = await failed.compiler.compile(failed.input);
    expect(res2.ok).toBe(true);
    expect(res2.degraded).toBe(true);
    expect(res2.llmReason).toBe("stream_error:boom");
    expect(res2.proposal?.patch.summary).toBe("原始摘要");
    expect(res2.proposal?.patch.body).toContain("原始 事实一 [kb:aaaaaaaaaaaaaaaa#0]");
    expect(failed.validateCalls).toHaveLength(0);
  });

  it("rejects mismatched fact arrays and treats validation failures as degraded only", async () => {
    const mismatch = setup({
      enhance: async (): Promise<CompileLlmEnhanceResult> => ({
        ok: true,
        value: { facts: ["只给一条"] },
        provider: "p",
        model: "m",
      }),
    });
    const res1 = await mismatch.compiler.compile(mismatch.input);
    expect(res1.ok).toBe(true);
    expect(res1.degraded).toBe(true);
    expect(res1.llmReason).toBe("facts_shape_mismatch");
    expect(res1.proposal?.patch.body).toContain("原始 事实一");
    expect(res1.proposal?.patch.body).not.toContain("只给一条");
    expect(mismatch.validateCalls).toHaveLength(0);

    const badReview = setup({
      validate: async (): Promise<DraftLlmValidateResult> => ({ ok: false, reason: "timeout" }),
    });
    const res2 = await badReview.compiler.compile(badReview.input);
    expect(res2.ok).toBe(true);
    expect(res2.degraded).toBe(true);
    expect(res2.llmReason).toBe("timeout");
    expect(res2.proposal?.patch.summary).toBe("LLM 摘要");
    expect(res2.llmSuggestions).toBeUndefined();
    expect(badReview.errorBook.openCount()).toBe(0);
  });

  it("keeps deterministic validation errors as failures even with LLM enabled", async () => {
    const h = setup({
      enhance: async (): Promise<CompileLlmEnhanceResult> => ({
        ok: true,
        value: { summary: "LLM 摘要" },
        provider: "p",
        model: "m",
      }),
    });
    const res = await h.compiler.compile({
      summary: "无来源页面",
      targetPageId: "Bad ID!",
      useLlm: true,
    });
    expect(res.ok).toBe(false);
    expect(res.degraded).toBeUndefined();
    expect(res.llmReason).toBeUndefined();
    expect(res.validation.errors.some((e) => e.errorType === "malformed_ref")).toBe(true);
    expect(h.enhanceCalls).toHaveLength(1);
    expect(h.validateCalls).toHaveLength(0);
  });

  it("reads llmEnabled function gate on every compile for volatile live updates", async () => {
    let enabled = false;
    const h = setup({ llmEnabled: () => enabled });
    const first = await h.compiler.compile(h.input);
    expect(first.degraded).toBe(true);
    expect(first.llmReason).toBe("llm_disabled");
    expect(first.proposal?.patch.summary).toBe("原始摘要");
    expect(h.enhanceCalls).toHaveLength(0);
    enabled = true;
    const second = await h.compiler.compile(h.input);
    expect(second.degraded).toBeUndefined();
    expect(second.proposal?.patch.summary).toBe("LLM 摘要");
    expect(h.enhanceCalls).toHaveLength(1);
  });
});
