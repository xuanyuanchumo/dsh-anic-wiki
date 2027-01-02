/**
 * Vault 页面文件索引构建（v0.14.0 从 vault-fs-store 拆分）。
 * 职责：从候选页面文件读取 frontmatter 推导 pageId 并建立 pageId→路径映射（首个胜出）。
 * 边界：纯读取，不写文件；读取失败/超限文件静默跳过。
 */
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { parseFrontmatter } from "../core/frontmatter";
import { pageIdFromFile } from "./vault-page-format";

export async function buildPageFileIndex(
  files: string[],
  readText: (file: string) => Promise<string | undefined>,
): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  for (const file of files) {
    let raw: string | undefined;
    try {
      raw = await readText(file);
    } catch {
      continue;
    }
    if (raw === undefined) continue;
    const pageId = pageIdFromFile(file, parseFrontmatter(raw).data);
    if (pageId === "index" || index.has(pageId)) continue;
    index.set(pageId, file);
  }
  return index;
}

export const MAX_PAGE_FILE_READ_BYTES = MAX_PAGE_BYTES * 4;
