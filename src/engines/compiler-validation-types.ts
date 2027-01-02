/**
 * 页面校验公共类型与适用性/有效期校验辅助：ValidationIssue、PageDraftInput、ValidateOptions。
 * 边界：纯类型与确定性校验辅助；不写 Vault、不调用 LLM、不访问宿主。
 * 质量属性：FR-13/15/16、REL-04、SEC-06、MNT-01。
 */
import type { PageRecord } from "../contracts/ports";
import { errorIdOf } from "../stores/errorbook-store";
import {
  normalizeIsoTimestamp,
  validateAppliesTo,
  type ApplicabilityFields,
} from "../shared/applicability";

export const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export interface ValidationIssue {
  errorType:
    | "incomplete_page"
    | "dangling_link"
    | "malformed_ref"
    | "unseen_overwrite"
    | "index_inconsistent"
    | "stale_source";
  pageId: string;
  detail: string;
  errorId: string;
}

export interface PageDraftInput {
  pageId: string;
  title: string;
  type: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  summary?: string;
  body: string;
  sources: string[];
  kbId?: string;
  appliesTo?: PageRecord["appliesTo"];
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}

export interface ValidateOptions {
  allPageIds?: string[];
  indexContent?: string;
  currentSha256?: string | null;
  baseSha256?: string | null;
  /** 更新目标页面已有来源；提案 sources 必须全部覆盖，否则报 unseen_overwrite。 */
  existingSources?: string[];
  checkSource?: (
    docId: string,
    chunkId: number,
    expectedHash?: string,
  ) => Promise<boolean> | boolean;
}

export function issue(
  errorType: ValidationIssue["errorType"],
  pageId: string,
  detail: string,
): ValidationIssue {
  return { errorType, pageId, detail, errorId: errorIdOf(errorType, pageId, detail) };
}

export { issue as makeValidationIssue };

export function toApplicabilityFields(src: {
  appliesTo?: unknown;
  validFrom?: unknown;
  validUntil?: unknown;
  supersededBy?: unknown;
  archived?: unknown;
}): ApplicabilityFields {
  const out: ApplicabilityFields = {};
  if (src.appliesTo !== undefined)
    out.appliesTo = src.appliesTo as NonNullable<PageRecord["appliesTo"]>;
  if (src.validFrom !== undefined) out.validFrom = src.validFrom as string;
  if (src.validUntil !== undefined) out.validUntil = src.validUntil as string;
  if (src.supersededBy !== undefined) out.supersededBy = src.supersededBy as string;
  if (src.archived !== undefined) out.archived = src.archived as boolean;
  return out;
}

export function validateApplicabilityFields(
  fields: ApplicabilityFields,
  pageId: string,
  knownIds?: Set<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (fields.appliesTo !== undefined) {
    const check = validateAppliesTo(fields.appliesTo);
    if (!check.ok) {
      issues.push(
        issue(
          "malformed_ref",
          pageId,
          check.errors[0] ?? "appliesTo 非法（需 language/versionRange/environment）",
        ),
      );
    }
  }
  let fromMs: number | undefined;
  let untilMs: number | undefined;
  if (fields.validFrom !== undefined) {
    const norm = normalizeIsoTimestamp(fields.validFrom);
    if (!norm) issues.push(issue("malformed_ref", pageId, "validFrom 非 ISO 日期/时间"));
    else fromMs = Date.parse(norm);
  }
  if (fields.validUntil !== undefined) {
    const norm = normalizeIsoTimestamp(fields.validUntil);
    if (!norm) issues.push(issue("malformed_ref", pageId, "validUntil 非 ISO 日期/时间"));
    else untilMs = Date.parse(norm);
  }
  if (fromMs !== undefined && untilMs !== undefined && fromMs >= untilMs) {
    issues.push(issue("malformed_ref", pageId, "validFrom 必须早于 validUntil"));
  }
  if (fields.archived !== undefined && typeof fields.archived !== "boolean") {
    issues.push(issue("malformed_ref", pageId, "archived 必须为布尔值"));
  }
  if (fields.supersededBy !== undefined) {
    if (typeof fields.supersededBy !== "string" || !PAGE_ID_RE.test(fields.supersededBy)) {
      issues.push(issue("malformed_ref", pageId, "supersededBy 非合法页面 ID"));
    } else if (fields.supersededBy === pageId) {
      issues.push(issue("malformed_ref", pageId, "supersededBy 不能指向自身"));
    } else if (knownIds && !knownIds.has(fields.supersededBy)) {
      issues.push(issue("dangling_link", pageId, `supersededBy 目标不存在 ${fields.supersededBy}`));
    }
  }
  return issues;
}
