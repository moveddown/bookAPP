# 项目根目录与项目会话租约

项目身份由稳定的项目 ID、经真实路径解析的项目根目录和每次打开新发放的项目会话租约共同构成；裸路径只表示位置，不再授予写入或删除权限。所有项目级 IPC、工作流、知识库、文件操作和删除请求必须关联主进程签发的有效租约，同一路径重新打开也会使旧租约失效。打开现有项目必须先执行无副作用探测，只有具备有效项目清单或符合受控旧项目迁移条件的目录才能成为项目根目录；删除只接受已验证项目的当前租约，绝不接受任意路径。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/ipc-channels.ts`

- `ProjectSessionContext`：一次打开项目时由主进程签发并冻结的跨进程会话身份。 projectPath 仅用于主进程的规范根目录校验，不能单独授予访问权限。
- `sessionLease`：主进程签发；仅与 id 组合为会话凭据，path 不是授权。

### `src/shared/project-format.ts`

- `CANONICAL_PROJECT_DIRECTORY`：清单、物理存储与 SQLite schema 版本是三个独立契约（原文：Manifest, physical storage, and SQLite schema versions are separate contracts.）

### `src/shared/project-paths.ts`

- 项目目录结构常量 全量 DB 化后，项目根目录只剩下： 1. 定稿后的 .txt 投影文件 2. .ai-novel 隐藏目录（包含数据库与模板）
- `CoreResourceKey`：虚拟 DB 资源不是文件系统能力，旧输入只读（原文：Virtual DB resources are not filesystem capabilities. Legacy input is read-only.）

### `src/shared/project-session-context.ts`

- `isProjectSessionContext`：冻结的项目会话在 IPC 与工作流状态间传输的运行时边界，授权仍归 ProjectAccess（原文：Runtime boundary for a frozen project session transported across IPC and workflow state. Authorization remains the responsibility of ProjectAccess.）
- `projectPathKey`：Renderer 侧的 Windows 路径身份键。 这里刻意不访问文件系统：它只消除 UI 状态中大小写、分隔符、`.`/`..` 与尾部分隔符 带来的等价路径漂移。真正的符号链接/短路径/磁盘大小写规范化仍由主进程 ProjectAccess 的 canonical root 校验负责。
- Windows 扩展长度路径与普通路径语义相同，去掉设备前缀后保留 UNC，权威 IO 规范化仍归主进程（原文：Windows extended-length paths are semantically the same project path for renderer-state comparison. Preserve regular UNC paths after removing the device prefix, while leaving the main process to perform authoritative IO canonicalisation.）
- `protectedSegments`：UNC 共享根不能被词法 .. 越过（原文：A UNC share root is `\\server\\share`; do not let a lexical `..` escape it.）
- `setActiveProjectSessionContext`：Renderer 唯一的当前会话登记处；写入时复制并冻结，避免异步任务借用后续会话。

### `src/shared/project-storage.ts`

- `MIGRATION_IDS`：仅业务 ID，数字 PRAGMA 版本属于 electron/migrations/registry（原文：Business IDs only. Numeric PRAGMA versions belong to electron/migrations/registry.）
- `assertDistinctStorageRoots`：证明必须来自主进程的 realpath、reparse 与能力探测，绝非渲染端断言（原文：Proofs must come from main's realpath/reparse/capability probe, never renderer assertions.）
- `sourceCurrent`：允许的内容来源须从恢复的资产重新校验，不是旧的执行收据（原文：Exact allowed content source revalidated from restored assets, not an old execution receipt.）
- `reservedTokens`：未知派发保留其旧负债，恢复从不释放或重发（原文：Unknown dispatch retains its old liability; restore never releases or resends it.）
- `mayReplayTransferredExecution`：导入的历史不是模型、正式提交、outbox、导入或发布能力（原文：Imported history is not a model, formal-commit, outbox, import or publication capability.）
- 每个导入的执行无论记录状态都保持不可重放（原文：Every imported execution remains non-replayable, regardless of its recorded status.）

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/agent/skill-registry.ts`

- `projectSession`：项目级 Skill 必须绑定其加载时的完整项目 lease。
- 从当前项目边界内加载 Skills。 项目路径仍须通过项目会话在主进程重新校验。

### `src/services/agent/tool-registry.ts`

- `projectPath`：工具执行时冻结的来源项目路径，仅用于显示和一致性检查，不单独授予权限。
- `projectSession`：产物必须绑定产生时的完整项目会话；旧 lease 产物不能在重开后复用。
- `AgentExecutionContext`：现行规则：agent 循环或直接 Tool 调用前捕获不可变的项目身份，内置项目工具必须用它而不是现查渲染端活动租约（原文：Immutable project identity captured before an agent loop or direct tool call. Built-in project tools must use this context instead of looking up a new renderer active lease while they are executing.）

### `src/services/generation/generation-runtime.ts`

- `projectSession`：现行规则：项目身份由调用方在任何异步租约工作之前捕获（原文：Project identity captured by the caller before any asynchronous lease work.）

### `src/services/ipc-client.ts`

- `invokeWithProjectSession`：工作流/工具在启动处冻结会话后，必须使用此入口而不是重新读取 currentProject。

### `src/services/project-service.ts`

- `isProjectSessionCurrent`：现行规则：项目范围的事件与打开工作归完整冻结的会话所有，不单按路径，重开同一文件夹产生新租约并使旧事件与结果全部成空操作（原文：Project-scoped events and opening work are owned by the complete frozen session, never by a path alone. Reopening the same folder produces a new lease and must make every old event/result a no-op.）
- `onProjectOpening`：主进程已经成功切换项目、renderer 即将发布新的 currentProject 前调用。 先解除角色数组与旧项目的绑定，避免新项目页面短暂复用旧项目数据。
- 正常关闭只清理对应项目，保留其他项目的未保存草稿。
- 数据库状态未知且 renderer 已无项目身份时，不能保留任何可编辑 Tab。
- `disableProjectBindingsPreservingDrafts`：数据库身份异常时解除可写数据绑定，但保留用户尚未保存的标签页和后台草稿。 项目身份被清空后，这些标签页不会进入编辑器；恢复项目后仍可由用户处理。

### `src/services/prompt-templates.ts`

- `promptCatalog`：项目覆盖按 lease 缓存。每次打开项目都发新 lease，读取时用 `isCurrent` 与缓存 owner 比对，绝不沿用旧 lease 的覆盖；关闭项目不需要另行清缓存（#883）。

### `src/stores/__tests__/character-project-context.test.ts`

- 断言前提：B 取得新租约，所以不等 A 的过期身份变更（原文：B obtains a new lease, so it does not wait for A's stale identity mutation.）

### `src/stores/__tests__/explicit-editor-store-dirty.test.ts`

- A 的完成回调已失去 lease，不能替 B 清理或改写 A 的待保存草稿。

### `src/stores/__tests__/project-close-lifecycle.test.ts`

- `projectSession`：现行规则：打开工作必须拿到与后续 IPC 和事件处理相同的不可变身份，单凭路径相同会让同目录重开的新租约接受过期工作（原文：Opening work must receive the same immutable identity that later IPC and event handlers use. A matching path alone would allow a same-directory reopen with a newer lease to accept stale work.）

### `src/stores/character-store.ts`

- `dataProjectKey`：当前 characters 数组实际归属的项目；为空时禁止任何角色写操作。

### `src/stores/draft-store.ts`

- `beginProjectLoad`：现行规则：在发布新打开的项目之前先解除旧项目数据的绑定（原文：Unbind old project data before publishing a newly opened project.）

### `src/stores/editor-discard.ts`

- `discardAndCloseEditorTab`：放弃一个可见编辑器的修改，并在恢复对应已保存基准后关闭它。 后台账本按项目删除；其他项目的草稿不受影响。
- `discardCurrentProjectEditorChanges`：放弃当前项目的全部未保存编辑。 普通 Tab 通过关闭来丢弃组件内状态；不可关闭的固定 Tab 则恢复已保存内容并清除 dirty。角色、配置和章节蓝图的后台账本按项目清理，其他项目草稿保持不变。

### `src/stores/editor-store.ts`

- `projectKey`：伪协议资源所属项目；用于隔离同一路径在不同项目中的编辑草稿。
- `projectSessionLease`：打开/定稿时冻结的项目会话租约；同一路径重开不能复用旧 tab 的完成事件。
- `clearProjectTabs`：只清理指定项目的 Tab 与后台草稿，保留其他项目的未保存内容。

### `src/stores/navigation/stage-store.ts`

- `session`：这份数据属于哪次打开；同一路径重新打开是新的会话，旧数据不能当新的用。

### `src/stores/project-store.ts`

- `withOpeningNotice`：长篇打开要等一会儿，第一次在新版打开还要升级；开得快时不弹，免得提示一闪而过。
- `ProjectNotice`：停用项目的提示要等清理结束才弹出，弹出时才按当时的界面语言写。
- `toPlainProjectData`：从 currentProject 中提取纯净的 ProjectData 字段， 防止 Zustand 状态中混入非序列化属性导致 Electron IPC structured clone 挂起。
- `sameRendererProject`：UI 身份比较可容忍 Windows 路径表现差异；写入授权仍必须依赖 frozen lease。
- `recentProjectsLoaded`：这次启动已经读到过一次最近项目；读到之前空列表不代表书架是空的。
- `projectSessionEpoch`：每次成功打开项目都递增；同一路径重开也属于新的渲染进程项目会话。
- 创建与打开共享同一渲染进程请求序列。若等待工作流退出期间已有更新的 打开/创建请求提交，或当前项目已经变化，旧创建请求不得再切换主进程数据库。
- 作者点的入口已先确认并收起设置页；外部打开请求、新建后自动打开到这里时设置页可能还开着，换作品会卸载它、丢掉输入。 确认完才领请求序号：确认框开着时被拒的请求不能让还在等确认的那个失效。
- 同一路径重开同样会签发新 lease；旧工作流必须先退出，不能因路径相同而漏掉。
- 必须先解除第二层数据与旧项目的绑定，再向界面发布新项目身份。
- 此后渲染进程已经提交返回项目；过期状态只影响派生视图，可以安全退出。
- `leftThisProject`：每个提示框都画在先弹的上面，所以等作者关掉前一个再弹下一个：报错最先看到。 按会话比：换书失败也会推进请求序号而这本书仍开着，同一会话保存也会换对象。
- 读不到也算读过：书房据此显示空书房，而不是一直停在等待里。
- 删除失败后主进程数据库也未能恢复，继续保留可写界面会制造 “看似打开、实际无数据库”的危险半状态。先解除所有项目绑定。
- 任何 currentProject 提交都会同步刷新 IPC 的默认会话；工作流另行持有自己的冻结副本。

### `src/stores/workflow-store.ts`

- `projectSession`：工作流启动时冻结的 IPC 会话，禁止在执行器内重新读取 currentProject。
- `projectSession`：工作流来源会话。缺失、过期或与项目路径不匹配的定义必须在执行前被拒绝， 禁止按路径借用当前项目的新 lease。
- 现行规则：缺少会话的旧定义在加入活跃运行或执行项目级副作用之前就拒绝，绝不按路径匹配借用 currentProject 的租约（原文：Runtime callers can still deserialize a legacy definition that predates the required TypeScript field. Reject it before adding an active run or executing any project-level side effect; never borrow currentProject's lease based on a matching path.）

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/__tests__/project-session-gate.test.ts`

- 断言前提：同一项目根重新打开也必须使先前异步工作失效，夹具里看不出为什么要用同根（原文：Same project root, but a new open must invalidate all prior async work.）

### `src/components/editor/__tests__/chapter-card-draft-ledger.test.ts`

- 断言前提：路径只是位置，读写还要绑定冻结的项目 id 与租约，同路径重开才不会把旧工作用到新会话（原文：A path is only a location. The editor must bind reads/writes to the frozen project ID + lease as well, so a same-path reopen cannot apply stale work to the new session.）

### `src/components/panels/llm-data-request-gate.ts`

- `LLMDataRequestGate`：BottomPanel 模型统计的提交门禁：路径相同但 lease 已更新也必须视为过期。

### `src/components/project-session-gate.ts`

- `captureProjectSession`：规则：异步 UI 工作开始前冻结完整会话身份，只比路径不够，同目录重开会拿到新租约并使旧操作失效（原文：Freeze the rendered project's complete session identity before starting async UI work. A path is deliberately insufficient: reopening the same directory obtains a new lease and must invalidate the old UI operation.）
- `isProjectSessionCurrent`：契约：只有项目 id 与租约都仍有效才为真（原文：True only while the exact project id + lease remains active.）
- `isProjectSessionPath`：契约：只用于把事件载荷对到会话，不把路径当租约（原文：Safe for matching an event payload to a session without treating a path as a lease.）

### `src/components/run/use-model-calls.ts`

- `useModelCalls`：这部作品最近的模型调用记录，每 2 秒刷新一次。数据与读取时的会话绑在一起： 旧请求晚到也不会显示到新会话，界面上永远只有当前会话的统计。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/fs-controller-project-boundary.test.ts`

- `testFileSystem`：夹具暴露租约核验时机，并保留 Windows 句柄替换前的提交边界。（原文：The production controller has no Node fs fallback. This seam makes the lease timing visible while preserving the same beforeReplace commit boundary that the Windows handle helper exposes.）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- `confirmedProjectPath`：确认框冻结项目 A 后主库可能切到 B，接受操作仍须按冻结身份校验。（原文：The renderer freezes A before showing the confirmation. By the time the user accepts, the main-process database is already bound to B.）

### `electron/controllers/__tests__/project-controller-context.test.ts`

- #702：长篇升级要半分钟，放在 worker 里跑；期间旧书照常开着，验完才换库。
- 即便路径一致，再次打开也会签发新租约并使旧操作快照失效。（原文：Same root, but a later open has already issued a new lease. The old operation's snapshot is no longer trusted even though its path matches.）
- `shmStillMapped`：#702：强杀书童后马上重开，旧进程还没拆掉 project.db-shm 的映射段，SQLite 首个连接截断它时报这个错。

### `electron/controllers/character-avatar-controller.ts`

- 返回头像服务之前必须校验事件、作品号、租约和规范根目录。（原文：Must validate event + projectId + leaseId + canonical root before returning.）

### `electron/controllers/db-controller.ts`

- `lease`：导出 worker 还在读这本书时不能关库；等它停完后作品可能已换或被重新打开，路径和会话都再核对一次。 导出登记用的是会话作品根；传入路径的大小写可能与它不同。

### `electron/controllers/finalization-controller.ts`

- `registerFinalizationController`：#23 的窄 IPC 边界。这里不复用 db-controller 的路径兼容调用，也不向 shared IPC 增加宽泛路径 API；每个动作都必须带 #21 的当前项目会话并由 ProjectAccess 重新验证。

### `electron/controllers/kb-controller.ts`

- 所有 kb:* 操作需携带同一冻结会话；选择文件仍是外部授权能力。

### `electron/controllers/project-controller.ts`

- `FILES_BUSY_RETRY_MS`：SQLite 3.53 的 Windows 实现截断不了别的进程还映射着的 project.db-shm，报 SQLITE_IOERR_TRUNCATE。 强杀书童后旧进程先放开锁、过一会儿才拆映射，这段空档里打开就会撞上；失败的那次不改作品文件。
- `stopExportsOfClosingProject`：换库前等当前这本书的在途导出停完：worker 还在读它时关库，会读到半关的库。
- `TrustedProjectRollbackSnapshot`：回滚只使用变更前主进程核准的状态，渲染端记忆的路径仅供响应展示。（原文：A rollback boundary may only use authority observed and validated by the main process before this create/open operation changes the database. The renderer's remembered path is response metadata, never restoration input.）
- `sameRecentProjectPath`：最近项目是导航元数据，删除后目录可能已经不存在，不能只依赖 realpath。 用主进程 canonical root 优先，失败时退回与渲染端一致的 Windows 词法路径键。
- `assertRequiredProjectSession`：项目配置读写必须显式携带当前会话租约，路径本身不是授权。
- 回滚快照缺失、过期或恢复失败时，不能留下指向半切换项目的数据库或租约。 close 先于 invalidate，避免后续 IPC 将旧租约误认为仍可写。
- `activeSession`：同路径重开也会更换租约，产生文件或数据库副作用前须验证冻结租约。（原文：A matching path is not enough: reopening it creates a fresh lease. Check the frozen lease before any filesystem/database side effect.）
- 首次启动没有旧项目可恢复。创建只负责落盘，因此显式关闭刚创建的 数据库并清空租约，保持 renderer 随后调用 project:open 前的中立态。
- `registerRecentProject`：最近项目导航元数据的唯一写入口。
- `databaseState`：创建只提交磁盘数据；渲染进程随后通过同一串行队列执行打开。 在此之前恢复旧项目，避免主进程与仍显示旧项目的界面身份分裂。
- 让已经发出的后续打开请求先登记身份，避免旧请求抢先切换全局数据库。
- `projectPath`：最近项目条目是主进程管理的引用，不能用于授权任意路径。（原文：Persisted recent entries are main-owned project references, not arbitrary path authority.）
- `verified`：重开当前这本时主进程正持有它，不另起 worker 校验（它已是当前版本）。
- 校验期间旧书照常开着、可能又起了导出，所以紧挨换库再停。
- 等待期间别的请求要看到一本开着的书：先回到打开前的状态再等。
- `folderName`：如果是从空目录新建并打开，尝试初始化
- 初始化与读取期间若同步触发了更新请求，旧事务必须恢复渲染进程仍展示的项目。 此处不再主动让出事件循环，避免其他项目级进程通信观察到尚未提交的数据库连接。
- 保存/更新项目配置 注意：这个接口前端可能还传入许多小说配置字段，需要映射到数据库。
- 最近项目是导航便利数据，不属于项目核心提交。写入失败不能把已经 已提交的数据库保存即使被误报为失败，也不能让渲染进程保留过期草稿。
- 项目配置更新遵循相同规则。
- 在途导出占着知识库闸门和源库句柄，先停掉再关库删目录；等待期间作品可能被切走、目录可能被换，停完按删除授权重新核对。
- `directoryDeleted`：删除目录是不可逆提交点。rmSync 即使抛错也可能已经完成删除， 因此必须以磁盘事实决定返回语义，而不是只看异常。
- 删目录时没占着打开队列，期间可能已经开了另一本书。

### `electron/database.ts`

- `initProjectDatabase`：已有项目须先完成验证，再取得可写句柄或执行会话隔离。（原文：Existing projects are verified before acquiring a writable handle or fencing.）
- `content`：句柄还未执行语句时未开启 WAL，先比对身份才能在拒绝时安全关闭而不触发检查点。（原文：Compare before any statement: an unused handle has not opened the WAL, so closing it on refusal cannot checkpoint.）
- `onProjectDatabaseBeforeClose`：主进程所有者须同步记录暂停或取消并停止调度，关库前由外层等待异步工作结束。（原文：Main owners must synchronously persist pause/cancel and stop new dispatch. Async work must be awaited by their own outer lifecycle before asking to close.）
- `closingDatabase`：先清进程可见身份再关原生句柄，关闭失败也不会继续使用半关闭的库。（原文：Clear the process-visible identity before closing the native handle. If the close itself throws, callers still fail closed instead of treating a half-closed database as the active project.）
- `fenceProjectSession`：会话所有权的更新独立于数据库结构迁移。（原文：Session ownership changes are separate from schema migration.）

### `electron/migrations/baseline-schema.ts`

- 打开项目划分新会话，旧句柄持有的运行必须先隔离才能由新渲染层恢复。（原文：Opening a project database is a process/session boundary. Any persisted running owner belonged to the previous handle and must be fenced before a new renderer can resume the run.）

### `electron/repositories/generation-run-repository.ts`

- 在开始操作时捕获已准入的项目句柄，防止换书将未完成写入导向新库。（原文：Capture this project's admitted handle once. A later project switch must never redirect in-flight generation writes into another DB.）

### `electron/repositories/project-core-repository.ts`

- 初始化项目配置（创建项目时调用）

### `electron/services/__tests__/chapter-trash.test.ts`

- `otherProject`：另开一部作品 B（模拟复制出来的作品：收据或定稿 ID 与 A 相同），返回它的根目录。

### `electron/services/__tests__/generation-source-binding.test.ts`

- 主进程在**会话-1** 捕获；项目 id 与会话无关，租约不进身份。

### `electron/services/__tests__/project-access.test.ts`

- Windows 可把临时父目录的 8.3 短名展开，项目身份须按规范根比较。（原文：Windows may canonicalize a temporary parent from its short (8.3) form to its long form. Project identity is the canonical root, not spelling.）

### `electron/services/__tests__/project-open-verification.test.ts`

- `unfinishedProject`：新建作品建库中途失败或被强杀：清单写好了，库文件是空的或还没建出来。

### `electron/services/chapter-deletion-service.ts`

- 排队等到的工作开始前、跨过 await 之后，都要确认打开的还是发起它的那部作品；作品换了就拒绝，不碰另一部作品的库。 清理中途被拒时，原作品的收据停在待续跑，重新打开后照常重试（清理本身是幂等的）。

### `electron/services/character-asset-service.ts`

- `storageRoot`：角色资产根须是会话解析器已授权的规范 .ai-novel 目录。（原文：Explicit canonical .ai-novel root authorized by the session resolver.）

### `electron/services/finalization-service.ts`

- `projectRoot`：已由 ProjectAccess 验证并 canonicalize 的项目根目录。
- `projectRoot`：已由 ProjectAccess 验证并 canonicalize 的项目根目录。

### `electron/services/project-access.ts`

- `ProjectRootRequiredError`：所选目录缺少有效项目清单或可信旧版指纹。
- `ProjectSessionStaleCode`：请求携带的会话已被换开或重开的作品取代；属于预期竞态，不是故障。 租约不符、声称的项目根不符、主进程当前数据库不符分开记码，便于反馈定位；界面按同一种情况说明。
- `ProjectSessionCredential`：渲染层只传递租约的公开凭证，不取得以规范根路径直接授权的能力。（原文：Renderer-visible portion of a lease. #21 can pass this through additional project-level IPC channels without exposing the canonical root as authority.）
- 主进程返回冻结租约副本作为回滚候选，真正使用前仍须核对当前会话。（原文：Capture the main-process lease currently trusted for a rollback boundary. The caller receives a frozen copy so it cannot mutate the authority kept by this service; it must still call assertCurrentSession before using it.）
- 验证 IPC 携带的完整项目会话上下文：租约、声称的项目根和主进程当前数据库 必须全部指向同一个 canonical root。路径从不单独构成授权。
- `projectAccess`：主进程唯一租约登记处；后续业务 IPC 通过 assertCurrentSession 逐步迁移。

### `electron/services/project-archive-service.ts`

- 排队等闸门期间作品可能被关掉或换掉，取快照前重查。

### `electron/services/project-data-locator.ts`

- `getNewProjectDatabasePath`：新建项目时验证规范身份只允许确定新库位置，不授予数据库访问权。（原文：New-project creation checks the canonical identity, but grants no DB access.）
- `activateCanonicalProjectData`：业务存储准入必须执行真实只读 SQLite 验证，形状或清单本身不足以授权。（原文：Admission always performs the real read-only SQLite verifier; shape-only objects or a forged manifest cannot grant a business storage locator.）

### `electron/services/project-format-migration.ts`

- `databaseName`：数据库名和规范清单定位由唯一中央所有者验证提供。（原文：Validated canonical manifest/DB locator, supplied by the single central owner.）

### `electron/utils/project-context.ts`

- `assertRequiredExpectedProjectPath`：对可能修改或读取项目数据的通道，调用方必须显式携带冻结的项目身份。
- `assertProjectFilePath`：使用 realpath 后的项目根与目标比较，拒绝 junction/symlink 指向项目外部。 existing 适用于读取/枚举；writable 适用于允许目标尚未存在的写入/建目录。
- 先做词法边界检查，避免对明显越界且不存在的路径暴露 ENOENT， 再通过 realpath 检查项目目录内的 junction/symlink 是否实际指向外部。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/characters/use-pending-character-proposals.ts`

- 换开或重开作品后，旧会话的读请求必然被主进程拒绝；新会话会以新的 session 重新读取。

### `src/components/characters/use-pending-state-candidates.ts`

- 换开或重开作品后，旧会话的读请求必然被主进程拒绝；新会话会以新的 session 重新读取。

### `src/components/editor/ArchFileViewer.tsx`

- 同一路径重新打开会产生新 lease；重挂载可隔离旧会话的编辑器临时状态。

### `src/components/editor/use-chapter-blueprints.ts`

- 项目可能在远端读取期间切换；旧项目结果不会进入 commit。

### `src/components/editor/use-character-profile.ts`

- `useCharacterProfile`：角色档案的数据与操作：当前选中的角色、保存（含退出时保存）、删除一位、删除全部、改字段与改名。 确认由调用方负责（角色档案页用危险确认对话框）。调用方在弹出确认前用 beginDelete 冻结项目会话， 确认期间换了项目时删除不会落到新项目上。
- `beginDelete`：删除前冻结项目会话；没有可删的角色或项目不匹配时为 null。

### `src/components/editor/use-draft-actions.ts`

- `useDraftActions`：一稿草稿的数据与动作：元数据、待合并修稿、审稿记录，以及保存、AI 修稿、AI 审稿、定稿、实体稿重试、修复定稿与修稿合并。 单章视图用它。 所有动作都以标签里的正文为准（含未保存的修改），并在每次异步之后核对项目会话。

### `src/components/editor/use-novel-config-form.ts`

- `novelConfigSessionKey`：同路径项目重新打开时用新的 key 重挂载表单，避免旧会话的保存、生成状态泄漏到新 lease。
- `applyGeneratedTo`：AI 填充的结果只提交给启动时冻结的会话；作品已切换或重新打开时丢弃。

### `src/components/panels/sidebar/sidebar-file-openers.ts`

- `confirmCurrentProjectSession`：破坏性操作弹出确认前冻结完整项目身份，即使同目录重开也不能沿用旧确认。（原文：Freeze the complete project identity before awaiting a destructive confirmation. A confirmation for the same folder is not transferable to a reopened lease.）
- 读取期间可能切换项目；旧项目结果不能进入新项目的 Tab。

### `src/components/run/run-failure.ts`

- `isCurrentSessionRun`：运行属于当前打开的这次项目会话；失败提示里的动作只对它生效。

### `src/components/run/use-run-recovery.ts`

- `Loaded`：读到的数据连同读取时的会话一起保存；换了会话，旧数据就不再显示也不能被操作。
- `useRunRecovery`：运行侧页的恢复区：数据与动作。每个动作开始前确认仍是读取时的那次项目会话， 换了作品或重开过就什么也不做，不把旧会话的恢复写进新会话。

### `src/components/stage/history/StageHistory.tsx`

- `sessionLease`：选的稿与对比只属于这次打开：重新打开作品后各稿重读、最新稿可能已换，留着旧对比会与新页头对不上。 还在读的旧对比不用作废：会话已切换时 readComparison 返回 null，回到「选一稿」。

### `src/components/stage/knowledge/use-knowledge-base.ts`

- 只在换了作品或重新打开时清空；同一次打开里作品数据换成新对象（后台写回设定）不清，未保存的改动留着。
- `clearAll`：清空当前作品的知识库。session 是作者确认前取下的会话；确认期间换了作品就不清。

### `src/components/stage/run/ImportSuggestions.tsx`

- 读到的建议与错误记着属于哪个会话：会话换了，新会话读完之前不显示旧会话的内容。

### `src/components/stage/write/WriteChapterPopover.tsx`

- `start`：expected 是发起时的那次打开：保存安排后接着开写时，作品已换就不写，蓝图与章号属于原来那部。

### `src/services/workflows/architecture-workflow.ts`

- `projectPath`：启动工作流时所属的项目路径；后续所有步骤均绑定此项目
- `projectSession`：UI 在异步确认前冻结的完整项目会话。
- `projectSession`：UI 在异步确认前冻结的完整项目会话。
- `projectSession`：工厂在捕获配置快照的同一时刻绑定 lease，防止同路径重新打开后复用旧快照。

### `src/services/workflows/batch-chapter-workflow.ts`

- `projectSession`：点击开始时冻结的完整项目 lease，禁止工厂借用当前项目。

### `src/services/workflows/chapter-materials.ts`

- `ChapterMaterialIdentity`：稳定准入需要的项目身份。epoch 与主进程 generation binding 一致，取会话 lease。

### `src/services/chapter-write-launch.ts`

- `kind: 'stale'`：项目已切换，什么也不做。

### `src/services/workflows/commands/generate-field.command.ts`

- `projectState`：LLM 返回后再次核对冻结项目，禁止把旧项目上下文写入后来切换的项目。

### `src/services/workflows/workflow-draft-meta.ts`

- `readWorkflowDraftMeta`：工作流解析草稿必须显式传启动会话，按路径借用当前租约可能读到同目录重开的作品。（原文：Explicit-session variant of the legacy chapter-workflow draft resolver. Commands use this instead of importing the path-only helper, so a workflow cannot resolve a draft through a newly opened same-path project lease.）

### `src/services/workflows/workflow-project-session.ts`

- `requireWorkflowProjectSession`：取出工作流启动时冻结的项目会话。 工作流中的项目 IPC 不能重新向 renderer 的 currentProject 借用租约； 即使路径文字相同，重新打开同一项目也会得到不同的 leaseId。

### `src/services/workflows/workflow-utils.ts`

- `invokeForProjectSession`：Project-level post-processing is fail-closed: never borrow the active lease. 这里没有界面语言：抛已登记的码，由显示处按界面语言解释（读状态的调用方吞掉失败，流水线入口已先按语言拦过）。
- `markUnstartedStepsInterrupted`：项目已关时写不进去，由 fenceProjectSession 在下次打开项目时补记。
- `projectSession`：工作流启动时冻结的会话；工作流调用必须显式提供。

## 余下文件口径（注释清理 #852 第 8 个 PR，.cs、.m、.sql 与 #971、#1038 动过的文件）

### `electron/controllers/fs-controller.ts`

- `assertProjectFileOperation`：每次真正触碰文件系统前都以调用时冻结的完整租约重新认证。不能只比较路径：同一路径重新打开会得到新 lease，旧请求必须在 mutex 中失败。
- `projectFilesystemFailure`：IPC 边界不外泄文件系统路径与原始 Node 错误。（原文：Do not expose filesystem paths or raw Node errors across the IPC boundary.）
- `withFileMutex`：最后一个排队任务结束后删掉该路径的映射项，锁表不随访问过的路径增长。
- `registerFSController`：所有项目 fs:* 通道统一以当前租约与 canonical 项目根为权限边界。
- `fs:write-file`：mkdir 与替换都从同一类绑定目录句柄出发，每次 await 之后重验完整租约。（原文：Both mkdir and replacement operate from the same type of bound directory handle. Revalidate the full lease after each await.）
- `fs:write-file`：提交回调执行时助手正开着临时文件与父目录句柄，旧租约不得替换文件。（原文：The helper has the temp file and parent directory handles open at this exact commit point; an old lease must not replace a file.）
- `fs:list-dir`：不把读取错误伪装成「空目录」；调用方需要区分真实空项目与读取失败。
