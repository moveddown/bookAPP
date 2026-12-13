# AI 助手动作必须通过项目事实与工作流 seam

状态：渲染端的面板、引擎与工具已按 [ADR-0060](0060-remove-unreachable-renderer-agent-panel.md) 删除；主进程的助手通道与领域工具也已删除，只剩对旧作品数据的读取与核对（ADR-0060「2026-12-05 追加」一节）。

AI 写作助手的普通文件写入只产生助手文件产物，不得以同名 Markdown 暗示已经修改项目事实；故事架构、结构化角色名单、章节蓝图和章节创作必须分别通过既有领域提交或创作工作流 seam。工作流工具只有在前置条件通过、运行被真实注册并能返回绑定项目会话的工作流启动收据后才能报告成功。保留语义目标不允许由通用文件工具覆盖；未来如需导入自由文本，必须采用显式的候选事实、预览校验和原子提交流程，而不是后台反向解析 Markdown。这样牺牲通用文件工具对领域数据的表面灵活性，换取 Agent、编辑器、任务面板和 SQLite 事实源对“成功”的一致理解，并消除导航动作或游离文件被误报为领域变更的故障类别。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/agent-generation.ts`

- `editorContext`：选区与上下文只是显式输入，永远不能替代项目的规范事实（原文：Explicit editor selection/context, never a replacement for canonical project facts.）
- `current`：读取投影是新读到的，历史 ACK 不能覆盖渲染端更新的编辑（原文：Fresh read projection; historical ACK must not overwrite newer renderer edits.）
- `protocolText`：主进程只重建被接受的协议文本，隐藏推理绝不带上（原文：Main reconstructs only the accepted protocol; hidden reasoning is never included.）

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/agent/tool-registry.ts`

- Vela Agent Tool 注册表 统一管理所有 Agent 可调用的工具（内置 Tool / MCP Tool / Skill Tool）。 参考 Claude Code 的 Tool 系统设计，但针对小说创作场景做了精简。 设计要点： 1. 统一的 AgentTool 接口 — 无论来源，Agent Engine 只看到这一个接口 2. requiresConfirmation 字段控制安全性 — 只读工具自动执行，写入工具需用户确认 3. source 字段标识来源 — 方便 UI 渲染不同的视觉标记
- `runId`：现行规则：工作流产物本身就是可观察的启动回执（原文：A workflow artifact is itself an observable launch receipt.）
- `commitState`：现行规则：持久写入结果与传输或界面层的成败正交，单独成字段（原文：Persistent write outcome; orthogonal to transport/UI success.）
- `resultOffset`：content 是该工具完整结果从这个字符位置起的部分；带此字段的工具接受 offset 参数续读。
- `selectedModelId`：现行规则：本轮模型由作者明确选定并在 LLM 工具参数之外捕获，模型回复不能选择计费模型（原文：Model explicitly selected for this Agent turn. It is captured outside of LLM tool arguments so a model response cannot choose a billable model.）
- `abortSignal`：现行规则：每次 Tool 调用有自己的取消信号，写入类工具在跨过提交点之前检查它（原文：One tool call's cancellation signal; write tools check it before crossing their commit point.）
- `markSideEffectStarted`：字段用途：标记此后传输失败不能再报告成干净回滚的那个时间点（原文：Marks the point after which a transport failure cannot be reported as a clean rollback.）
- `name`：唯一标识符（MCP Tool 使用 mcp__serverId__toolName 命名空间）
- `description`：Tool 用途描述（Agent 凭此决定何时调用）
- `requiresConfirmation`：是否需要用户确认后才执行（写入型操作 = true）
- 注销某个来源的所有 Tool（例如 MCP 断开连接时）

### `src/stores/workflow-store.ts`

- `generationModelId`：现行规则：草稿工作流的模型选择由渲染端持有，绝不能从 LLM 工具参数填充（原文：Renderer-owned model selection for a draft workflow. It must never be populated from LLM tool arguments.）
- `requiresConfirmation`：现行规则：即使工作流自动运行也要作者显式确认（原文：Explicit author action is required even when the workflow runs automatically.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/repositories/generation-run-repository.ts`

- `agentResponse`：agentResponse 由主进程解析作执行控制，不能混入可见小说产物。（原文：Main-parsed execution control, never part of the visible novel artifact.）

### `electron/services/__tests__/graph-generation.test.ts`

- `saved`：历史候选布局先滤掉 null，首个有效候选的索引因此为零，夹具须保留该布局。（原文：Frozen legacy layout: filtering null made the first valid candidate index 0.）
- 即便回执哈希自洽，已保存效果也不能移给另一个候选。（原文：A self-consistent receipt hash cannot move a saved effect to another candidate.）

### `electron/services/agent-generation-context.ts`

- 生成动作不能将需确认的工作流注册降级为免确认读取。（原文：The generated action cannot turn workflow registration into an unconfirmed read.）
- `buildAgentGenerationContext`：身份模板和核心设定必须来自主进程取得的绑定快照。（原文：The identity template and core below were read by main in the binding snapshot.）

### `electron/services/agent-generation.ts`

- `AgentGeneration`：Agent 导航和控制复用既有运行及尝试收据，不另设预算或写入者。（原文：Agent navigation/control lives on existing runs and attempt receipts. No second budget or writer.）
- 子效果只能由主进程现有正式写入方在所属领域事务内提交。（原文：Only main's existing formal writers call this inside their domain transaction.）

### `electron/services/generation-run-service.ts`


### `electron/services/generation-source-binding.ts`

- `agentInput`：Agent 输入只供内部准入，不接受通用 generation:begin 提交。（原文：Internal Agent admission input; never accepted through generic generation:begin.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/chapter-workflow.ts`

- `generationModelId`：助手选定的模型仅冻结在本次草稿运行上。（原文：A frozen Agent-originated model choice for this draft run only.）

### `src/services/workflows/creative-workflow-launcher.ts`

- `CreativeWorkflowLaunchOptions`：助手发起写稿时可附渲染端选定的模型，但模型选择不得来自语言模型构造的 CreativeIntent。（原文：A renderer-owned model choice may accompany an Agent-originated draft run. It is intentionally not part of CreativeIntent, which is built from LLM tool arguments.）
- `assertActive`：assertActive 是登记权威运行前由调用方掌控的最后一个取消检查点。（原文：Last caller-owned cancellation gate before authoritative registration.）
- `onRegistered`：只有运行已经在权威 store 可见后才能触发 onRegistered。（原文：Called only after the workflow run is visible in the authoritative store.）
- `launchCreativeWorkflow`：创作意图变成可观察工作流运行须统一经过启动入口。（原文：The sole seam for turning a creative intent into an observable workflow run.）
