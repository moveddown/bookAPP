# 删除作者已打不开的智能体面板与渲染端智能体引擎

2026-12-05，#983。部分取代 ADR-0008。

状态：已接受。

## 背景

2026-10-11 维护者定「只隐藏聊天，代码保留」（`docs/research/ux-audit-1.2.2-preview-20261011/req-hide-ai-chat.md`），ADR-0008 与 ADR-0021 据此写明代码与 seam 保留，并约定真要删代码时再写新 ADR 取代 ADR-0008。2026-10-17 删除旧外壳（bbbf49850，#362）时，`AIPanel` 唯一的挂载点随之删除。此后作者在任何界面都打不开智能体面板。

## 决定

维护者 2026-12-05 定「确认不可达就删」。从渲染端与主进程的全部生产入口（`src/main.tsx`、`electron/main.ts`、`electron/preload.ts`、两个 worker）按 import 闭包计算，`AIPanel` 和它独占的代码都不在可达集内，渲染端构建产物里也没有面板独有的文案。以下代码整块删除：

- 面板组件：`src/components/panels/AIPanel.tsx` 与 `src/components/panels/agent/`，以及只被它们使用的 `MenuItem`、`useOutsideClick`、`utils/time`、`styles/agent-tools.css`。
- 渲染端智能体引擎：`agent-engine`、`context-builder`、`intent-router`、`src/services/agent/tools/` 下全部内置工具、`project-fact-targets`。
- 只为面板存在的 store：`agent-store`、`mcp-store`。

`propose_novel_config`、`propose_chapter_blueprint` 不带 `agentToolAction` 的直写分支随工具文件一起删除。注册它们的 `registerBuiltinTools` 与按名字执行工具的引擎都已不可达，@ 引用预取也在被删的 store 里。

不补替代入口。生成蓝图、填充配置、启动创作、检索知识库、绑定写作技能都已有页面按钮。

## 仍然成立的部分

ADR-0008 中主进程对旧助手数据的约束继续成立，见下一节。`skill-registry` 与它引用的 `tool-registry` 仍被设置页的写作技能使用，保留。

## 2026-12-05 追加：删除面板留下的无调用方代码（#983）

维护者 2026-12-05 定「确认不可达就删」。在 origin/master f04ac0989 的构建产物里，渲染端只剩两处提到 `agent-generation:`：`ipc-client` 的通道前缀判断，和启动器里以 `agentToolAction` 为条件的分支，而没有任何生产调用方传 `agentToolAction`。据此删除：

- 主进程 8 个 `agent-generation:*` 通道、它们的登记与 `ipc-client` 前缀；`AgentGeneration` 的开始、读取、续跑、执行一轮、认领与完成工具、登记工作流、提交领域工具、记子运行与开门时的工具状态清扫；`agent-domain-tool-effect.ts`；生成运行服务里的助手协议投影与 `agent-response-protocol.ts`；`BeginGenerationRequest.agentWorkflowRegistrationId`。
- 渲染端 `agent-generation-client.ts`、`AgentExecutionContext` 的 `agentToolAction` 与 `agentGeneration`、工作流 store 的 `agentWorkflowRegistration` 与 `agentWorkflowRegistrationId`。
- `project-transition.ts`：登记函数没有调用方，草稿集合恒为空；项目切换只保留编辑器草稿那一半。
- 设置页「提示词模板」不再列出「AI 写作助手身份」。作者磁盘上已保存的全局或项目文件不删，照常读入、不列出、不报错；没有删数据的迁移。

以下仍有调用方，保留：

- `AgentGeneration.withChildEffect` 包着角色批准与草稿提交。非助手子运行直接执行；旧作品里由助手发起的子运行仍按助手会话来源核对。
- `generation-source-binding` 对 `agentInput`、`agentContext`、`agentWorkflowRegistrationId` 的处理、`agent-generation-context.ts`，以及内置的助手身份模板。旧运行重建来源时把旧清单原样喂回再深比较，删掉会让旧运行一律判为来源已变。
- 主进程对 `agent-round` 的拒绝守卫与账本识别。`run-olddata` 场景改为从夹具直写一条旧助手运行，验证打开这类作品不报错、运行侧页不列出、库里的对话内容不变。

`withChildEffect` 对旧助手子运行的来源核对，现在只为已不存在的助手会话记账。删掉它会放行原先被拦下的旧恢复稿提交，属于作者可见的行为变化，另行判断。
