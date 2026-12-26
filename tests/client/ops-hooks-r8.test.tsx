// @vitest-environment jsdom
/**
 * 第八轮编译预览 Hook 回归：新预览开始/失败不得继续展示旧成功结果；
 * 调用方显式传入的 kb 优先于 Hook 当前知识库选择。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render, waitFor } from "@testing-library/react";
import { createUiApi } from "../../src/client/api";
import { useCompileOps } from "../../src/client/use-compile-ops";
import type { CompileOverviewDto, CompilePreviewDto } from "../../src/shared/ops-dto";

interface PendingCall {
  url: string;
  method: string;
  body: unknown;
  resolve: (body: unknown, status?: number) => void;
}

function deferredFetcher() {
  const pending: PendingCall[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      let parsed: unknown;
      try {
        parsed = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      } catch {
        parsed = init?.body;
      }
      pending.push({
        url,
        method: init?.method ?? "GET",
        body: parsed,
        resolve: (body, status = 200) =>
          resolve(
            new Response(JSON.stringify(body), {
              status,
              headers: { "content-type": "application/json" },
            }),
          ),
      });
    });
  });
  return { pending, fetcher };
}

const OVERVIEW: CompileOverviewDto = {
  kbId: "general",
  llmEnabled: false,
  documents: [
    { docId: "doc-1", title: "文档", kbId: "general", sourceType: "pack", chunkCount: 1 },
  ],
  truncated: false,
  recentProposals: [],
  errorBookOpen: 0,
  degraded: [],
};
const PREVIEW: CompilePreviewDto = { ok: true, draft: null, errors: [], degraded: [] };

describe("useCompileOps preview race and scope (round 8)", () => {
  it("clears the previous preview when a new preview starts and on failure", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    let ops: ReturnType<typeof useCompileOps> | null = null;
    function Harness() {
      ops = useCompileOps({ api, aliveRef, tab: "compile" });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => {
      pending[0]!.resolve(OVERVIEW);
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.compileOverview?.kbId).toBe("general"));

    let first!: Promise<void>;
    act(() => {
      first = ops!.runCompilePreview({ docId: "doc-1" });
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[1]!.resolve(PREVIEW);
      await first;
    });
    await waitFor(() => expect(ops?.compilePreview).toEqual(PREVIEW));

    let second!: Promise<void>;
    act(() => {
      second = ops!.runCompilePreview({ docId: "doc-1", chunkIds: [1] });
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    // 新请求在途时不得继续展示旧预览。
    expect(ops!.compilePreview).toBeNull();
    expect(ops!.compilePreviewLoading).toBe(true);
    await act(async () => {
      pending[2]!.resolve({ error: "bad_request", message: "参数无效" }, 400);
      await second;
    });
    await waitFor(() => expect(ops?.compilePreviewLoading).toBe(false));
    expect(ops!.compilePreview).toBeNull();
    expect(ops!.compilePreviewErr?.code).toBe("AW_BAD_REQUEST");
    view.unmount();
  });

  it("preserves an explicit input.kb instead of overwriting it with the hook selection", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    let ops: ReturnType<typeof useCompileOps> | null = null;
    function Harness() {
      ops = useCompileOps({ api, aliveRef, tab: "compile" });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => {
      pending[0]!.resolve(OVERVIEW);
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.compileOverview).not.toBeNull());

    act(() => ops!.changeCompileKb("project"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[1]!.resolve({ ...OVERVIEW, kbId: "project", documents: [] });
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.compileOverview?.kbId).toBe("project"));
    expect(ops!.compileKb).toBe("project");

    let call!: Promise<void>;
    act(() => {
      call = ops!.runCompilePreview({ summary: "显式指定 general", kb: "general" });
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2]!.method).toBe("POST");
    expect((pending[2]!.body as { kb?: string }).kb).toBe("general");
    await act(async () => {
      pending[2]!.resolve(PREVIEW);
      await call;
    });
    view.unmount();
  });
});
