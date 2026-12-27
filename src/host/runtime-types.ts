/**
 * 运行期公共类型：创建选项与句柄（供 index/测试/插件入口引用，避免循环依赖 runtime.ts 实现）。
 */
import type { AnicWikiConfig } from "../config";
import type { VectorLane } from "../contracts/ports";
import type { RuntimePaths } from "./host-adapter";
import type { SessionIntegration } from "./session-integration";
import type { ToolRuntime } from "../tools/types";

export interface RuntimeOptions {
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  idSeed?: string;
  /** 可选向量 lane 注入（测试或宿主 embedding 端口）；缺省装配内置本地哈希 embedding lane。 */
  vectorLane?: VectorLane;
  /** 测试可注入远端 URL 策略（例如本地 bare repo）；生产缺省仅允许 GitHub。 */
  remoteUrlValidator?: (url: string) => boolean;
  saveSessionRecord?: (
    session: unknown,
    type: string,
    data: Record<string, unknown>,
  ) => Promise<boolean>;
}

export interface RuntimeHandle {
  version: string;
  config: AnicWikiConfig;
  paths: RuntimePaths;
  runtime: ToolRuntime;
  session: SessionIntegration;
  disposers: Array<() => void>;
  dispose: () => Promise<void>;
}
