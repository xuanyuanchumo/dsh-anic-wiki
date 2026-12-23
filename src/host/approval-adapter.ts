/**
 * 审批适配器：只包装、不判决（政策由宿主 ApprovalService 决定）。
 * 职责：对提案提交审批并归一化结果为 approved/denied/unavailable。
 * 边界：绝不绕过审批直接写入；服务缺失或形态未知一律 unavailable。
 * 失败模式：服务调用抛错/超时/无法识别返回 unavailable，提案保留 pending。
 * 质量属性：SEC-04、COMPAT-02、REL-03。
 */
import { getService, type HostLogger } from "./ctx-get";

export type ApprovalOutcome = "approved" | "denied" | "unavailable";

export interface ApprovalRequest {
  proposalId: string;
  title: string;
  targetPageId: string;
  operation: "create" | "update" | "append";
  origin: string;
  summary: string;
}

export interface ApprovalPort {
  request(req: ApprovalRequest, hostExec?: unknown): Promise<ApprovalOutcome>;
  available(): boolean;
}

export interface DshApprovalRequest extends ApprovalRequest {
  agent?: unknown;
  toolName?: string;
  callId?: string;
  reason?: string;
  displayReason?: string;
  signal?: AbortSignal;
}

export function normalizeApproval(raw: unknown): ApprovalOutcome {
  if (raw === true) return "approved";
  if (raw === false) return "denied";
  if (typeof raw === "string") {
    const v = raw.toLowerCase();
    if (
      v === "approved" ||
      v === "approve" ||
      v === "allow" ||
      v === "allowed" ||
      v === "allowed-once" ||
      v === "allowed_once" ||
      v === "yes"
    )
      return "approved";
    if (
      v === "denied" ||
      v === "deny" ||
      v === "reject" ||
      v === "rejected" ||
      v === "no" ||
      // 宿主闭合词表含 'cancelled'：用户主动取消属"拒绝本次写入"，
      // 归 unavailable 会把主动取消误报成"审批服务不可用"，提案永久 pending。ANIC-69 修正。
      v === "cancelled" ||
      v === "canceled"
    )
      return "denied";
    return "unavailable";
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of ["decision", "outcome", "result", "status", "approved"]) {
      if (key in obj) return normalizeApproval(obj[key]);
    }
  }
  return "unavailable";
}

export class ApprovalAdapter implements ApprovalPort {
  constructor(
    private readonly ctx: unknown,
    private readonly logger?: HostLogger,
  ) {}

  private service(): any {
    const svc = getService(this.ctx, "approval");
    if (!svc) return null;
    if (
      typeof svc.request === "function" ||
      typeof svc.ask === "function" ||
      typeof svc.approve === "function"
    )
      return svc;
    return null;
  }

  available(): boolean {
    return this.service() !== null;
  }

  async request(req: ApprovalRequest, hostExec?: unknown): Promise<ApprovalOutcome> {
    const svc = this.service();
    if (!svc) return "unavailable";
    const fn = svc.request ?? svc.ask ?? svc.approve;
    // DSH ApprovalService 指纹：只用**公开**方法判定。
    // 旧实现依赖 private effectivePolicy（运行时属性存在才成立），宿主改名即静默退化为裸 req 载荷，
    // 导致真实 Agent 上拿不到 agent → 恒 unavailable。改用公开 setPolicy + request 组合。
    const isDshService = typeof svc.setPolicy === "function" && typeof svc.request === "function";
    let payload: unknown = req;
    if (isDshService) {
      // 真实 DSH ApprovalService.request(req) 需要活的 agent 与会话内打开的 turn；
      // 后台任务/命令无工具执行上下文，保持待审而不是伪造成一次提问。
      const exec =
        hostExec && typeof hostExec === "object"
          ? (hostExec as Record<string, unknown>)
          : undefined;
      const agent = exec?.agent;
      if (!agent) return "unavailable";
      const toolName =
        typeof exec?.name === "string" && exec.name.length > 0 ? exec.name : "anic_wiki_proposal";
      const callId =
        typeof exec?.callId === "string" && exec.callId.length > 0 ? exec.callId : undefined;
      const reason = `提交 anic-wiki 提案 ${req.proposalId}：${req.operation} ${req.targetPageId}（${req.title}）`;
      const signal =
        exec?.signal && typeof exec.signal === "object" ? (exec.signal as AbortSignal) : undefined;
      payload = {
        ...req,
        agent,
        toolName,
        ...(callId ? { callId } : {}),
        reason,
        displayReason: reason,
        ...(signal ? { signal } : {}),
      } satisfies DshApprovalRequest;
    }
    try {
      const res = await fn.call(svc, payload);
      return normalizeApproval(res);
    } catch (err) {
      this.logger?.warn?.(
        `anic-wiki: 审批服务不可用，保留待审提案 ${req.proposalId}：${err instanceof Error ? err.message : String(err)}`,
      );
      return "unavailable";
    }
  }
}
