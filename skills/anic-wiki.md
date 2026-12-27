---
name: anic-wiki
description: 双平面本地知识库 dsh-anic-wiki 的路由提示：原文/引用类问题先查证据（awiki_search、awiki_read），关于主题积累与历史结论的问题查编译 Wiki（awiki_memory_search），需要保存或编译时先提交提案等待用户审批，待审提案可用 awiki_proposal 查看或重放（awiki_memory_save、awiki_compile、awiki_proposal）。仅当问题需要本地知识库证据、Wiki 记忆、状态诊断或显式提到 anic-wiki/awiki 工具时使用；普通闲聊与通用问答不要调用。
---

# anic-wiki 路由提示

- **原文怎么说**：用 `awiki_search` 找证据片段，再用 `awiki_read` 按 chunk 窗口读取上下文；回答时引用返回的 `docId`/`chunkId`，不要编造出处。
- **积累了什么**：用 `awiki_memory_search` 查编译 Wiki 页面与关联来源；需要解释召回结果时用 `awiki_explain`。
- **写入与编译**：`awiki_memory_save` 与 `awiki_compile` 只创建提案，由宿主审批后提交；未获批准返回 `NOT_APPROVED` 时如实告知用户，不要重复硬试。
- **待审提案**：用 `awiki_proposal` 列出待审提案；传 `proposalId` 时经宿主审批重放提交（保持乐观锁与幂等，不能绕过审批）。
- **健康度诊断**：用 `awiki_status` 查看能力探测、降级项与索引计数；`awiki_lint` 检查页面结构，`awiki_feedback` 记录只追加反馈。
- 本文件只做路由提示，精确参数以工具定义为准。
