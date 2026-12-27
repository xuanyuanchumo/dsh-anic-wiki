// @vitest-environment jsdom
/**
 * 运维 Hook 并发与竞态回归：切换编译知识库取消在途预览并清空旧概览；
 * 知识包/维护写操作中止慢读、覆盖旧快照、同 tick 防重入。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render, waitFor } from "@testing-library/react";
import { createUiApi } from "../../src/client/api";
import { useOps } from "../../src/client/use-ops";
import type { CompileOverviewDto, CompilePreviewDto, PacksDto } from "../../src/shared/ops-dto";
import type { MaintenanceDto, MaintenanceRunDto } from "../../src/shared/maintenance-dto";

interface PendingCall {
  url: string;
  method: string;
  signal: AbortSignal | undefined;
  resolve: (body: unknown, status?: number) => void;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferredFetcher() {
  const pending: PendingCall[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      pending.push({
        url,
        method: init?.method ?? "GET",
        signal: init?.signal ?? undefined,
        resolve: (body, status = 200) => resolve(jsonResponse(body, status)),
      });
    });
  });
  return { pending, fetcher };
}

const OVERVIEW_GENERAL: CompileOverviewDto = {
  kbId: "general",
  llmEnabled: false,
  documents: [
    { docId: "doc-1", title: "部署手册", kbId: "general", sourceType: "pack", chunkCount: 2 },
  ],
  truncated: false,
  recentProposals: [],
  errorBookOpen: 0,
  degraded: [],
};

const OVERVIEW_PROJECT: CompileOverviewDto = {
  ...OVERVIEW_GENERAL,
  kbId: "project",
  documents: [],
};

const STALE_PREVIEW: CompilePreviewDto = { ok: true, draft: null, errors: [], degraded: [] };

const EMPTY_PACKS: PacksDto = { packs: [], audit: [], degraded: [] };
const NEXT_PACKS: PacksDto = {
  packs: [
    {
      id: "pack.one",
      source: "local-dir",
      configuredEnabled: true,
      enabled: false,
      overridden: true,
      status: "disabled",
      entries: 1,
      imported: 0,
      replaced: 0,
      unchanged: 0,
      failed: 0,
    },
  ],
  audit: [],
  degraded: [],
};

const MAINTENANCE: MaintenanceDto = {
  mode: "local",
  capabilities: { rebuild: true, commit: false, sync: false, backup: true },
  audit: [],
  degraded: [],
};
const RUN_RESULT: MaintenanceRunDto = {
  ok: true,
  action: "rebuild",
  ts: "2026-12-25T00:00:00.000Z",
  durationMs: 5,
  detail: "重建完成",
  maintenance: MAINTENANCE,
};

describe("useOps concurrency guards", () => {
  it("aborts in-flight compile preview and clears stale overview when switching kb", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    let ops: ReturnType<typeof useOps> | null = null;
    function Harness() {
      ops = useOps({ api, aliveRef, tab: "compile", storageReady: false });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => {
      pending[0]!.resolve(OVERVIEW_GENERAL);
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.compileOverview?.kbId).toBe("general"));

    let previewPromise!: Promise<void>;
    act(() => {
      previewPromise = ops!.runCompilePreview({ docId: "doc-1" });
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    const previewCall = pending[1]!;
    expect(previewCall.method).toBe("POST");
    expect(previewCall.url).toContain("/compile/preview");

    act(() => ops!.changeCompileKb("project"));
    expect(previewCall.signal?.aborted).toBe(true);
    expect(ops!.compilePreview).toBeNull();
    expect(ops!.compilePreviewLoading).toBe(false);
    expect(ops!.compileOverview).toBeNull();
    await waitFor(() => expect(pending).toHaveLength(3));
    const overviewCall = pending[2]!;
    expect(overviewCall.method).toBe("GET");
    expect(overviewCall.url).toContain("kb=project");

    await act(async () => {
      previewCall.resolve(STALE_PREVIEW);
      await previewPromise;
      await Promise.resolve();
    });
    expect(ops!.compilePreview).toBeNull();
    await act(async () => {
      overviewCall.resolve(OVERVIEW_PROJECT);
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.compileOverview?.kbId).toBe("project"));
    view.unmount();
  });

  it("cancels stale pack reads, guards same-tick writes and keeps the write snapshot", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    let ops: ReturnType<typeof useOps> | null = null;
    function Harness() {
      ops = useOps({ api, aliveRef, tab: "status", storageReady: true });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    const staleRead = pending[0]!;
    expect(staleRead.url).toContain("/packs");

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = ops!.managePack({ action: "disable", packId: "pack.one" });
      second = ops!.managePack({ action: "enable", packId: "pack.one" });
    });
    expect(staleRead.signal?.aborted).toBe(true);
    expect(ops!.packBusy).toBe("disable:pack.one");
    await waitFor(() => expect(pending).toHaveLength(2));
    const writeCall = pending[1]!;
    expect(writeCall.method).toBe("POST");
    expect(writeCall.url).toContain("/packs");
    expect(ops!.packsLoading).toBe(true);
    expect(pending).toHaveLength(2);

    await act(async () => {
      staleRead.resolve(EMPTY_PACKS);
      await Promise.resolve();
    });
    expect(pending).toHaveLength(2);
    expect(ops!.packs).toBeNull();
    await act(async () => {
      writeCall.resolve(NEXT_PACKS);
      await Promise.all([first, second]);
    });
    await waitFor(() => expect(ops!.packsLoading).toBe(false));
    expect(ops!.packs?.packs[0]?.id).toBe("pack.one");
    expect(ops!.packs?.packs[0]?.enabled).toBe(false);
    expect(ops!.packBusy).toBeNull();
    expect(pending).toHaveLength(2);
    view.unmount();
  });

  it("prevents same-tick maintenance reentry and ignores late stale reads", async () => {
    const { pending, fetcher } = deferredFetcher();
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    const onStorageChanged = vi.fn();
    let ops: ReturnType<typeof useOps> | null = null;
    function Harness() {
      ops = useOps({
        api,
        aliveRef,
        tab: "status",
        storageReady: false,
        maintenanceReady: true,
        onStorageChanged,
      });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(pending).toHaveLength(1));
    const staleRead = pending[0]!;
    expect(staleRead.url).toContain("/maintenance");

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = ops!.runMaintenance("rebuild");
      second = ops!.runMaintenance("backup");
    });
    expect(staleRead.signal?.aborted).toBe(true);
    expect(ops!.maintenanceBusy).toBe("rebuild");
    await waitFor(() => expect(pending).toHaveLength(2));
    const writeCall = pending[1]!;
    expect(writeCall.method).toBe("POST");
    expect(writeCall.url).toContain("/maintenance");
    expect(ops!.maintenanceLoading).toBe(true);
    expect(pending).toHaveLength(2);

    await act(async () => {
      staleRead.resolve(MAINTENANCE);
      await Promise.resolve();
    });
    expect(pending).toHaveLength(2);
    expect(ops!.maintenance).toBeNull();
    await act(async () => {
      writeCall.resolve(RUN_RESULT);
      await Promise.all([first, second]);
    });
    await waitFor(() => expect(ops!.maintenanceLoading).toBe(false));
    expect(ops!.maintenanceResult?.action).toBe("rebuild");
    expect(ops!.maintenanceBusy).toBeNull();
    expect(onStorageChanged).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(2);
    view.unmount();
  });
});
