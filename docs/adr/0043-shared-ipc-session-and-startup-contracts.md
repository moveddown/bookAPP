# 跨进程契约：IPC 频道、项目会话、事件总线与启动确认

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`src/shared/ipc-channels.ts`、`event-bus.ts`、`project-session-context.ts`、`project-storage.ts`、`startup-contract.ts` 等文件是渲染进程与主进程之间的类型安全契约。字段上的注释记录了哪些值由主进程签发、哪些由渲染端提供、哪些只作显示。

## 决定

渲染进程只携带授权标识、冻结的会话与受限相对路径，不携带外部绝对路径，也不自行证明来源；身份、来源哈希与预算归主进程。事件与工作流一律带冻结的项目会话，同路径重开后的旧事件必须丢弃。不可变快照用于结算，不回读数据库覆盖编辑器。频道名与参数、返回类型都登记在 `ipc-channels.ts`。下面按文件列出各条口径。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/character-avatar.ts`

- `MAX_CHARACTER_AVATAR_INPUT_BYTES`：项目级角色头像的跨进程契约（原文：Cross-process contract for project-scoped character avatars.）

### `src/shared/desktop-api.ts`

- `AiNovelAPI`：唯一的桌面桥由 preload 暴露，项目授权留在主进程（原文：The single desktop bridge exposed by preload. Project authorization stays in main.）

### `src/shared/event-bus.ts`

- 全局事件总线 — 统一解耦业务层（Service/Command/Workflow）与视图层（React/Zustand） 所有跨模块事件都通过此总线分发，组件不再直接使用 window.dispatchEvent。 事件由 ProjectService 统一消费，驱动 Store 更新，组件只需订阅 Store 数据。
- --- 架构文件单步更新（每步生成完触发） ---
- --- 定稿完成（替代原 vela:finalize-complete） ---
- --- 章节删除收据变化（包括待人工确认和部分清理失败） ---
- --- 规划恢复稿的去留变了（作者放弃了一份） ---
- --- 选区建议的回执送达主进程，运行侧页的恢复列表要重读 ---
- `projectPath`：事件生产者开始操作时冻结的项目路径（只作显示/定位，不是身份）。
- `projectSession`：完整冻结身份；同路径重新打开后旧事件必须被丢弃。
- `projectPath`：启动工作流时冻结的项目路径（只作显示/定位，不是身份）。
- `projectSession`：启动工作流时冻结的完整项目会话。
- `runId`：唯一工作流运行身份，用于排除同项目内的其他并发任务。
- `tabId`：触发定稿的编辑器 Tab；完成事件只能结算这个冻结目标。
- `projectPath`：定稿工作流启动时冻结的项目路径。
- `projectSession`：触发定稿时冻结的项目会话，防止同路径重开后的旧结果落到新会话。
- `draftId`：SQLite 事务中提交的草稿和定稿身份。
- `snapshotContent`：绝不从数据库回读来替换编辑器；只用这个不可变快照结算。
- `source`：定稿来源；批量任务不应弹出单章的“下一章创作”对话框

### `src/shared/ipc-channels.ts`

- IPC 频道定义 — 渲染进程与主进程的类型安全通信契约 所有 IPC 调用都通过此文件定义频道名和参数/返回值类型
- `window:notify-stage`：写作、审稿、修稿、定稿结束时调用；窗口在后台且设置开着时才弹系统通知。
- `autoOpenNextChapterAfterFinalize`：定稿与后处理成功后，打开下一章的创作窗口（默认关闭）。
- `backgroundStageNotifications`：书童在后台时，阶段结束弹系统通知（缺省为开）。
- `ExpectedDraftSource`：渲染端捕获的源草稿契约，由主进程写事务重新校验（原文：Renderer-captured source draft contract revalidated by the main-process write transaction.）
- `exportId`：原样回送在进度事件里：同一窗口可能有上一次导出还没停，界面只认自己这次的。
- `PortableExportPhase`：导出与云备份打包的阶段，按顺序：读取作品、检查、整理、打包。资料被改时整次重来，阶段会从头再走一遍。
- `aiSources`：与 novelConfig 并列，只给设定页用。
- `AppPromptTemplate`：固定 app-data 服务使用的提示词数据；文件位置不由渲染进程决定。

### `src/shared/latest-request-gate.ts`

- `LatestRequestGate`：为同一资源的并发读取提供单调请求序号。 每次 begin 都会使之前的 token 失效，因此较早发起、较晚返回的请求 无法覆盖较新的结果。

### `src/shared/official-homepage.ts`

- `OFFICIAL_HOMEPAGE_URL`：唯一经渲染端批准的外部目的地，绝非渲染端提供（原文：The only renderer-approved external destination. It is never renderer supplied.）
- `getOfficialHomepageOpenError`：失败的固定主页意图的渲染端文案放在共享层，使打包资格能证明确切的用户可见回退，而不是在渲染契约外复制一份字符串（原文：Renderer-facing copy for a failed fixed homepage intent. Keeping this shared lets the packaged qualification prove the exact user-visible fallback rather than reproducing a second string outside the renderer contract.）

### `src/shared/project-overview.ts`

- `revision`：不透明的事实修订号，绝不是文件系统路径（原文：Opaque fact revision. It is never a filesystem path.）
- `setupReady`：设定四项必填（核心大纲、类型、篇幅、目标读者）是否齐全，与流程脊的「设定完成」同一口径。
- `plannedChapters`：规划总章数；0 表示还没定。
- `excerpt`：仅当主进程读取已打开的当前项目时才有（原文：Present only when main reads the already-open current project.）

### `src/shared/workflow-resource-claims.ts`

- `resourceKeys`：此工作流可能改动的资源（原文：Resources this workflow may mutate.）
- `readResourceKeys`：此工作流只读、因此可与其他读者共享的资源（原文：Resources this workflow only reads and therefore may share with other readers.）
- `workflowResourceClaimsConflict`：读者可共存，任何写者与同一逻辑资源的其他读者或写者冲突（原文：Readers may coexist. Any writer conflicts with every other reader or writer of the same logical resource.）

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/ipc-client.ts`

- `getAPI`：获取唯一桌面接口；旧接口不是新运行时的写入后备通道。
- `isCapabilityOrAppDataChannel`：这些请求的授权来自用户选择后由主进程签发的 grant，或固定 app-data 边界； 它们绝不能借用、也不需要当前项目会话。

### `src/stores/appearance-bootstrap.ts`

- 现行规则：这是主进程真正的启动协调器，渲染端的回退永远不能造出 ready（原文：Main's real startup coordinator. Renderer fallback must never manufacture ready.）
- 现行规则：主进程校验发送方、来源与代际，再记录这条回读确认（原文：Main validates sender/origin and generation, then records this read-back acknowledgement.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/generation-failure-copy.test.ts`

- `invokeOverElectron`：渲染端经 Electron 收到的样子：只有 message 过 IPC，前面加上调用通道。

### `electron/controllers/__tests__/generation-remaining-failure-copy.test.ts`

- `invokeOverElectron`：渲染端经 Electron 收到的样子：只有 message 过 IPC，前面加上调用通道。

### `electron/controllers/__tests__/kb-controller-failure-reason.test.ts`

- `shownAfterIpc`：Electron 只把 message 带过 IPC，渲染端看到的是这个外壳。

### `electron/controllers/official-homepage-controller.ts`

- `registerOfficialHomepageController`：打开官网是无参数的固定意图，调用方不能指定地址。（原文：Registers the fixed, no-argument intent for opening the project's official homepage.）

### `electron/controllers/stage-notification-controller.ts`

- `shown`：Windows 上通知对象被回收后点击不再回调，显示期间要留住引用。
- 横幅超时收进操作中心后对象可能已被回收，实例的 click 不再触发；这个回调不依赖实例。

### `electron/controllers/startup-controller.ts`

- 全局数据迁移完成后的世代；还没就绪时为 null。
- `isTrustedStartupSender`：仅允许主框架原始渲染文档确认自己的存储。（原文：Only the original renderer document in the main frame can acknowledge its own storage.）

### `electron/electron-env.d.ts`

- `VITE_PUBLIC`：VITE_PUBLIC 根据运行环境指向 dist 或 public。（原文：/dist/ or /public/）
- `Window`：Window 上的渲染端能力由 preload.ts 暴露。（原文：Used in Renderer process, expose in `preload.ts`）

### `electron/ipc-handlers.ts`

- `registerIPCHandlers`：注册所有 IPC 通道 — 在主进程启动时调用 (采用多控制器路由模式，解耦各个模块的庞大逻辑)

### `electron/ipc/__tests__/handle.test.ts`

- `rejectedAfterIpc`：Electron 只把 message 带过 IPC，渲染端看到的是这个外壳。

### `electron/ipc/handle.ts`

- `handle`：注册 IPC 处理器的唯一入口。没登记的失败，原文和堆栈只写主进程日志，渲染端拿到 IPC_HANDLER_FAILED。 每次调用时才取 ipcMain.handle：main.ts 启动时用慢调用日志和 guardIpcRegistration 替换了它。
- `guardIpcRegistration`：之后经 ipc 注册的处理器，不是 handle() 发起的，交给 onUnlisted，连同这次用的原注册方法（handle 或 handleOnce）。 拦的是 ipc 对象本身，经 electron['ipcMain'] 或注入的 ipc 注册的同样被拦。
- `rejectUnlistedIpc`：打包版降级为套上 handle() 的失败处理再注册，避免已发布应用因漏登记而打不开。

### `electron/main.ts`

- Electron 41 在部分 Windows 环境中无法启动受限 GPU 子进程（0xC0000135）， 随后会触发 Chromium 的致命检查。仅放宽 GPU 子进程，保持 renderer 隔离策略不变。
- 诊断窗口没有编辑器或业务关闭响应者，因此无需安装关闭守卫。（原文：A diagnostic-only window has no editor and no business close responder.）
- 普通窗口、默认配置写入和业务控制器均须晚于全局准入。（原文：No ordinary renderer, default config writer, or business controller precedes this gate.）

### `electron/mcp/mcp-ipc-bridge.ts`

- MCP IPC 桥接 在 Electron 主进程注册 MCP 相关的 IPC 处理器， 让渲染进程能够通过 IPC 管理和调用 MCP 服务器。
- `registerMCPHandlers`：注册所有 MCP IPC 处理器 在 main.ts 中调用

### `electron/preload.ts`

- AI Novel Preload Script — 安全地暴露 IPC 通信能力到渲染进程 通过 contextBridge 暴露类型安全的 API，避免直接暴露 ipcRenderer

### `electron/services/ipc-slow-call-log.ts`

- `installIpcSlowCallLog`：之后注册的每个 invoke 处理函数都计时：同步段（调用到处理函数返回）超过阈值，写一行通道名和耗时。 主进程被同步段占住时整个应用假死，异步等待不占主进程，所以不计。 异步处理函数在 await 之后的同步段也会占住主进程，单个调用的计时看不到它； 所以另按 EVENT_LOOP_SAMPLE_MS 采样事件循环，迟到超过阈值时写一行迟到多久，和这一段里开始或结束的通道： 结束前的最后一个同步段落在这一段里也算；整段都在等待的通道没占主线程，不算。

### `electron/services/worker-electron-stub.ts`

- `stubElectron`：worker 线程没有 electron 内置模块，打包后也没有 npm 的 electron 包。主进程这边有模块在加载时 import 了 electron， 只在主进程里调用它的 API；这里把它解析成同名导出全为 undefined 的空模块，真调用到会直接报错。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/layout/use-window-close-guard.ts`

- `useWindowCloseGuard`：主进程关窗前发来 window:close-requested，渲染端必须回复，否则窗口关不掉。 App 在外壳之外调用一次，外壳渲染出错时也照样回复；外壳只负责呈现确认对话框。

### `src/services/workflows/__tests__/plot-outline-source-changed.test.ts`

- `commit`：写库通道把已登记的码收成失败值（db-controller 的 MUTATING_DATABASE_CHANNELS），不会让 invoke 拒绝。
