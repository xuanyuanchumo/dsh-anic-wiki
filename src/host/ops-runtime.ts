/**
 * 运行期运维服务装配：从运行时对象提取知识库描述器/默认库/LLM 开关后委派 createOpsServices。
 * 边界：不实现业务用例；不直写存储/Vault。
 * 质量属性：FR-58、FR-59、MNT-01。
 */
import { createOpsServices, type OpsServiceDeps, type OpsUiServices } from "./ops-service";

export interface RuntimeOpsInput extends Omit<
  OpsServiceDeps,
  "knownKbIds" | "defaultKbId" | "llmEnabled"
> {
  kbDescriptors: () => Array<{ id: string }>;
  cfg: { knowledgeBases: { defaultWrite: string }; compilation: { llm: { enabled: boolean } } };
}

export function createRuntimeOps(input: RuntimeOpsInput): OpsUiServices {
  const { kbDescriptors, cfg, ...rest } = input;
  return createOpsServices({
    ...rest,
    knownKbIds: () => kbDescriptors().map((kb) => kb.id),
    defaultKbId: () => cfg.knowledgeBases.defaultWrite,
    llmEnabled: () => cfg.compilation.llm.enabled,
  });
}
