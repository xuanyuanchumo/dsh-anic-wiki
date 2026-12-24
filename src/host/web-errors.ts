/**
 * Web 路由错误码映射：ConsoleError / DomainError 到 HTTP 状态与稳定 error code。
 * 边界：不返回堆栈、路径或 provider 原始错误文本。
 */
export function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(code) ? code : "unavailable";
}

export const KNOWN_ERROR_STATUS: Readonly<Record<string, number>> = {
  unknown_kb: 400,
  invalid_page_id: 400,
  invalid_doc_id: 400,
  invalid_chunk_id: 400,
  page_not_found: 404,
  document_not_found: 404,
  chunk_not_found: 404,
  kb_in_use: 400,
  invalid_patch: 400,
  bad_request: 400,
  invalid_body: 400,
  invalid_json: 400,
  empty_body: 400,
  empty_patch: 400,
  settings_rejected: 400,
  settings_readonly: 403,
  settings_conflict: 409,
  model_unknown: 400,
  model_switch_unavailable: 503,
  model_unavailable: 503,
  settings_unavailable: 503,
  feedback_unavailable: 503,
  health_unavailable: 503,
  llm_unavailable: 503,
  llm_timeout: 504,
  llm_failed: 502,
  invalid_proposal_id: 400,
  proposal_corrupt: 400,
  proposal_not_found: 404,
  invalid_pack_action: 400,
  invalid_maintenance_action: 400,
  pack_not_found: 404,
  pack_disabled: 400,
  maintenance_unavailable: 503,
  ops_unavailable: 503,
  packs_unavailable: 503,
  compile_unavailable: 503,
};

export function mapErrorStatus(err: unknown): number {
  const code = errorCode(err);
  const mapped = KNOWN_ERROR_STATUS[code];
  if (mapped !== undefined) return mapped;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) {
    return status;
  }
  if (code === "AW_BAD_REQUEST") return 400;
  if (code === "AW_NOT_FOUND") return 404;
  return 503;
}
