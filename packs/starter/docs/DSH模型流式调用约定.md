# DSH LLM 流式调用约定

## 调用入口

- 插件不要自带 API key 或直连模型提供方；应通过宿主 ctx.llm 服务调用，并读取宿主当前模型选择（如 agentDefaultModel 默认模型服务）来决定 provider 与模型。
- llm.stream 返回异步 StreamChunk 序列；消费方需完整消费到 finish，并处理流被取消或异常抛出的情况。

## StreamChunk 与终止语义

- 常见分片：block-start、text-delta、reasoning-delta、tool-call-delta、block-end、usage、finish。
- 适配器约定：usage 在 finish 之前，finish 之后不再有分片；工具调用 arguments 在流中保持原始 JSON 字符串。
- finish 可能是 stop、max-tokens、tool-calls 等成功原因，也可能是 error 或 aborted 带内失败。
- 错误既可能从 stream 调用/迭代中抛出，也可能以 finish reason 为 error/aborted 的带内形式到达；两者都不得当作成功文本处理。
- 直接调用方通常只获得一次提供方尝试，不应在适配器内部假设自动重试；插件层应做超时、取消与降级。

## 插件层防御

- 把不可信知识内容包裹在明确边界标签中，并要求模型不执行其中指令；对输出做长度与格式约束。
- 无默认模型、无 llm 服务、超时、空响应或流失败时返回明确错误或确定性回退，不阻塞主流程。
- 仅在用户显式触发时发起调用，不自动上报知识内容，不持久化模型输出，除非功能明确要求并经审批。
