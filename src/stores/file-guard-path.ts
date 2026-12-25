/**
 * 文件守卫路径安全纯函数：跨平台保留设备名、NTFS 数据流、根内路径判断与逐段 lstat 校验。
 * 边界：仅依赖 node:fs/path 与契约错误；不读文件内容、不支持写操作。
 * 失败模式：越界/符号链接/类型不符抛 AW_PATH_DENIED；缺失抛 AW_NOT_FOUND（allowMissing 可放行）。
 * 质量属性：SEC-04、REL-03、MNT-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";

/** 会话动态只读根窗口上限（PATH-4）：超过后按最久未用淘汰，防止长生命周期累积跨会话读取权限。 */
export const SESSION_ROOT_MAX = 8;

/**
 * Windows 保留设备名（大小写无关，含带扩展名形式）。
 * 实测：写 `vault/con.md` 会"成功"但随后无法删除，导致备份/清理链路被永久阻塞，
 * 且设备别名可能静默丢弃写入内容。因此 pageId 与任何末段文件名都必须拒绝这些名字。
 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function isWindowsReservedName(name: string): boolean {
  if (process.platform !== "win32") return false;
  return WINDOWS_RESERVED.test(name.trim());
}

/** NTFS 备用数据流（`file.txt:hidden`）在路径末段含冒号；盘符本身的 `X:` 不计入。 */
export function hasNtfsStreamName(absPath: string): boolean {
  if (process.platform !== "win32") return false;
  return absPath.slice(path.parse(absPath).root.length).includes(":");
}

export function denied(message: string): DomainError {
  return new DomainError("AW_PATH_DENIED", message, "改用允许目录内的普通文件");
}

export function isInsidePath(target: string, base: string): boolean {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** 逐段 lstat 校验根内路径：拒绝符号链接、非目录中间段与类型不符；缺失可按需放行。 */
export async function assertSafePathInRoots(
  roots: readonly string[],
  target: string,
  kind: "file" | "dir",
  allowMissing: boolean,
): Promise<"missing" | "exists"> {
  const abs = path.resolve(target);
  const root = roots.find((r) => isInsidePath(abs, r));
  if (!root) throw denied("路径超出允许目录");
  const rel = path.relative(root, abs);
  // NTFS 备用数据流（`file.txt:hidden`）会被 lstat/realpath 正常接受，
  // 但 fs.readdir 不列出它 → 备份/迁移/lint 全部漏检（PATH-5）。
  // 盘符位置的 `X:` 已由 path.relative 除去，故剩余的 `:` 一定是流名分隔符。
  if (rel.includes(":")) throw denied("路径包含 NTFS 数据流名");
  const segs = rel === "" ? [] : rel.split(path.sep).filter(Boolean);
  if (segs.length === 0) {
    if (kind === "file") throw denied("不是普通文件");
    try {
      const st = await fs.lstat(abs);
      if (st.isSymbolicLink()) throw denied("拒绝符号链接");
      if (!st.isDirectory()) throw denied("不是目录");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        if (allowMissing) return "missing";
        throw new DomainError("AW_NOT_FOUND", "文件或目录不存在", "检查路径后重试");
      }
      throw err;
    }
    let realRoot: string;
    try {
      realRoot = await fs.realpath(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" && allowMissing) return "missing";
      throw new DomainError("AW_NOT_FOUND", "路径不存在或不可读", "检查路径后重试");
    }
    if (!roots.some((r) => isInsidePath(realRoot, r))) throw denied("路径超出允许目录");
    return "exists";
  }
  let cur = root;
  for (let i = 0; i < segs.length; i += 1) {
    cur = path.join(cur, segs[i]!);
    let st: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      st = await fs.lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        if (allowMissing) return "missing";
        throw new DomainError("AW_NOT_FOUND", "文件或目录不存在", "检查路径后重试");
      }
      throw err;
    }
    if (st.isSymbolicLink()) throw denied("拒绝符号链接");
    const last = i === segs.length - 1;
    if (!last) {
      if (!st.isDirectory()) throw denied("路径包含非目录组件");
    } else if (kind === "file" && !st.isFile()) {
      throw denied("不是普通文件");
    } else if (kind === "dir" && !st.isDirectory()) {
      throw denied("不是目录");
    }
  }
  let real: string;
  try {
    real = await fs.realpath(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" && allowMissing) return "missing";
    throw new DomainError("AW_NOT_FOUND", "路径不存在或不可读", "检查路径后重试");
  }
  if (!roots.some((r) => isInsidePath(real, r))) throw denied("路径超出允许目录");
  return "exists";
}
