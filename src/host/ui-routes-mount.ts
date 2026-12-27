/**
 * 只读 Web UI 路由挂载器：首次挂载 + 监听 volatile routePrefix 变化后重挂。
 * 职责：把 UiDataServices 绑定到宿主 webServer 前缀路由，并随插件卸载释放监听与路由。
 * 边界：不读取 Node 全局；不解析请求；不持有业务状态；仅经 ctx.on 监听 loader/volatile-update。
 * 失败模式：注册抛错由 registerWebRoutes 吞掉并记日志；旧路由释放失败不阻断新路由。
 * 质量属性：FR-28、COMPAT-02、EXT-03、REL-05。
 */
import type { UiDataServices } from "./web-routes";
import { createUiHandler, registerWebRoutes } from "./web-routes";
import { safeOn, type HostLogger } from "./ctx-get";

export interface MountReadonlyUiRoutesOptions {
  ctx: unknown;
  webServer: unknown;
  logger: HostLogger;
  services: UiDataServices;
  prefix: () => string;
  enabled: () => boolean;
  /** 当前可用知识库 ID；缺省仅允许内置三类。 */
  knownKbIds?: () => readonly string[];
}

export function mountReadonlyUiRoutes(opts: MountReadonlyUiRoutesOptions): () => void {
  const { ctx, webServer, logger, services, prefix, enabled } = opts;
  let currentPrefix = prefix();
  let disposeRoute: (() => void) | null = null;

  const unmount = (): void => {
    const dispose = disposeRoute;
    disposeRoute = null;
    if (!dispose) return;
    try {
      dispose();
    } catch {
      /* 释放旧路由失败不阻断 */
    }
  };

  const mount = (): void => {
    // 宿主 webServer.register 对重复 (kind,path) 是 fail-loud 抛错。热重载/prefix 变更时
    // 若旧路由未撤干净，registerWebRoutes 会 catch 成 noop，导致整个 /api/anic-wiki/* 静默 404，
    // 且 disposeRoute 退化为 noop 后无法再卸载。故挂载前无条件先卸载。
    unmount();
    disposeRoute = registerWebRoutes(
      webServer,
      createUiHandler(services, enabled, currentPrefix, opts.knownKbIds),
      logger,
      currentPrefix,
    );
  };

  mount();

  // 顶层 ui 是同步到浏览器的 volatile 字段；设置页热更新 routePrefix 时同步重挂路由。
  const off = safeOn(
    ctx,
    "loader/volatile-update",
    () => {
      const nextPrefix = prefix();
      if (nextPrefix === currentPrefix) return;
      unmount();
      currentPrefix = nextPrefix;
      mount();
    },
    logger,
  );

  return () => {
    if (off) {
      try {
        off();
      } catch {
        /* 监听释放失败不阻断 */
      }
    }
    unmount();
  };
}
