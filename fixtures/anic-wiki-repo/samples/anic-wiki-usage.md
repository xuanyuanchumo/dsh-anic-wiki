# anic-wiki 知识仓库使用指南

## 定位
anic-wiki 是 dsh-anic-wiki 插件的真实测试知识仓库，也是 DSH 宿主加载插件时可直接使用的独立知识仓库。
仓库只保存受管知识资产：vault 页面、sources 归一化快照、raw 指针、知识包锁与协议清单。
派生索引、缓存、队列与可观测性目录均被忽略，不入库。

## 启动方式
在 DSH 插件配置中把 storage.mode 设为 git，并把 git.localDir 指向本仓库的工作副本。
将 git.remote.url 设为 git@github.com:xuanyuanchumo/anic-wiki.git 可启用远端快进同步。
公开远端会被安全策略阻断，因此本仓库保持私有，仅允许受信凭据访问。

## 对账约定
仓库移除文档时应同时删除 raw/<docId>.json 与 sources/<docId>.md，然后执行 awiki_storage rebuild。
插件会仅将缺失文档移出证据索引，不触碰用户页面。