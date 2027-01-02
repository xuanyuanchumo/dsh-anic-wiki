---
name: anic-wiki
description: 双平面本地知识库 dsh-anic-wiki 的路由提示：事实/原文/出处问题用 awiki_search（默认同时返回 Wiki 页面命中）与 awiki_read，经验/概念/方案/技能步骤问题用 awiki_memory_search（技能页可指定 type=skill）并用 awiki_read 读取正文；写入或编译先创建提案等待用户审批，待审提案可用 awiki_proposal 查看或重放；页面归档/恢复/更新用 awiki_lifecycle，状态、Lint、反馈分别用 awiki_status、awiki_lint、awiki_feedback，存储与知识包维护用 awiki_storage。仅在问题需要本地知识库依据、Wiki 记忆、技能流程、诊断治理或显式提到 anic-wiki/awiki 工具时使用；普通闲聊不要调用。
whenToUse: 用户询问操作步骤、排查、配置、评审、最佳实践、项目规范或历史经验，需要本地证据与出处，或要写入/编译/体检 Wiki、治理知识质量、维护知识包时。先检索知识库再回答，无命中或证据不足时如实说明。
---

# anic-wiki 路由提示

- **先查后答**：涉及事实、出处、步骤、排障、最佳实践或项目规范的提问，先调用知识库检索并核对命中内容再回答，不要只凭记忆断言；无命中或证据不足时如实说明并给出下一步检索建议。
- **事实与原文**：用 `awiki_search` 找证据片段，再用 `awiki_read` 按 chunk 窗口读取上下文；回答时引用返回的 `docId`/`chunkId`，不要编造出处。知识包来源会标注「知识包 · 技能/概念/参考」，技能类证据优先用于操作流程。统一检索的 Wiki 页面命中支持 `pageType`/`asOf`/`language`/`version`/`environment` 过滤（仅作用于页面命中），命中带“适用性提示”时先核对版本/环境是否匹配再引用。
- **经验、概念与技能步骤**：用 `awiki_memory_search` 查编译 Wiki 页面与关联来源；遇到“怎么做/步骤/排查/清单/最佳实践/配置实践”等程序性任务，优先传 `type: "skill"` 或先无过滤检索再从结果中选择技能页；命中后用 `awiki_read`（传 `pageId`，默认读取 8000 字符窗口）读取完整正文并查看四维质量诊断与修复建议再回答，不要只凭摘要给操作步骤。技能页应包含 `## Procedure` 与 `## Verification`（并声明适用性 `appliesTo`），缺失时用 `awiki_lint` 的 `fix: true` 生成补齐提案，经审批后生效。需要解释召回结果时用 `awiki_explain`。
- **证据不足时**：若检索无命中或结果与适用版本/环境不符，明确说明缺少本地依据；需要时再扩大 `kb` 范围或换关键词检索，不要把未验证内容当作事实。
- **写入与编译**：`awiki_memory_save` 与 `awiki_compile` 只创建提案，由宿主审批后提交；未获批准返回 `NOT_APPROVED` 时如实告知用户，不要重复硬试。
- **待审提案**：用 `awiki_proposal` 列出待审提案；传 `proposalId` 时经宿主审批重放提交（保持乐观锁与幂等，不能绕过审批）。
- **页面生命周期**：停用/软删除页面用 `awiki_lifecycle` 的 `action: "archive"`（不参与检索、召回与质量统计，文件保留可恢复）；恢复用 `action: "restore"`；修订用 `action: "update"`：标题/摘要/类型/标签/别名/正文（`content` 整段替换）之外，还可用 `sources`（整组替换可追溯来源，`[]` 清空）、`appliesTo`（`{language, versionRange, environment}`，`{}` 清空）、`validFrom`/`validUntil`（ISO 时间，空字符串清除）、`supersededBy`（同库替代页 pageId，空字符串解除取代）、`refreshUpdated: true`（确认内容仍有效并刷新 `updated`）。修订前先用 `awiki_read(pageId)` 查看质量诊断与改进建议（`quality.weak`/`quality.hints`），逐条对应字段修复（缺来源→`sources`、缺适用性→`appliesTo`、过期→`validUntil`、陈旧→复核后 `refreshUpdated`、缺章节/双链→`content`），再 `update` 并审批；完成后重新 `awiki_read(pageId)` 复核分数与建议是否消失；全部经提案审批与乐观锁提交；已归档页面会被 `awiki_memory_save` 拒绝追加、也不能直接 `update`，需先 `restore`。
- **健康与质量治理**：用 `awiki_status` 查看能力探测、降级项与索引计数；`awiki_lint` 检查页面结构、质量分与自动修复提案（默认只读，`fix: true` 才生成低风险修复提案，优先最低质量缺章节页面）；`awiki_feedback` 记录只追加反馈。技能页质量完整性包含 Procedure/Verification 与适用性声明，新增技能页优先用 `awiki_compile(type: "skill")`。
- **存储与知识包**：需要导入知识包、重建索引、提交/同步、备份或迁移时用 `awiki_storage`；涉及写操作前先确认用户意图。
- 本文件只做路由提示，精确参数以工具定义为准。
