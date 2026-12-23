/**
 * 门禁脚本的 TypeScript 声明（tests 侧导入 `scripts/*.mjs` 时使用）。
 * 边界：纯类型声明，无运行时代码；脚本自身是 JS，不参与 `vp pack` 打包。
 * 说明：`tsconfig.test.json` 未开启 `allowJs`，故 `.mjs` 导入需要显式声明，
 * 否则 `tsc` 报 TS7016（隐式 any）。新增可被测试导入的脚本时在此补声明。
 */

declare module "*/check-secrets.mjs" {
  export interface SecretRule {
    id: string;
    test: RegExp;
  }
  export interface SecretHit {
    /** 1-based 行号。 */
    line: number;
    rule: string;
  }
  export interface RepoSecretFinding extends SecretHit {
    path: string;
  }
  export interface ScanRepoResult {
    findings: RepoSecretFinding[];
    scanned: number;
  }
  export const SECRET_RULES: SecretRule[];
  export function isPlaceholderHit(line: string): boolean;
  export function scanText(text: string, rules?: SecretRule[]): SecretHit[];
  export function isScannable(relativePath: string): boolean;
  export function scanRepo(baseDir?: string): ScanRepoResult;
  export function runSecretCli(): boolean;
}

declare module "*/check-kb-repo.mjs" {
  export interface ParsedFrontmatter {
    data: Record<string, string | string[]>;
    body: string;
  }
  export interface KnowledgeRepoStats {
    pages: number;
    snapshots: number;
    rawPointers: number;
    wikilinks: number;
  }
  export interface KnowledgeRepoResult {
    ok: boolean;
    errors: string[];
    warnings: string[];
    stats: KnowledgeRepoStats;
  }
  export function parseFrontmatter(text: string): ParsedFrontmatter | null;
  export function checkKnowledgeRepo(repoDir: string): KnowledgeRepoResult;
  export function runKnowledgeRepoCli(argv?: string[]): boolean;
}
