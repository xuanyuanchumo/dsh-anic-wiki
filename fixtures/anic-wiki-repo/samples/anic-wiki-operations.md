# 运维与体检

## 维护动作
awiki_storage 支持 status、import-packs、rebuild、commit、sync、backup、migrate。
status 返回存储模式、快照策略、知识包状态、远端状态、向量缓存与重启待生效字段。
health 体检覆盖快照缺失、哈希失效、知识包漂移、工作树脏与远端分叉。

## 备份与迁移
备份会收集 vault、sources、raw、packs.lock.json 与协议清单并计算校验和。
迁移通过 dry-run 生成计划令牌，确认后在新根目录落盘，原目录不被删除。
向量缓存位于 SQLite，可由证据索引重建，不属于权威数据。