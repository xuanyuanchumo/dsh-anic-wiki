/**
 * 文件系统守卫：路径越界/符号链接/大小/原子写。
 * 职责：所有文件读写统一经此进入；保证只在允许根内操作普通文件。
 * 边界：不解析文档内容；不写日志；默认安全读取上限 16 MiB。
 * 失败模式：越界/符号链接/非普通文件抛 AW_PATH_DENIED；冲突抛 AW_WRITE_CONFLICT。
 * 质量属性：SEC-04、REL-03、REL-06、MNT-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { MAX_PAGE_BYTES } from "../contracts/constants";
import {
  assertSafePathInRoots,
  denied,
  hasNtfsStreamName,
  isInsidePath,
  isWindowsReservedName,
} from "./file-guard-path";

export { SESSION_ROOT_MAX, isWindowsReservedName } from "./file-guard-path";

const DEFAULT_READ_MAX_BYTES = 16 * 1024 * 1024;

export interface ReadableInfo {
  realPath: string;
  size: number;
}

export class FileGuard {
  private tmpCounter = 0;
  private readonly staticRoots: Set<string>;
  private dynamicRoots: string[] = [];
  /** 只读根：用于仓库协议过新等只读降级的受保护知识根，读允许、写/删拒绝。 */
  private readonly writeDenials: Array<{ root: string; error: () => DomainError }> = [];

  constructor(readonly roots: string[]) {
    this.roots = roots.map((r) => path.resolve(r));
    this.staticRoots = new Set(this.roots);
  }

  /**
   * 追加只读允许根（去重）。
   * 默认永久授权（数据根迁移、知识包根等宿主显式配置）；会话工作区传 `dynamicLimit`：
   * 维护最近使用窗口，超过上限时淘汰最久未用的动态根（PATH-4），避免长生命周期进程
   * 随会话切换不断累积读取权限；回到旧会话时 resolver 会重新授予该根。
   */
  addRoot(root: string, options: { dynamicLimit?: number } = {}): void {
    if (!path.isAbsolute(root)) return;
    const abs = path.resolve(root);
    if (this.staticRoots.has(abs)) return;
    const limit = options.dynamicLimit;
    if (limit === undefined) {
      const dynamicIdx = this.dynamicRoots.indexOf(abs);
      if (dynamicIdx >= 0) this.dynamicRoots.splice(dynamicIdx, 1);
      if (!this.roots.includes(abs)) this.roots.push(abs);
      // 转正为永久根：后续会话窗口淘汰与再次动态授予都不会移除它。
      this.staticRoots.add(abs);
      return;
    }
    if (!this.roots.includes(abs)) this.roots.push(abs);
    const idx = this.dynamicRoots.indexOf(abs);
    if (idx >= 0) this.dynamicRoots.splice(idx, 1);
    this.dynamicRoots.push(abs);
    const cap = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
    while (this.dynamicRoots.length > cap) {
      const oldest = this.dynamicRoots.shift();
      if (oldest === undefined) break;
      if (this.staticRoots.has(oldest)) continue;
      const i = this.roots.indexOf(oldest);
      if (i >= 0) this.roots.splice(i, 1);
    }
  }

  isInside(target: string, base: string): boolean {
    return isInsidePath(target, base);
  }

  /**
   * 将根内所有写入/删除操作置为拒绝（用于只读降级，如仓库协议版本过新）。
   * 读取不受影响；错误码与修复建议由调用方提供，保证返回稳定的 DomainError。
   */
  denyWritesUnder(root: string, error: () => DomainError): void {
    if (!path.isAbsolute(root)) return;
    const abs = path.resolve(root);
    if (!this.writeDenials.some((item) => item.root === abs)) {
      this.writeDenials.push({ root: abs, error });
    }
  }

  /** 写操作入口统一校验：命中只读根立即抛错，不进入 mkdir/open/rename/rm。 */
  private assertWritable(target: string): void {
    if (this.writeDenials.length === 0) return;
    const abs = path.resolve(target);
    for (const denial of this.writeDenials) {
      if (this.isInside(abs, denial.root)) throw denial.error();
    }
  }

  /** 解析真实路径并确认位于某个允许根下、不是符号链接、是普通文件且不超限。 */
  async resolveReadable(
    input: string,
    options: { maxBytes: number; base?: string },
  ): Promise<ReadableInfo> {
    const candidate = path.resolve(options.base ?? process.cwd(), input);
    // 读取路径同样拒绝 NTFS 备用数据流（PATH-5）：否则 `file.md:secret` 可读取
    // readdir 不可见的隐藏流并绕过备份/lint 一致性检查。
    if (hasNtfsStreamName(candidate)) throw denied("路径包含 NTFS 数据流名");
    let lst: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      lst = await fs.lstat(candidate);
    } catch {
      throw new DomainError("AW_NOT_FOUND", "文件不存在或不可读", "检查路径后重试");
    }
    if (lst.isSymbolicLink()) throw denied("拒绝读取符号链接");
    let realPath: string;
    try {
      realPath = await fs.realpath(candidate);
    } catch {
      throw new DomainError("AW_NOT_FOUND", "文件不存在或不可读", "检查路径后重试");
    }
    if (!this.roots.some((root) => this.isInside(realPath, root))) {
      throw denied("路径超出允许目录");
    }
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) throw denied("不是普通文件");
    if (stat.size > options.maxBytes) {
      throw new DomainError(
        "AW_IMPORT_TOO_LARGE",
        `文件超过 ${options.maxBytes} 字节上限`,
        "拆分文件或使用后台任务",
      );
    }
    return { realPath, size: stat.size };
  }

  /** 校验 pageId 仅允许 kebab-case 且禁止路径穿越。 */
  resolvePagePath(vaultDir: string, pageId: string): string {
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(pageId)) {
      throw denied("页面 ID 非法");
    }
    // Windows 设备名（con/prn/aux/nul/com1-9/lpt1-9）会写到设备而非文件，
    // 产生不可删除的残留并阻塞备份/清理链路，必须在入口拒绝（PATH-3）。
    if (isWindowsReservedName(`${pageId}.md`)) {
      throw denied("页面 ID 命中操作系统保留设备名");
    }
    const target = path.resolve(vaultDir, `${pageId}.md`);
    if (!this.isInside(target, path.resolve(vaultDir))) {
      throw denied("页面路径越界");
    }
    return target;
  }

  /**
   * 校验本地化（中文）页面文件名主干并返回 vault 内绝对路径。
   * 仅允许 Unicode 字母/数字/下划线/短横，禁止路径分隔、点段、控制字符与 Windows 保留设备名。
   */
  resolveVaultNotePath(vaultDir: string, stem: string): string {
    const length = Array.from(stem).length;
    if (
      typeof stem !== "string" ||
      length === 0 ||
      length > 80 ||
      !/^[\p{L}\p{N}_-]+$/u.test(stem) ||
      stem.startsWith("-") ||
      stem.endsWith("-")
    ) {
      throw denied("本地化页面文件名非法");
    }
    if (isWindowsReservedName(`${stem}.md`)) {
      throw denied("页面文件名命中操作系统保留设备名");
    }
    const dir = path.resolve(vaultDir);
    const target = path.resolve(dir, `${stem}.md`);
    if (!this.isInside(target, dir)) throw denied("页面路径越界");
    return target;
  }

  async ensureDir(dir: string): Promise<void> {
    const abs = path.resolve(dir);
    this.assertWritable(abs);
    const state = await assertSafePathInRoots(this.roots, abs, "dir", true);
    if (state === "exists") return;
    await fs.mkdir(abs, { recursive: true });
    await assertSafePathInRoots(this.roots, abs, "dir", false);
  }

  async readTextIfExists(
    file: string,
    options: { maxBytes?: number } = {},
  ): Promise<string | undefined> {
    const abs = path.resolve(file);
    const state = await assertSafePathInRoots(this.roots, abs, "file", true);
    if (state === "missing") return undefined;
    const maxBytes = options.maxBytes ?? DEFAULT_READ_MAX_BYTES;
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    let handle: Awaited<ReturnType<typeof fs.open>>;
    try {
      handle = await fs.open(abs, flags);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ELOOP" || code === "EISDIR") throw denied("拒绝符号链接或目录");
      throw err;
    }
    try {
      const st = await handle.stat();
      if (!st.isFile()) throw denied("不是普通文件");
      if (st.size > maxBytes) throw denied(`文件超过 ${maxBytes} 字节安全读取上限`);
      // 分块读取并在累计超限时立即中止：防止 stat/read 之间并发增长导致整文件读入内存。
      const chunks: Buffer[] = [];
      const buf = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, maxBytes + 1)));
      let total = 0;
      while (true) {
        const { bytesRead } = await handle.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > maxBytes) throw denied(`文件超过 ${maxBytes} 字节安全读取上限`);
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
      }
      return Buffer.concat(chunks, total).toString("utf8");
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /** 原子写：临时文件（独占创建）+ fsync + rename；失败清理临时文件。 */
  async atomicWrite(
    file: string,
    content: string | Uint8Array,
    options: { maxBytes?: number } = {},
  ): Promise<void> {
    const abs = path.resolve(file);
    this.assertWritable(abs);
    const bytes =
      typeof content === "string" ? Buffer.byteLength(content, "utf8") : content.byteLength;
    if (options.maxBytes !== undefined && bytes > options.maxBytes) {
      throw new DomainError(
        "AW_WRITE_TOO_LARGE",
        `写入超过 ${options.maxBytes} 字节上限`,
        "拆分页面或片段",
      );
    }
    const dir = path.dirname(abs);
    await this.ensureDir(dir);
    await assertSafePathInRoots(this.roots, abs, "file", true);
    this.tmpCounter += 1;
    const tmp = `${abs}.tmp-${process.pid}-${this.tmpCounter}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let tmpCreated = false;
    try {
      handle = await fs.open(tmp, "wx", 0o600);
      tmpCreated = true;
      await handle.writeFile(content);
      await handle.sync();
      await handle.close();
      handle = undefined;
      // TOCTOU 收窄（PATH-2）：Windows 上 O_NOFOLLOW 恒为 undefined，且 rename 前
      // 目录可能已被替换为 junction。rename 前对目标目录与目标文件各复检一次，
      // 把"校验→使用"窗口从三次异步 IO 缩到一次 rename。
      // 残余风险：单次 rename 仍非原子校验，已在 SEC 文档标注。
      await assertSafePathInRoots(this.roots, dir, "dir", false);
      await assertSafePathInRoots(this.roots, abs, "file", true);
      await this.renameWithRetry(tmp, abs);
      try {
        const dirHandle = await fs.open(dir, "r");
        await dirHandle.sync().catch(() => undefined);
        await dirHandle.close();
      } catch {
        // Windows 目录 fsync 不可用：rename 已保证可见性
      }
    } catch (err) {
      if (handle) await handle.close().catch(() => undefined);
      // 仅清理本实例通过 wx 独占创建成功的临时文件；open 因 EEXIST 失败时不得误删他人文件。
      if (tmpCreated) await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /** Windows 上杀毒/并发读取可能瞬时占用目标文件：rename 遇 EPERM/EACCES/EBUSY 短暂退避重试（≤4 次）。 */
  private async renameWithRetry(tmp: string, abs: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await fs.rename(tmp, abs);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException).code;
        const transient = code === "EPERM" || code === "EACCES" || code === "EBUSY";
        if (!transient || attempt === 3) break;
        await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  /** 删除文件；不存在时静默返回；拒绝符号链接与非普通文件。 */
  async remove(file: string): Promise<void> {
    const abs = path.resolve(file);
    this.assertWritable(abs);
    const state = await assertSafePathInRoots(this.roots, abs, "file", true);
    if (state === "missing") return;
    await fs.rm(abs, { force: true });
  }

  /** 递归删除受管目录（仅观测目录等内部清理）；拒绝符号链接目录。 */
  async removeDir(dir: string): Promise<void> {
    const abs = path.resolve(dir);
    this.assertWritable(abs);
    const state = await assertSafePathInRoots(this.roots, abs, "dir", true);
    if (state === "missing") return;
    await fs.rm(abs, { recursive: true, force: true });
  }

  async listDir(dir: string): Promise<string[]> {
    const abs = path.resolve(dir);
    const state = await assertSafePathInRoots(this.roots, abs, "dir", true);
    if (state === "missing") return [];
    return fs.readdir(abs);
  }
}

export { MAX_PAGE_BYTES };
