/**
 * 运行期运维/会话复盘装配（v0.14.0 从 runtime.ts 拆分）：
 * 组合默认维护服务、Ops 只读服务与会话复盘服务，避免 runtime 装配函数过长。
 */
import { createMaintenanceService } from "./maintenance-service";
import { createRuntimeOps, type RuntimeOpsInput } from "./ops-runtime";
import { createSessionReviewService } from "./session-review-service";

type MaintenanceStorage = Parameters<typeof createMaintenanceService>[0]["storage"];
type SessionReviewInput = Parameters<typeof createSessionReviewService>[0];

export function buildRuntimeOps(
  input: Omit<RuntimeOpsInput, "maintenance"> & {
    maintenanceStorage: MaintenanceStorage;
    warn?: (message: string) => void;
  },
): ReturnType<typeof createRuntimeOps> {
  const { warn, maintenanceStorage, ...rest } = input;
  return createRuntimeOps({
    ...rest,
    maintenance: createMaintenanceService({
      storage: maintenanceStorage,
      now: input.now,
      ...(warn ? { warn } : {}),
    }),
  });
}

export function buildSessionReview(
  ctx: SessionReviewInput["ctx"],
  config: SessionReviewInput["config"],
  now: SessionReviewInput["now"],
  wiki: SessionReviewInput["wiki"],
  proposals: SessionReviewInput["proposals"],
  logger: NonNullable<SessionReviewInput["logger"]>,
): ReturnType<typeof createSessionReviewService> {
  return createSessionReviewService({ ctx, config, now, wiki, proposals, logger });
}
