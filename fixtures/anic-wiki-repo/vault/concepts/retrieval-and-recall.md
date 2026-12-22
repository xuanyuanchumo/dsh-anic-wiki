---
pageId: retrieval-and-recall
title: 证据检索与会话复盘
type: concept
tags:
  - retrieval
  - experience
sources:
  - samples/anic-wiki-retrieval.md
updated: 2026-12-22
---

# 证据检索与会话复盘

## Key Facts

- `awiki_search` 返回带 `docId` 与片段序号的 BM25 命中，`awiki_read` 读取原文与引用锚点。
- 所有来源进入知识库前都经统一清洗，凭据类内容替换为占位符。
- 会话经验需整理清洗为结构化要点后才能归纳入库。

## Related Pages

- [[proposal-governance]]
- [[portable-snapshots]]

## Related Sources

- samples/anic-wiki-retrieval.md
- samples/anic-wiki-review-experience.md