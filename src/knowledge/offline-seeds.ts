/**
 * 内置离线知识种子汇总：Java 4 篇 + DSH 4 篇，随 Host 包分发，无需网络。
 * 来源 URL 与整理日期记录在每篇种子元数据中；内容为原创中文学习摘要。
 */
import { DSH_OFFLINE_SEEDS } from "./dsh-seeds";
import { JAVA_OFFLINE_SEEDS } from "./java-seeds";
import type { OfflineKnowledgeSeed } from "./seed-types";

export type { OfflineKnowledgeSeed, OfflineSeedCategory } from "./seed-types";

export const OFFLINE_KNOWLEDGE_SEEDS: readonly OfflineKnowledgeSeed[] = [
  ...JAVA_OFFLINE_SEEDS,
  ...DSH_OFFLINE_SEEDS,
];

export const OFFLINE_SEED_COUNT = OFFLINE_KNOWLEDGE_SEEDS.length;
