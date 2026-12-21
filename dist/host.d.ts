/**
 * 宿主入口：仅导出 Loader 四符号 name / inject / Config / apply（DSH 包面纪律）。
 * 职责：apply 调用 createRuntime 并记录激活日志，返回幂等的异步清理函数；失败时回滚已建句柄且不拖垮宿主。
 * 边界：不直接注册工具/路由/事件（在 host/runtime.ts 组装）；不读环境变量（路径解析在 host 层）；无额外便利导出。
 * 失败模式：装配失败或日志异常均释放已建资源，记录 error 后返回 undefined（其余插件继续运行）。
 * 质量属性：FR-38、COMPAT-01/02、REL-05、EXT-03。
 */
declare let Config: unknown;
export declare const name = "dsh-anic-wiki";
export declare const inject: string[];
export declare function apply(ctx: unknown, config?: unknown): Promise<(() => Promise<void>) | undefined>;
export { Config };