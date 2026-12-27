#!/usr/bin/env node
/**
 * starter 知识包「联网版本比对」：按 packs/starter/sources.json 的 onlineProbe 访问官方公开页面，核对
 * (1) 期望基线片段仍存在；(2) 上游版本号是否高于基线（latestPattern+baselineRef）；(3) canon/meta 跳转新路径（moved）。
 * 可选维护脚本，不在 verify 门禁内（网络不稳定不阻断 CI）。纯规则/有界抓取见 scripts/lib/starter-online-probe.mjs。
 * 失败模式：probe 非法→invalid_probe；HTTP/网络/超时→unreachable；片段缺失→stale；canon 变更→moved；
 * 版本高于基线→version_advanced（review）；--strict 时 review 也判失败。
 * 用法：node scripts/check-starter-online.mjs [--dir packs/starter] [--source <path>] [--json] [--strict] [--timeout-ms N] [--max-bytes N]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchBounded,
  ONLINE_DEFAULTS,
  parsePublicHttpsUrl,
  resolveCanonicalTarget,
  safeUrlLabel,
  validateOnlineProbe,
} from "./lib/starter-online-probe.mjs";

export {
  fetchBounded,
  ONLINE_DEFAULTS,
  parsePublicHttpsUrl,
  resolveCanonicalTarget,
  safeUrlLabel,
  validateOnlineProbe,
};

function normalizePath(url) {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** 单个来源的联网核对（纯函数式依赖注入，便于单测）。 */
export async function checkSourceOnline(source, options = {}) {
  const pathName = typeof source?.path === "string" ? source.path : "(unknown)";
  const probe = source?.onlineProbe;
  const probeErrors = validateOnlineProbe(probe);
  if (probeErrors.length > 0) {
    return {
      path: pathName,
      status: "invalid_probe",
      severity: "fail",
      detail: probeErrors.join("；"),
    };
  }
  const startRaw = probe?.url ?? source?.sourceUrl;
  const startUrl = parsePublicHttpsUrl(startRaw);
  if (!startUrl) {
    return { path: pathName, status: "invalid_probe", severity: "fail", detail: "来源 URL 非法" };
  }
  const base = { path: pathName, sourceUrl: safeUrlLabel(startUrl.toString()) };
  const page = await fetchBounded(startUrl.toString(), options);
  if (!page.ok) {
    return { ...base, status: "unreachable", severity: "review", error: page.error };
  }
  const item = { ...base, httpStatus: page.status, bytes: page.bytes };
  let body = page.text;
  let movedTo;
  const canonical = resolveCanonicalTarget(page.text, page.finalUrl);
  if (canonical && normalizePath(canonical) !== normalizePath(new URL(page.finalUrl))) {
    movedTo = `${canonical.origin}${canonical.pathname}`;
    const target = await fetchBounded(canonical.toString(), options);
    if (target.ok) body = target.text;
    else item.targetError = target.error;
  }
  const missing = [];
  if (Array.isArray(probe?.expect)) {
    for (const snippet of probe.expect) if (!body.includes(snippet)) missing.push(snippet);
  }
  if (missing.length > 0) item.missing = missing;
  let versionState = "none";
  if (typeof probe?.latestPattern === "string") {
    const re = new RegExp(probe.latestPattern, "g");
    const numbers = [];
    for (const match of body.matchAll(re)) {
      const n = Number(match[1]);
      if (Number.isInteger(n) && n > 0) numbers.push(n);
    }
    const baseline = Number(probe.baselineRef);
    const observed = numbers.length > 0 ? Math.max(...numbers) : undefined;
    item.baselineRef = baseline;
    if (probe.versionLabel) item.versionLabel = probe.versionLabel;
    if (observed !== undefined) item.observedVersion = observed;
    if (observed === undefined || observed < baseline) versionState = "missing";
    else if (observed > baseline) versionState = "advanced";
  }
  if (movedTo) item.movedTo = movedTo;
  if (missing.length > 0 || versionState === "missing") {
    return { ...item, status: "stale", severity: "fail" };
  }
  if (movedTo) return { ...item, status: "moved", severity: "fail" };
  if (versionState === "advanced") {
    return { ...item, status: "version_advanced", severity: "review" };
  }
  return { ...item, status: "current", severity: "ok" };
}

/** 依次核对清单内全部来源（串行，避免突发请求）；返回汇总。 */
export async function checkStarterOnline(options = {}) {
  const sourcesDoc = options.sources ?? readSources(options.packDir ?? defaultPackDir());
  const filter = options.sourcePaths ? new Set(options.sourcePaths) : null;
  const list = (Array.isArray(sourcesDoc.sources) ? sourcesDoc.sources : []).filter(
    (s) => !filter || filter.has(s?.path),
  );
  const items = [];
  for (const source of list) {
    items.push(await checkSourceOnline(source, options));
  }
  const summary = {
    total: items.length,
    current: 0,
    version_advanced: 0,
    moved: 0,
    stale: 0,
    unreachable: 0,
    invalid_probe: 0,
  };
  for (const item of items) summary[item.status] = (summary[item.status] ?? 0) + 1;
  const strict = options.strict === true;
  const failures = items.filter(
    (i) => i.severity === "fail" || (strict && i.severity === "review"),
  );
  return {
    ok: failures.length === 0,
    strict,
    checkedAt: new Date().toISOString(),
    summary,
    failures: failures.map((i) => `${i.path}:${i.status}`),
    sources: items,
  };
}

function defaultPackDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packs/starter");
}

function readSources(packDir) {
  return JSON.parse(fs.readFileSync(path.join(packDir, "sources.json"), "utf8"));
}

function argValue(argv, flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function formatItemLine(item) {
  const bits = [`${item.path}: ${item.status}`];
  if (item.movedTo) bits.push(`→ ${item.movedTo}`);
  if (item.observedVersion !== undefined) {
    bits.push(
      `${item.versionLabel ?? "version"} ${item.observedVersion}（基线 ${item.baselineRef}）`,
    );
  }
  if (item.missing) bits.push(`缺失片段：${item.missing.join(" / ")}`);
  if (item.error) bits.push(`错误：${item.error}`);
  if (item.detail) bits.push(item.detail);
  return bits.join("；");
}

/** CLI 入口：文本或 --json 输出；ok=false 返回 1。 */
export async function runStarterOnlineCli(argv = process.argv.slice(2), io = console) {
  const json = argv.includes("--json");
  const dirArg = argValue(argv, "--dir");
  const packDir = path.resolve(defaultPackDir(), dirArg ? path.resolve(dirArg) : ".");
  const sourceArg = argValue(argv, "--source");
  const timeoutArg = Number(argValue(argv, "--timeout-ms"));
  const bytesArg = Number(argValue(argv, "--max-bytes"));
  const sourcePaths = sourceArg
    ? sourceArg
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const options = {
    packDir,
    strict: argv.includes("--strict"),
    ...(sourcePaths ? { sourcePaths } : {}),
    ...(Number.isFinite(timeoutArg) && timeoutArg > 0 ? { timeoutMs: timeoutArg } : {}),
    ...(Number.isFinite(bytesArg) && bytesArg > 0 ? { maxBytes: bytesArg } : {}),
  };
  const result = await checkStarterOnline(options);
  if (json) {
    io.log(JSON.stringify(result, null, 2));
  } else {
    for (const item of result.sources) {
      const line = formatItemLine(item);
      if (item.severity === "fail") io.error(`FAIL ${line}`);
      else if (item.severity === "review") io.warn(`REVIEW ${line}`);
      else io.log(`OK ${line}`);
    }
    const s = result.summary;
    io.log(
      `starter-online: ${result.ok ? "ok" : "failed"} ${s.current}/${s.total} current（review ${s.version_advanced + s.unreachable}，fail ${s.moved + s.stale + s.invalid_probe}）`,
    );
  }
  return result.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runStarterOnlineCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`starter-online: failed ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
