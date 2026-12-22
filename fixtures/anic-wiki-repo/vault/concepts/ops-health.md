---
pageId: ops-health
title: 运维动作与存储体检
type: concept
tags:
  - operations
  - health
sources:
  - samples/anic-wiki-operations.md
updated: 2026-12-22
---

# 运维动作与存储体检

## Key Facts

- `awiki_storage` 提供 status、import-packs、rebuild、commit、sync、backup 与 migrate。
- 体检覆盖快照缺失/失效、知识包漂移、工作树脏与远端分叉。
- 备份附带校验和；迁移需先 dry-run 获取计划令牌，原目录不被删除。

## Related Pages

- [[portable-snapshots]]
- [[anic-wiki-overview]]

## Related Sources

- samples/anic-wiki-operations.md