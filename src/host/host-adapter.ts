/**
 * 宿主适配器：路径解析重导出、时钟、ID、日志与事件桥接。
 * 职责：把环境变量/DSH_HOME/工作目录换算为受守卫约束的绝对路径（布局在 storage-paths）。
 * 边界：不直接注册工具/路由；不读配置文件正文。
 * 失败模式：无法创建目录时在激活期抛错（由 apply 外层的调用方处理）；时钟失败回退系统时间。
 * 质量属性：SEC-02、MNT-01、REL-05。
 */
import { randomUUID } from "node:crypto";
import type { ActivityEvent } from "../contracts/events";
import { sha256Hex } from "../core/hash";
import type { ActivitySink } from "../contracts/ports";
import type { HostLogger } from "./ctx-get";

export { resolvePaths, type RuntimePaths } from "./storage-paths";

export function makeIdFactory(now: () => Date): (prefix: string) => string {
  let seq = 0;
  return (prefix: string) => {
    seq += 1;
    const base = `${prefix}-${now().getTime().toString(36)}-${seq.toString(36)}-${randomUUID().slice(0, 8)}`;
    return base.replace(/[^a-zA-Z0-9-_]/g, "-");
  };
}

export function deterministicIdFactory(seed = "seed"): (prefix: string) => string {
  let seq = 0;
  return (prefix: string) => {
    seq += 1;
    return `${prefix}-${sha256Hex(`${seed}:${seq}`).slice(0, 12)}`;
  };
}

export interface HostBridge {
  version: string;
  paths: import("./storage-paths").RuntimePaths;
  logger: HostLogger;
  now: () => Date;
  idFactory: (prefix: string) => string;
  emit: (event: ActivityEvent) => void;
  sink: ActivitySink;
  saveSessionRecord?: (
    session: unknown,
    type: string,
    data: Record<string, unknown>,
  ) => Promise<boolean>;
}

export function defaultCwd(): string {
  return process.cwd();
}
