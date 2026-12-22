# 存储协议与可移植快照

## 协议清单
根目录 anic-wiki-repo.json 声明 schemaVersion、repoKind、createdBy、snapshotPolicy 与 packsLock。
schemaVersion 高于插件支持版本时拒绝打开，避免静默破坏未知格式。

## port 可移植快照
raw/<docId>.json 保存 docId、sourceName、sha256、chunks、importedAt、kbId、sourceType 与 snapshot 元数据。
sources/<docId>.md 保存归一化正文与 LF 换行；正文哈希必须与 raw 中 snapshot.sha256 完全一致。
哈希不一致会被标记 stale_source 并跳过重建。

## 索引派生
evidence 与 wiki index 都是派生数据，可删除后由 raw 与 sources 确定性重建。
同步拉取之后必须重新对账，以使新增、更新与删除的文档反映到证据索引。