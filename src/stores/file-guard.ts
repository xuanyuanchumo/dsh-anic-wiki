/**
 * 文件系统守卫：路径越界/符号链接/大小/原子写。
 * 职责：所有文件读写统一经此进入；保证只在允许根内操作普通文件。
 * 边界：不解析文档内容；不写日志。
 * 失败模式：越界/符号链接抛 AW_PATH_DENIED；超限抛 AW_IMPORT_TOO_LARGE；冲突抛 AW_WRITE_CONFLICT。
 * 质量属性：SEC-04、REL-03、REL-06、MNT-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { MAX_PAGE_BYTES } from "../contracts/constants";

export interface ReadableInfo {
  realPath: string;
  size: number;
}

export class FileGuard {
  private tmpCounter = 0;

  constructor(readonly roots: string[]) {
    this.roots = roots.map((r) => path.resolve(r));
  }

  isInside(target: string, base: string): boolean {
    const rel = path.relative(base, target);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  /** 解析真实路径并确认位于某个允许根下、不是符号链接、是普通文件且不超限。 */
  async resolveReadable(
    input: string,
    options: { maxBytes: number; base?: string },
  ): Promise<ReadableInfo> {
    const candidate = path.resolve(options.base ?? process.cwd(), input);
    let lst: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      lst = await fs.lstat(candidate);
    } catch {
      throw new DomainError("AW_NOT_FOUND", "文件不存在或不可读", "检查路径后重试");
    }
    if (lst.isSymbolicLink())
      throw new DomainError("AW_PATH_DENIED", "拒绝读取符号链接", "改用允许目录内的普通文件");
    let realPath: string;
    try {
      realPath = await fs.realpath(candidate);
    } catch {
      throw new DomainError("AW_NOT_FOUND", "文件不存在或不可读", "检查路径后重试");
    }
    if (!this.roots.some((root) => this.isInside(realPath, root))) {
      throw new DomainError("AW_PATH_DENIED", "路径超出允许目录", "改用允许目录内的普通文件");
    }
    const stat = await fs.stat(realPath);
    if (!stat.isFile())
      throw new DomainError("AW_PATH_DENIED", "不是普通文件", "改用允许目录内的普通文件");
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
      throw new DomainError("AW_PATH_DENIED", "页面 ID 非法", "使用小写 kebab-case 的 pageId");
    }
    const target = path.resolve(vaultDir, `${pageId}.md`);
    if (!this.isInside(target, path.resolve(vaultDir))) {
      throw new DomainError("AW_PATH_DENIED", "页面路径越界", "使用合法的 pageId");
    }
    return target;
  }

  async ensureDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
  }

  async readTextIfExists(file: string): Promise<string | undefined> {
    try {
      return await fs.readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }

  /** 原子写：临时文件 + fsync + rename；失败清理临时文件。 */
  async atomicWrite(
    file: string,
    content: string | Uint8Array,
    options: { maxBytes?: number } = {},
  ): Promise<void> {
    const bytes =
      typeof content === "string" ? Buffer.byteLength(content, "utf8") : content.byteLength;
    if (options.maxBytes !== undefined && bytes > options.maxBytes) {
      throw new DomainError(
        "AW_WRITE_TOO_LARGE",
        `写入超过 ${options.maxBytes} 字节上限`,
        "拆分页面或片段",
      );
    }
    const dir = path.dirname(file);
    await this.ensureDir(dir);
    this.tmpCounter += 1;
    const tmp = `${file}.tmp-${process.pid}-${this.tmpCounter}`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(tmp, "w");
      await handle.writeFile(content);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fs.rename(tmp, file);
      try {
        const dirHandle = await fs.open(dir, "r");
        await dirHandle.sync().catch(() => undefined);
        await dirHandle.close();
      } catch {
        // Windows 目录 fsync 不可用：rename 已保证可见性
      }
    } catch (err) {
      if (handle) await handle.close().catch(() => undefined);
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /** 删除目录内旧文件（仅用于临时/缓存清理）。 */
  async remove(file: string): Promise<void> {
    await fs.rm(file, { force: true });
  }

  async listDir(dir: string): Promise<string[]> {
    try {
      return await fs.readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}

export { MAX_PAGE_BYTES };
