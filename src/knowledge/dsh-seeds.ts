/**
 * DSH（DeepSeek Harness）官方文档离线学习摘要（4 篇）：插件生命周期、配置热重载、工具契约、LLM 流式契约与服务边界。
 * 来源：deepseek-ai/deepseek-harness 官方仓库 docs/ 与 dsh-plugin-dev-kb 镜像（MIT）；内容为原创中文归纳。
 * 整理日期：2026-12-21。
 */
import type { OfflineKnowledgeSeed } from "./seed-types";

export const DSH_OFFLINE_SEEDS: readonly OfflineKnowledgeSeed[] = [
  {
    id: "dsh-plugin-lifecycle",
    category: "dsh",
    title: "DSH 插件结构与生命周期",
    sourceUrl:
      "https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-tutorial/02-lifecycle-and-effects.zh.md",
    siteDomain: "github.com/deepseek-ai/deepseek-harness",
    capturedAt: "2026-12-21",
    text: `# DSH 插件结构与生命周期

## 插件模块形态

- DSH 插件运行在 Cordis 插件容器中，通常导出 name、inject、Config、apply 四个符号。
- inject 声明必需服务，容器据此决定加载顺序；可选服务不要写入 inject，而应在调用点通过 ctx.get 获取并做能力缺失降级。
- apply 在配置校验通过后执行，用于注册工具、命令、事件监听、Web 路由与提示词上下文。

## Effect 与资源释放

- 通过 Cordis API 创建的注册（工具、监听、路由等）属于 effect，会在插件卸载时自动撤销。
- 定时器、连接、文件 watcher 等非托管资源必须包在 ctx.effect 中并返回 disposer。
- 插件可能因配置变更、热重载、显式释放或依赖服务消失而卸载；apply 内不得假设自己只会运行一次。
- 异步清理应按依赖逆序执行并等待在途任务收敛，避免卸载后仍写入存储或触发宿主回调。

## 失败隔离

- 单个可选服务缺失、路由注册失败或工具注册失败不应阻塞其他能力；记录 degraded 原因并在状态中暴露。
- 顶层模块求值阶段避免副作用；所有注册放在 apply 中，保证 HMR 重新求值时可重复执行且不泄漏。`,
  },
  {
    id: "dsh-config-hmr",
    category: "dsh",
    title: "DSH 插件配置与热重载",
    sourceUrl:
      "https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-tutorial/05-config.zh.md",
    siteDomain: "github.com/deepseek-ai/deepseek-harness",
    capturedAt: "2026-12-21",
    text: `# DSH 插件配置与热重载

## 配置校验

- 插件通过 Config schema 声明配置；Cordis 在调用 apply 之前校验配置块。
- 配置非法会使插件加载失败并给出明确错误，因此不应依赖“先启动再用坏配置运行”的模式。
- 默认值应写入 schema，使宿主配置文件只保留用户显式覆盖项。

## 热更新语义

- 标记为 volatile 的配置字段可在不卸载插件的情况下实时生效；读取方应每次通过访问器获取最新值。
- 非 volatile 字段变化会触发插件重载：旧实例被卸载、effect 释放，再以新配置重新 apply。
- 热重载与模块 HMR 会重新求值模块并重新挂载；模块级可变状态不可作为可靠缓存，持久状态应放入存储或宿主服务。
- 重载期间应保证幂等：重复注册不产生重复监听或重复待处理任务。

## 兼容与验证

- 插件声明宿主版本时优先只设下界、不人为设置上界；对可选能力使用运行时探测并降级，而不是要求固定宿主版本。
- 以隔离的数据目录和宿主 Home 做启动、重载、卸载与恢复测试，验证状态不丢失、无残留进程/定时器/路由。`,
  },
  {
    id: "dsh-tools-contract",
    category: "dsh",
    title: "DSH 工具注册与执行契约",
    sourceUrl:
      "https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/tools.zh.md",
    siteDomain: "github.com/deepseek-ai/deepseek-harness",
    capturedAt: "2026-12-21",
    text: `# DSH 工具注册与执行契约

## 工具定义

- DSH 工具流水线围绕 ToolDefinition 工作：工具名、描述、参数 schema、execute 执行函数、输出 schema 与 UI 展示投影。
- 通过 ctx.tools.register 注册的工具属于 effect，插件卸载时会自动注销，避免热重载后重复注册。
- 参数与输出应使用受控 schema 校验，不仅用于给模型生成调用说明，也用于执行入口的防御式验证。

## 执行与返回

- execute 应返回结构化、可序列化且体积受控的结果；面向模型的文本投影应明确失败原因与可执行修复建议。
- 工具失败应返回稳定的错误码/消息，不向模型或 UI 泄露堆栈、密钥、绝对路径或宿主内部对象。
- 长耗时或可取消操作应接受并传递 AbortSignal；外部取消、超时与资源清理要闭环。
- 权限声明遵循最小化原则：网络、子进程、凭据等能力应在插件清单中显式声明，运行期再探测宿主是否提供对应服务。

## 可测试性

- 将领域逻辑与宿主适配层分离，使工具可在内存索引、临时存储与注入假服务下单独测试。
- 覆盖正常路径、参数越界、能力缺失降级、取消、并发调用与卸载中断。`,
  },
  {
    id: "dsh-llm-stream",
    category: "dsh",
    title: "DSH LLM 流式调用约定",
    sourceUrl:
      "https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/llm-streaming.zh.md",
    siteDomain: "github.com/deepseek-ai/deepseek-harness",
    capturedAt: "2026-12-21",
    text: `# DSH LLM 流式调用约定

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
`,
  },
];
