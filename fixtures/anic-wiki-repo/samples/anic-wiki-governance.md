# 提案治理与页面维护

## 审批闭环
页面写入必须先形成提案，经审批后才落盘为 vault 页面。
审批阶段会复核目标页哈希，过期提案必须拒绝并重新生成。
被拒绝的提案记录原因但不修改现有页面。

## 页面结构
页面 frontmatter 包含 pageId、title、type、tags、sources 与 updated。
正文分为 Key Facts 与 Related Pages 等受控章节，关联可使用双链语法。
Wiki 页面是人工审批后的骨架，证据原文仍保存在证据索引中。