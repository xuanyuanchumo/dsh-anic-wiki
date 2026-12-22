# anic-wiki

`dsh-anic-wiki` 插件的独立知识仓库，用作测试知识库与 DSH 宿主加载插件时的真实仓库样例。

## 仓库内容

- `anic-wiki-repo.json`：仓库协议清单（`schemaVersion: 1`、`repoKind: anic-wiki-knowledge`、`snapshotPolicy: portable`）。
- `vault/concepts/`：经治理审批形态的编译页面（`anic-wiki-overview`、`portable-snapshots`、`proposal-governance`、`ops-health`、`retrieval-and-recall`）。
- `raw/<docId>.json` 与 `sources/<docId>.md`：6 篇示例文档的可移植证据快照，哈希一一对应。
- `samples/`：可再次导入测试的原始 Markdown 语料（与快照内容一致）。
- `packs.lock.json`：知识包锁（当前为空锁）。
- `.gitignore` / `.gitattributes`：忽略派生目录与缓存，统一 LF 换行。

## 在 DSH 中使用

将插件配置指向本仓库的本地克隆：

```yaml
storage:
  mode: git
  snapshotPolicy: portable
  git:
    localDir: D:/path/to/anic-wiki
    branch: main
    autoInit: true
    remote:
      enabled: true
      url: git@github.com:xuanyuanchumo/anic-wiki.git
      syncMode: manual
```

插件启动时，若派生索引为空会由 `raw/` 与 `sources/` 重建证据索引；`awiki_storage sync` 拉取远端变更后会执行对账，移除仓库中已不存在的文档。

## 安全约定

- 本仓库必须保持私有：插件会阻断指向公开远端的同步（`AW_STORAGE_REMOTE_PUBLIC`）。
- 仓库不包含凭据、令牌或本机绝对路径。
- 删除文档时应同时删除 `raw/<docId>.json` 与 `sources/<docId>.md`，再执行 `awiki_storage rebuild`。