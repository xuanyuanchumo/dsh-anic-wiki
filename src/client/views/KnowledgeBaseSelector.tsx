/**
 * 知识库选择器（v0.14.0 从 KnowledgeBasePanel 拆分）：知识库磁贴、默认写入/召回范围徽标。
 * 边界：只渲染列表与选择回调，不持有状态、不请求数据。
 */
import panel from "./console-panel.module.css";
import type { KnowledgeBaseSummaryDto, StatusDto } from "../../shared/dto";
import { KNOWLEDGE_BASE_KIND_LABELS } from "../../shared/knowledge-bases";
import { Icon } from "./Icon";
import { KB_ICONS } from "./kb-view-meta";

export interface KnowledgeBaseSelectorProps {
  kbs: KnowledgeBaseSummaryDto[];
  selectedKbId: string;
  kbConfig: StatusDto["knowledgeBaseConfig"];
  onSelectKb: (kbId: string) => void;
}

export function KnowledgeBaseSelector(props: KnowledgeBaseSelectorProps) {
  const { kbs, selectedKbId, kbConfig, onSelectKb } = props;
  return (
    <div className={panel.kbSelector} role="group" aria-label="知识库列表">
      {kbs.map((kb) => {
        const selected = kb.id === selectedKbId;
        const isDefault = kbConfig?.defaultWrite === kb.id;
        const inScope =
          kbConfig !== undefined &&
          (kbConfig.recallScope.length === 0 || kbConfig.recallScope.includes(kb.id));
        return (
          <button
            key={kb.id}
            type="button"
            aria-pressed={selected}
            className={selected ? `${panel.kbTile} ${panel.kbTileActive}` : panel.kbTile}
            onClick={() => onSelectKb(kb.id)}
            data-kb-id={kb.id}
          >
            <span className={panel.kbTileHead}>
              <span className={panel.kbTileIcon} aria-hidden="true">
                <Icon name={KB_ICONS[kb.kind] ?? "kb"} size={15} />
              </span>
              <span className={panel.kbTileTitle}>{kb.label}</span>
            </span>
            <span className={panel.kbTileMeta}>
              {KNOWLEDGE_BASE_KIND_LABELS[kb.kind]} · {kb.id}
              {kb.builtin ? "" : " · 扩展"}
            </span>
            <span className={panel.kbTileCounts}>
              <span>{kb.documents} 文档</span>
              <span>{kb.pages} 页面</span>
              <span>{kb.captureMode === "proposal" ? "提案式捕获" : "仅手动"}</span>
            </span>
            {isDefault || inScope ? (
              <span className={panel.badgeRow}>
                {isDefault ? <span className={panel.badgeStrong}>默认写入</span> : null}
                {inScope ? <span className={panel.badge}>召回范围</span> : null}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
