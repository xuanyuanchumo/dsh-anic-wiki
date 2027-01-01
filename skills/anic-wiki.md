---
name: anic-wiki
description: 双平面本地知识库 dsh-anic-wiki 的路由提示：事实/原文/出处问题用 awiki_search 与 awiki_read，经验/概念/方案/技能步骤问题用 awiki_memory_search（技能页可指定 type=skill）并用 awiki_read 读取正文；写入或编译先创建提案等待用户审批，待审提案可用 awiki_proposal 查看或重放；状态、Lint、反馈分别用 awiki_status、awiki_lint、awiki_feedback，存储与知识包维护用 awiki_storage。仅在问题需要本地知识库依据、Wiki 记忆、技能流程、诊断治理或显式提到 anic-wiki/awiki 工具时使用；普通闲聊不要调用。
---

# anic-wiki 路由提示

- **事实与原文**：用 `awiki_search` 找证据片段，再用 `awiki_read` 按 chunk 窗口读取上下文；回答时引用返回的 `docId`/`chunkId`，不要编造出处。
- **经验、概念与技能步骤**：用 `awiki_memory_search` 查编译 Wiki 页面与关联来源；遇到“怎么做/步骤/排查/清单/最佳实践/配置实践”等程序性任务，优先传 `type: "skill"` 或先无过滤检索再从结果中选择技能页；命中后用 `awiki_read` 读取 `[[pageId]]` 正文再回答，不要只凭摘要给操作步骤。需要解释召回结果时用 `awiki_explain`。
- **证据不足时**：若检索无命中或结果与适用版本/环境不符，明确说明缺少本地依据；需要时再扩大 `kb` 范围或换关键词检索，不要把未验证内容当作事实。
- **写入与编译**：`awiki_memory_save` 与 `awiki_compile` 只创建提案，由宿主审批后提交；未获批准返回 `NOT_APPROVED` 时如实告知用户，不要重复硬试。
- **待审提案**：用 `awiki_proposal` 列出待审提案；传 `proposalId` 时经宿主审批重放提交（保持乐观锁与幂等，不能绕过审批）。
- **健康与质量治理**：用 `awiki_status` 查看能力探测、降级项与索引计数；`awiki_lint` 检查页面结构、质量分与自动修复提案（默认只读，`fix: true` 才生成低风险修复提案）；`awiki_feedback` 记录只追加反馈。
- **存储与知识包**：需要导入知识包、重建索引、提交/同步、备份或迁移时用 `awiki_storage`；涉及写操作前先确认用户意图。
- 本文件只做路由提示，精确参数以工具定义为准。
