---
pageId: anic-wiki-overview
title: anic-wiki 知识仓库概览
type: concept
tags:
  - anic-wiki
  - storage
sources:
  - samples/anic-wiki-usage.md
updated: 2026-12-22
---

# anic-wiki 知识仓库概览

## Key Facts

- `anic-wiki` 是 `dsh-anic-wiki` 插件的独立测试知识仓库，可被 DSH 宿主以 `storage.mode=git` 直接加载。
- 仓库仅保存权威知识资产与协议清单，派生索引、缓存与队列不入库。
- 仓库必须保持私有，公开远端会被 `AW_STORAGE_REMOTE_PUBLIC` 阻断。

## Related Pages

- [[portable-snapshots]]
- [[ops-health]]

## Related Sources

- samples/anic-wiki-usage.md
- samples/anic-wiki-storage-protocol.md