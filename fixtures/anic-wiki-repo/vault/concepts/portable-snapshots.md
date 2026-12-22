---
pageId: portable-snapshots
title: 可移植快照与索引对账
type: concept
tags:
  - storage
  - snapshot
sources:
  - samples/anic-wiki-storage-protocol.md
updated: 2026-12-22
---

# 可移植快照与索引对账

## Key Facts

- `raw/<docId>.json` 保存指针元数据，`sources/<docId>.md` 保存归一化正文，二者通过 `snapshot.sha256` 绑定。
- 哈希不一致的快照标记为 `stale_source` 并跳过重建，不污染证据索引。
- 仓库删除文档后重建或远端同步拉取后对账，会将其移出证据索引并计入 `removed`。

## Related Pages

- [[anic-wiki-overview]]
- [[ops-health]]

## Related Sources

- samples/anic-wiki-storage-protocol.md