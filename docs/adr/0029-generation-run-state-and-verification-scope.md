# 生成运行的状态与校验范围

2026-11-17，#702。本 ADR 先写审修循环校验范围（修复方案 S1）。运行索引（S2）和打开作品去掉重复劳动（S3）标为「后续」，由对应的 PR 补写。

## 背景

作品写到七八十章以后，各项操作开始假死。原因之一是审修循环的全书校验 `verifyM03ReviewCycle`：

- 仓库读写任何一条审修循环之前或之后，都要把全书每一条循环重新证明一遍，共 12 处。读一条循环的语句数随章数线性增长。112 章的手动夹具里，读一次审修循环（`db:review-cycle-get`）要 1.4 到 1.5 s（6 次中位数）。
- 打开作品时也跑一遍全书校验。同一夹具上打开作品要 2.6 s，其中约 1.4 s 是这次校验。
- 只要有一条循环不一致，整本书的所有循环都读写不了，整本书也打不开。

## 决定

1. **校验在写入、迁移、导入时做，不在无关的读取和打开时做。**
   - 仓库读写一条循环时，只校验被读写的那一条（`verifyM03ReviewCycleById`）。绑定修稿或调和丢弃修稿时，顺手摘下的同稿循环也算被写，一并校验。
   - 打开作品时做版本、`integrity_check`、外键检查、结构指纹，以及 M02、M07 的校验，不再跑全书 M03。
   - 书库里当前作品的概览（`ProjectPeekService.readCurrent`）只做打开作品时的这一套校验。
   - 书架上其他书的预览（`readPeekSnapshot`）只查版本、`integrity_check`、外键和结构指纹，不跑任何一步迁移的业务校验。结构指纹由主进程从迁移注册表取出、随任务传给预览 worker，worker 不再每次自己建一遍注册表。复制快照前后只比对文件大小、修改时间和 inode，不再对整个库文件算三遍哈希（#702）。
   - 迁移通道（升级旧版本作品、`verifyProjectSqlite`、`backupProjectSqlite`）、存档导出和存档导入仍跑全书校验，全书校验列出验不过的循环（`inspectM03ReviewCycles`）。外键、表结构和无主快照有问题时，三处都整本拒绝。各处对验不过的循环要求不同（#702）：
     - 升级用 no-new-failures：迁移前已经验不过的循环放行，迁移新弄坏一条就拒绝。打开作品时的升级和书库卡片的快照升级都用它。
     - 导出和云备份同样用 no-new-failures 取源库快照，然后在投影前从副本里删掉验不过的循环，连带它的意见和合并快照。存档最后仍按从严校验，证明存档里没有坏循环。结果里列出这些循环所在的章（章号、章名、是否在回收站），界面在成功提示后面接一句。去掉之后仍过不了投影的书照旧失败，提示指明章节。源库不改。
     - 导入、恢复和旧作品复制导入从严：存档或旧库里有一条验不过就拒绝。旧作品复制导入只收 v0 的库，那时还没有审修循环。
     - 章节只在循环自己的审稿证据指向这次审稿、冻结的来源与审稿行和草稿行一致时才报。对不上或读不出，就只说有记录没放进存档，不报章节。主键为 NULL 的循环无法按主键放行或删掉，三处都整本拒绝。
2. **全书校验等于外键与表结构检查，加上对每一条循环调用单条校验。** 单条校验和全书校验里的循环体是同一段代码。
3. **合并快照行数这条跨循环检查改写成单条的等价形式：已合并，当且仅当有一行合并快照。** 原来比的是快照行数等于已合并循环数。不属于任何循环的快照由 `review_cycle_merges.cycle_id` 的外键挡住：开着外键约束时写不进去，绕过约束写进去的，打开作品和全书校验里的外键检查会报出来。例外是 `cycle_id` 为 NULL 的快照：TEXT 主键允许 NULL，外键也不检查 NULL，所以全书校验单独拒绝这种行。打开作品不拦它，它不影响任何一条循环的读写。
4. **单条校验里不跑全库外键检查和表结构比对。** 单条校验只检查连接开着外键约束（`PRAGMA foreign_keys`）。全库外键检查、`integrity_check` 和结构指纹在打开作品时已经做过，每次读写一条循环再做一遍，成本随库大小增长。

## 对契约 C07「开库验证」的解释

C07 要求开库顺序由单一 schema lane 掌握：未知的较高版本只读拒写，旧的无版本库只能经有证据的结构指纹识别。本 ADR 把「开库验证」解释为验证库的版本和结构，不包括逐行重证每一条业务记录的证据链：

- 版本、结构指纹、`integrity_check`、外键检查照旧在打开时做。版本过高、结构不认识、损坏的库照旧拒绝打开。
- 审修循环的逐条证据在写入这条循环时证明，迁移和导入时再全书证明一遍。打开时不再重证。
- 打开作品时的校验写在 `verifyOpenedSchema`，对应 v10 迁移校验去掉全书 M03 的部分。库版本升级时要按新版本的迁移校验重新核对这里，有一条测试在版本号变化时提醒。

## 后果

- 某条循环记录不一致时，只有读写这一条会报错，错误码不变。其他章节照常审稿和修稿，整本书也照常打开。这放行了原来会拦住的操作，修复方案第 7 节第 1 条请维护者确认。
- 生成记录（账本四张表的六个 JSON 列）有一格读不出时，打开作品会把这一格换成中性值，并封存它所属的根（ADR-0030）。之后跨记录的查询和恢复不会再碰到读不出的格子。只有读写这一次生成的操作报错：它不能继续，根上的阻断码改成 `GENERATION_LEDGER_UNREADABLE`，原来的阻断码记进封存记录。这条根被审修循环引用时，那条循环验不过（根已封存即不可证，ADR-0030），按决定 1 放行升级，导出时留在存档外。
- 导出和云备份放过坏循环以后，存档里少的是这条循环的证据行，以及挂在它下面的审稿意见和合并快照（`review_findings`、`review_cycle_merges`）。审稿报告、作者确认、修稿正文和定稿都在。从这份存档恢复出的书没有坏循环，那一章要继续审修就重新审稿。源库里的坏循环还在，每次导出都会再提示一次。
- 导出按根省略，与 M03 同一单位：一条循环验不过，它所在的根上的循环一并留在存档外，根下的运行、尝试、产物都按普通记录投影。验不过的循环自己的链接不可信，导出只取它的根。应用每次首审都建新根，写不出同根多循环；手工并过根的书，同根的好循环会一起省略，这时指不准是哪一章，提示不报章节。
- 以后校验器若有误判，会把完好的循环留在存档外。提示会列出章节，源库不受影响。之前同样的误判会让整本书导不出、备份不了。
- 112 章手动夹具上修前修后交替各跑 6 次，取中位数：打开作品从 2.6 s 降到 1.2 s；读一次审修循环从约 1.4 s 降到约 26 ms；AI 审稿一章的主进程最长阻塞从 3.0 s 降到 0.6 s。
- 读写一条循环执行的语句数不再随章数变化。其中按 `root_action_id` 取生成尝试的那条语句在 `generation_attempts` 上没有索引，会扫全表，扫描行数仍随运行数增长。本 ADR 不加索引，加索引要迁移。
- 只调和两条已丢弃修稿中的一条，以前因为另一条不一致而被拒绝，现在会成功，另一条留到它自己被调和时再校验。

## 后续

- **S2 运行索引：** 运行索引是可以从账本重建的索引，不是第二个事实源（ADR-0018）。恢复列表跳过收据里记着正式效果的审稿、修稿、写稿运行，不再重证它们，证据对不上时也不标「部分读不出」（维护者 2026-11-19 同意）。启动与关闭只恢复还在 active、或有已预留、已派发尝试的根。跨记录按什么认运行，见 ADR-0030「跨记录认运行」。
  - 第三个 PR 把 `binding_json` 移出进门清单（ADR-0030 决定 1、4、7）。打开作品只查没静止的树的绑定，选树的条件和启动恢复共用一条查询。静止树里一条绑定坏了，打开时不封存、不提示，只有读写那一次生成的操作报「记录已损坏」。导出与备份前对全部记录再查一次，坏的照常封存，书仍能导出。
- **S3 打开作品去掉重复劳动：** 打开时的快照与哈希只保留必要的几遍（ADR-0001 的打开前探测）。由 S3 的 PR 补写。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/stores/workflow-store.ts`

- 作者主动取消后安全退出；与失败分开，界面不当作出错。
- `WorkflowFailureCode`：现行规则：有界模型完成给出的稳定的非成功终态（原文：Stable non-success terminal state supplied by a bounded model completion.）
- `errorCode`：字段语义：抛出的错误带的非空机器可读码（原文：Non-empty machine-readable code supplied by the thrown error.）
- `failureCode`：字段语义：有界模型完成提前停止时的结构化失败原因（原文：Structured failure cause when a bounded model completion stopped early.）
- `promptBudgetReport`：字段语义：提示词预算预检失败时安全的结构化字节归因（原文：Safe structured byte attribution for a prompt-budget preflight failure.）
- `projectPath`：工作流启动时冻结的项目身份。
- `projectSession`：启动时从当前项目冻结；缺失时该 run 只能失败，不能执行项目级副作用。
- `chapterWordsTarget`：本次写作冻结的每章目标可见单位；不得在执行中重新读取全局配置。
- `resourceKeys`：该运行将生成或改写的逻辑资源；同项目内写入与任何其他声明互斥。
- `readResourceKeys`：该运行只读取的逻辑资源；多个读取者可以并发。
- `errorCode`：字段语义：从失败的当前步骤镜像来的机器可读错误码（原文：Machine-readable error code mirrored from the failed current step.）
- `failureCode`：字段语义：从失败的当前步骤镜像来的结构化终态原因（原文：Structured terminal cause mirrored from the failed current step.）
- `promptBudgetReport`：字段语义：从失败的当前步骤镜像来的安全结构化字节归因（原文：Safe structured byte attribution mirrored from the failed current step.）
- `mainGenerationRootHandle`：现行规则：主进程签发的身份，阶段变化保留根预算，恢复保留精确的运行（原文：Main-issued identities; stage changes keep the root budget, recovery keeps the exact run.）
- `requestMainGenerationCancellation`：现行规则：主进程适配器提供一个幂等的取消意图，包括阶段之间（原文：Main adapter supplies one idempotent cancellation intent, including between stages.）
- `runId`：本次运行的稳定身份，供事件消费者排除其他并发任务。
- `projectPath`：工作流启动时冻结的项目身份。
- `chapterWordsTarget`：本次写作冻结的每章目标可见单位。
- `cancelRequested`：字段语义：仅导入使用的意图，当前有界效果在编排器应用取消之前就退出（原文：Import-only intent; the current bounded effect exits before the orchestrator applies cancellation.）
- `cancellationRequest`：现行规则：导入的取消意图必须在编排器写终态边界之前持久化（原文：Import cancellation intent must be durable before its orchestrator writes the terminal boundary.）
- `mode`：通知策略：open=直接打开 | silent=仅内部状态不额外动作
- `message`：成功时的提示文案（备用，供日志用）
- `openResult`：打开结果的回调（open 模式直接调用）
- `runId`：可由需要同步订阅事件的调用方预先分配。
- `projectPath`：工作流启动时冻结的项目身份。
- `chapterWordsTarget`：本次写作冻结的每章目标可见单位。
- `resourceKeys`：同一项目内由本工作流写入的逻辑资源。
- `readResourceKeys`：同一项目内由本工作流读取的逻辑资源。
- `onCancelRequested`：现行规则：先持久化取消，再等待当前操作让出（原文：Persist cancellation before waiting for the current operation to yield.）
- `onCancelledAtBoundary`：现行规则：到达步骤或暂停边界之后才提交终态取消（原文：Commit terminal cancellation after a step/pause boundary is reached.）
- `backgroundNotice`：完成或失败时，窗口不在前台则弹系统通知。
- `withoutWritingSkills`：不调用写作 Skill 的工作流不冻快照：冻一次要读两次盘，Windows 上每次 1.5 到 2.5 秒。
- `getResourceConflict`：返回占用同项目同一逻辑资源的活跃运行；不同资源仍可并发。
- `cancelWorkflow`：取消工作流（传 runId 取消指定，不传取消全部）
- `cancelProjectWorkflowsAndWait`：取消指定项目的全部工作流，并等待执行器真正退出 activeRuns。
- `stoppedByCancellation`：作者点了取消，而且这次中止就是取消造成的；取消窗口里的真实错误不算，照常记失败。
- 现行规则：调用方给定的持久运行 ID 同时是渲染端的单飞键，在读可变项目状态或建第二个上下文之前拒绝重复，原执行器与冻结上下文仍归第一次调用（原文：A caller-supplied durable run ID is also the renderer's single-flight key. Reject the duplicate before reading mutable project state or constructing a second context; the original executor and its frozen context remain owned by the first call.）
- `context`：运行一出现在界面上就有暂停、取消按钮，执行上下文要同时就位，否则写作 Skill 快照读取期间的点击会落空。
- `cancellationRequestSettled`：切换作品等的是活动列表清空，取消请求落盘之前运行不能离开；保存失败由 cancelWorkflow 记日志。
- 切换作品会先取消本作品的运行；作者已取消时，项目变了正是取消的结果，不是出错。
- 批量任务只在步骤之间暂停，避免中断一次正在进行的模型请求或后处理； 第一步之前点的暂停同样等这一章写完，与按钮说明「写完当前这一章后暂停」一致。
- `confirmed`：现行规则：先登记再发布等待状态，这样立即的界面确认不会丢（原文：Register before publishing waiting state so an immediate UI confirmation cannot be lost.）
- 作者取消引发的中止：这一步停在取消处，运行保持「正在取消」，由循环后的取消收尾记为已取消。
- 取消窗口里真实出错的运行已记失败，不能再改成已取消。
- 同步广播，并且必须发生在 activeRuns 清理之前。 消费者可用 runId/projectPath 精确识别本次完成，且不会因动态 import 延迟丢失事件。
- 保留在活跃列表中，直到当前执行器真正退出。项目切换/清空门禁据此继续生效。
- `recordRunGenerationModel`：记当前在用的模型：作者原稿导入先用定稿模型做后处理，再用规划模型反推。
- `advancesStep`：主进程每次快照都会重发相同的文本与进度，心跳只改耗时，所以这里比较取值，不看字段是否出现。
- `before`：只有一次请求开始时才不带诊断。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/run/run-output.ts`

- `splitThinking`：步骤输出里最后一段 `<think>` 是思考过程，`</think>` 之后才是正文；思考还没结束时没有正文。 有的命令把数组或对象当结果返回，统一转成文字。

### `src/components/run/run-recovery.ts`

- `RecoveryEntry`：运行中断后可以接着做的事。运行侧页从这里取标题、提示、可复制的文字与动作是否可用， 自己只负责排版；数据由 use-run-recovery 读取，动作也由它执行。
- `usage`：「已用 N 次请求」。
- `CandidateEntry`：写作中断时留下的正文候选（旧的恢复候选表）。
- `PlanningEntry`：情节大纲或章节蓝图自动生成中断后保留的恢复稿。
- `meta`：「缺第 16 章 · 11月7日 14:32 生成」：作者靠它分清同一范围的几份。
- `earlier`：同一范围更早的几份，新的在前。
- `EditorEntry`：正文选区或整章批注的 AI 建议中断。
- `ReviewText`：审修候选的一段输出：卡片显示 display，复制拿 text（原文）。审稿是结构化报告，display 是可读摘要；修稿是正文，两者相同。
- `saved`：结果已经保存：卡片只留给作者打开或复制，不再算可恢复。
- `BatchEntry`：批量创作中断，可从下一章继续。
- `DraftEntry`：单章写作中断、没保存：勾选保留的片段续写，或沿已存细纲继续。
- `changed`：草稿保存后正文又改过：只能复制。
- `needsPick`：没有已存的续写方案时，至少要勾选一段才能继续。
- `RecoverySources`：主进程算好的可恢复运行，加上旧恢复候选表。
- `hasText`：没写出任何字的片段（例如刚发出请求就取消）没有可复制、可续接的内容，不列出。
- `planningMeta`：时间按作者电脑的时区。
- `reviewDigest`：审稿输出是结构化报告：按保存时同一份审稿契约解析，写成结论与条数一行、再列最多两条意见（问题在前）。 解析不了（半截输出、不合契约）时只说明它是结构化结果，原文留给复制。
- `passed`：通过项不算意见，条数和单章视图「按 N 项意见修稿」同一口径。
- `recheckItems`：复核摘要要和保存结果一致。已保存的直接读保存下来的报告：升级前按第 1 版保存的可能是已解决； 保存的是运行最后一份候选，保存后运行不再追加请求。未保存的按保存路径的口径（recheckCommitPolicy）现算， 提交时存下的就是这一份。解析不了时为 null。
- `recheckDigest`：复核结果写成结论与条数一行，再列最多两条，未解决在前、已解决在后。 结论按全部意见写，不照抄模型的 summary（它可能自称全部解决）。解析不了时同审稿一样只给说明。
- `changed`：保存过的运行只在还有没落盘的尾段时才列出；保存后正文又改过的，续写会被主进程拒绝，只能复制。
- `isInFlight`：这次打开作品后还在进行的工作：它正显示在运行卡片里，不是中断留下的。 单章与审修要这次打开里有单章运行正占着这一章：会话内失败时持久状态不会改，仍记为 running，不能当作还在写。 批量运行也占着各章，但它写的正文带批次号、不列为单章条目（use-run-recovery），也不跑审修，所以不算。 选区生成不是工作流运行，看 epoch：上次打开时没写完的换过会话，仍算可恢复。这次打开里写完的运行状态仍是 running，有完整建议就不算在写。 批量看进行中（含暂停）的批量运行：资源锁让同一批章同时只有一个批量运行在写，范围相同就是它在推进这一批。
- `abandonHandle`：旧恢复候选表不是生成运行，没有可放弃的运行。
- `buildRecoveryEntries`：列出顺序与旧 AI 输出一致：恢复稿、选区建议、审修、批量、单章，最后是旧的恢复候选表。

### `src/components/run/use-model-calls.ts`

- `workflowFor`：这条调用属于哪次运行；复制安全诊断时附上运行名与步骤。

### `src/components/run/use-review-wait.ts`

- `useReviewWaitLines`：审稿等模型整份回复时没有逐字输出，只能报最近一次响应与有效输出在多久之前。 主进程给的是收到快照时的耗时，这里每秒在它上面累加本地流逝的时间。

### `src/components/run/use-workflow-confirmation.ts`

- `WorkflowConfirmation`：等作者确认才继续的那一步。运行侧页的确认区读它，只负责排版。
- `proposal`：这一步要作者为新出现的角色选采用方式；没有时为 undefined。
- `blocked`：还不能确认的原因（换了作品、角色信息没读到或正在读）。
- `useWorkflowConfirmation`：运行停在需要确认的步骤时返回确认区的内容，否则返回 null。

### `src/components/stage/chapter/ChapterView.tsx`

- `useShownReview`：这一稿显示哪份审稿与原文：最新一份有复验周期的审稿（确认后的清单按它指向的原审稿算），都没有周期（旧审稿）时取最新一份。 合并后的自动复验另存一份审稿，它没有自己的周期，逐项结果写回原审稿的周期；显示原审稿才看得到复验完成几项与逐项结果。 审稿记录或 refreshKey 变化时重读。某份审稿的周期读失败就停，不往更旧的找：先前显示的正是这一份就原样留着，否则显示最新一份、不带周期。
- 修稿生成、合并提交会改审修循环而审稿报告不变，周期随之重读。
- 审稿或修稿刚在别处生成：重读这一稿的数据，并收起跟着工作流打开的运行侧页。新审稿换掉动作条的会话键， 审稿侧页按「已审稿」默认展开；待合并修稿直接摆出合并视图。

### `src/components/stage/chapter/MergeView.tsx`

- `recheck`：按审稿意见修出的稿合并后会自动复验；直接修稿没有复验。

### `src/components/stage/chapter/ReviewSheet.tsx`

- `IssueCard`：一条审稿意见：勾选即纳入修稿；作者补充的意见与点了「编辑」的意见展开成可改的字段。
- `ReviewSheet`：单章视图的审稿侧页（ReviewReport 的数据逻辑）：严重、建议、待核实三格统计，逐条勾选纳入修稿， 添加作者意见与总体修稿指导，合并后复验未完成时可重试。勾选数与章节动作条上的「按 N 项意见修稿」同步。
- `edit`：改动已确认的清单就是重新编辑：之后修稿前会再确认一次。

### `src/components/stage/run/RunRecoveryList.tsx`

- `RunRecoveryList`：liveRuns：这部作品进行中的运行，它们推进的工作已经显示为运行卡片，不再列为可恢复。
- `AbandonButton`：可在提示条里撤销，所以不用危险色，也不先确认。
- `CandidateCard`：旧恢复候选：放弃前就地确认，写明放弃的字数无法找回。

### `src/components/stage/run/RunSheet.tsx`

- `ATTENTION`：等你确认的排最前，其次运行中、已暂停、正在取消。
- `RunSheet`：运行侧页：AI 输出、任务与进度在一处。进行中看步骤、实时输出、等确认与可恢复的内容； 历史看结束的运行；诊断是宽版，放日志与 AI 调用记录。要看的运行已经结束时，「进行中」自动换成「历史」并展开它。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/generation-budget-split-ipc.test.ts`

- `syntheticProvider`：合成服务商的实际调用次数用来核对运行账本内的物理请求数。（原文：Synthetic provider stream. Its call count is the physical model-call count.）
- 这条稳定类别必须被共享分类器识别成 preflight，而不是落到 unknown。
- `file`：重开物理数据库读取同一条已落盘决策，证明它不是进程内状态。

### `electron/controllers/__tests__/generation-controller.test.ts`

- `draftRejectedAfterCancel`：写正文的请求停在知识库门闩上时作者点了取消：取消照产品里的路径走（store 取消 → 主进程取消生成根）， inWindow 是同一时刻主进程里发生的事。请求放行后的拒绝原样交给 store，看运行最后记成什么。
- `fetch`：S10B 步骤 3：写稿入口在 prepare 之后才拿到准入裁决，所以收据必须能与已签发的 preparation 并存——它不属于「准备期冻结源」，但必须被冻进运行并折进上下文指纹。

### `electron/controllers/generation-controller.ts`

- `assertGenerationSourcesCurrent`：生成来源复核必须同步执行，并与正式效果位于同一 SQLite 事务。（原文：Called synchronously inside the same SQLite transaction as the formal effect.）
- `laterFinalizedDocuments`：补写中间章时，本章及以后章节的定稿正文不能进取材，否则模型会提前写出或照抄后文。
- `admitPreparedDraft`：定稿后处理先导入、再登记文档身份，登记走另一条 IPC，不经过知识库门闩。 准备之后才登记的后文章节要拦下，所以查登记和放行必须在同一个同步块里，中间不能有 await。
- `started`：调度启动即释放知识库短锁，生成期间允许作者继续编辑。（原文：Release the short KB guard after dispatch starts; author edits during generation remain possible.）

### `electron/llm/provider.interface.ts`

- `visibleOnly`：持久化所有者只接收可见内容并原样保留空白。（原文：The durable owner receives only visible content, preserving its exact whitespace.）
- `onReasoning`：推理片段仅供即时处理，不能追加到持久化候选正文。（原文：Ephemeral provider text only; never append it to a durable visible candidate.）
- `onDone`：传输结束须附规范化的完成证据，unknown 的文本可查看但不能提交。（原文：Signals transport termination and always carries provider-normalized model completion evidence. `unknown` keeps text inspectable but is never proof that a creative workflow may commit it.）
- `onError`：错误回调的可选内容只可包含已交付的可见候选。（原文：Optional content is the already-delivered visible candidate, never hidden reasoning.）

### `electron/repositories/__tests__/generation-run-index.test.ts`

- `inside`：事务里能查到刚插入的行；回滚后同一个 rowid 被另一条运行重用，索引必须看到的是后者。

### `electron/repositories/generation-run-index.ts`

- `GenerationClick`：一次点击的身份：根的 idempotency_key 去掉冻结输入哈希。
- `inNonceChain`：点击号正好是 nonce，或以 nonce 加冒号开头：Agent 会话的各轮。

### `electron/repositories/generation-run-repository.ts`

- `CharacterRosterBudget`：角色名单返回后，按名单实际人数给根加的额。
- 开根时冻结的预算，不含名单返回后加的额。
- 每个角色运行只记一次；budget_json 不改，加额只在这份记账里。
- `frozen`：每份名单记的是按冻结额度算出的整根额度；同一根下有几份名单（如 Agent 回合开了两次架构），就把各自多出的部分都加上。
- 根已被阻断时，阻断才是拒绝的原因，哪怕之后又取消了；只有取消挡住的请求才报取消码。
- 作者点「不再恢复」时这次运行列出的输出（artifactId → 字数）；没放弃或已撤销为 null。
- 只在运行上记一笔，冻结的绑定、尝试、候选原文都不动；从别处导入的冻结历史不写。

### `electron/services/__tests__/generation-source-binding.test.ts`

- S10B 步骤 3：章节材料准入裁决的脱敏收据必须被**恢复指纹**绑定。 收据由渲染层产出（写稿路径的准入先于运行开启），主进程只校验形状、原样冻进 `sourceManifest`，并把它的哈希折进 `contextSnapshotHash`。这样同一份冻结来源配上 另一份准入裁决就得到另一个 `contextSnapshotId`，恢复无法悄悄对着别的材料裁决继续。
- `key`：只有上下文快照分项改变：模板、Skill、模型租约、策略、输出契约与依赖哈希逐字节不变。
- 冻结来源（= 提示词材料的身份）完全不变，收据是旁路证据，不是第二份材料。
- 脱敏：持久化结构里没有材料正文，也没有渲染层没给过的自由文本。
- 更窄的准入：可选来源被整条排除。
- 更隐蔽的一种：来源集合与字节数都没变，但纳入的**正文**换了（哈希不同）。

### `electron/services/__tests__/import-generation-budget.test.ts`

- `expectedImportRootBudget`：默认根：32 次物理请求、1 小时活动时长。导入根应按整个导入运行的工作量放大。

### `electron/services/__tests__/main-generation-model-change.test.ts`

- `hangingDispatch`：请求发出后一直挂起，直到生成被中止才以 GENERATION_CANCELLED 结束。
- `providerLikeDispatch`：与真实 dispatchProvider 一致：请求被中止时服务商回调 onError，再以 GENERATION_PROVIDER_FAILED 拒绝。

### `electron/services/__tests__/main-generation-owner.test.ts`

- `freezeLegacyOutline`：旧版本开跑时不查章号顺序：冻结来源与正式大纲都换成 legacy，整份绑定（指纹、上下文快照、来源引用）按它重算， 已生成章节的指纹随之改写，等同升级前在这份大纲上开跑并落库的任务。
- 不测 200 章：每章重扫整个根，全量里贴着超时上限；作者一批最多 10 章（PLANNING_ACTION_CHAPTER_LIMIT），下一批是新的根运行。
- `f`：S10B 步骤 3：写稿入口把脱敏准入收据交给主进程，主进程校验后冻进 sourceManifest。
- 非法裁决在开出任何预算/运行之前就被拒绝：形状校验先于 DB 事务。
- 对账产物只作依据：不能作为正文候选组合。
- 例如对账已在主进程完成，但渲染层 IPC 报错后按无对账发出了首稿。
- `request`：每章最低 4 次（对账、首稿、notes、cards）× 10 = 40；典型每章 6 次 = 60；新上限 80 全部可用。

### `electron/services/generation-draft-effects.ts`

- `GenerationDraftEffects`：草稿和批次效果只用既有生成尝试收据记账。（原文：Existing generation attempt receipts are the only draft/batch ledger.）
- 按批次号分组的草稿提交收据，按提交顺序；只取这一批时传 batchId。批次号由库里的 JSON 取出，不在这里逐行解析整份收据。
- 还能续写的批次（根运行 id）：active、paused、未阻断，且作者没点「不再恢复」。侧页列出与锁章共用这一条，免得两边判定又分开。 绑定读不出的批次续不了：不列出、不锁章，并调 unreadable（候选的取法见 ADR-0030）。

### `electron/services/generation-run-service.ts`

- `ExecuteGenerationRequest`：执行请求仅限主进程，计划及租约须由 IPC 控制器冻结，不能采用渲染层估算。（原文：Internal main-only request. The IPC controller supplies the frozen plan and lease, never renderer estimates.）
- `replayTask`：正式调度之前须将原始语义任务与请求预留一并提交。（原文：The original semantic task is committed with the reservation before dispatch.）
- `reconciliationInjected`：首稿提示经主进程复核确实带有生成前定稿对账注入块；恢复据此决定续写/压缩是否沿用对账结果。
- `GENERATION_STOPPED`：作者暂停、取消、重开或本次运行总时长用尽时中止请求的原因；调用记录据此记为已取消，而不是服务商失败。存储失败、流不合规与关闭作品的中止不带它。
- `onReasoning`：思考内容只投影到渲染端，不能写入产物或收据。（原文：Renderer-only projection. Reasoning never enters an artifact or receipt.）
- `item`：关库前须在已捕获句柄上同步刷出剩余内容，再落盘未知的用量状态。（原文：Flush synchronously while the captured DB is still open, then persist unknown accounting before its owner closes the handle.）

### `electron/services/generation-source-binding.ts`

- `materialDecision`：S10B 章节材料准入裁决的脱敏收据。渲染层是唯一作者，主进程只校验形状、 原样冻进 sourceManifest，并把它的哈希折进 contextSnapshotHash。
- `PROJECT_CORE_NON_SOURCE_COLUMNS`：ai_sources 只给界面用；排除它，升级前开跑的任务才不会被判为来源已变。
- `decisionCount`：材料准入收据的边界检查（S10B 步骤 3）。 渲染层是收据的唯一作者，但主进程绝不因此免检：字段名、闭合枚举、来源身份、稳定排序、 去重、容量与覆盖计数逐项闭合，越界一律 `GENERATION_MATERIAL_DECISION_INVALID`。 脱敏来自有限来源 ID/枚举合同，不把“看起来像安全字符串”的正则当成隐私证明。
- `facts`：数据库事实在一个读事务取得，文件选择须读两次核验。（原文：SQLite supplies one read transaction; filesystem selections are read twice below.）
- 显式请求的空槽也是来源证据，之后创建对应蓝图须使快照失效。（原文：A requested empty slot is evidence too: later creation must invalidate this snapshot.）
- `contextHash`：S10B 步骤 3：准入裁决折进冻结上下文哈希。没有裁决时逐字节保持原来的口径， 避免改动无关操作的指纹；有裁决时同一份 source 集配上不同准入也必须 得到不同的 contextSnapshotId，恢复无法悄悄换一份材料裁决继续。

### `electron/services/main-generation-owner.ts`

- `ATTEMPT_ID`：尝试 id 都由 randomUUID 生成；recoverFrom 还拼进 nonce，只收 UUID，免得拼出别的尝试的 nonce。
- `RECOVERY_KIND`：可能出现在运行侧页「可恢复」区的运行，按操作类型归类。不在表里的从不列出：定稿后处理、图生成、导入，以及随聊天隐藏的助手任务（磁盘记录保留）。
- `createMainGenerationOwner`：生成所有者绑定一个捕获的数据库与会话，渲染端不能提供权威预算、租约或哈希。（原文：One owner per captured database/session. No renderer budget, lease or hash is authoritative.）
- `sizeCharacterDetails`：第一次详情请求前，按本运行已结算的名单数出人数，给根加额。
- `unrecordedCalls`：还没结束的请求；关闭作品时在关库前把它们记成已取消。
- `recordedDispatch`：每次真正发出的模型请求都记入运行侧页的 AI 调用记录，每次只记一行；记录只作诊断，写不进去也不改变生成结果。
- `preparationProjection`：S10B：'materialDecision'/'materialDecisionHash' 只在**取得准入之后**才可能出现在真正 运行的 manifest 上（prepare 阶段早于材料装配），因此与 selectedFinalizedDraftIds 同类， 不参与「准备期冻结源未变」的比对。指纹侧的 contextSnapshotHash 本就被排除。
- 选中行可包含作为依赖的前章，正式目标须另按持久 remainingRange 授权。（原文：Selected rows also include preceding chapters consumed as source dependencies. The formal target is separately authorized by the durable remainingRange.）
- `batchId`：批次的新文字写在子运行上，根上记的字数比不出来；新开或续上的下一章开写就算不再放弃。
- `reconciliationHash`：写稿首个物理请求可以是生成前定稿对账：只能有一次、只能最先，提示须与收据绑定的哈希一致。
- `reconciliationOutput`：首稿提示：与收据的 promptHash 完全一致，或恰好多出由已完成对账输出重算的注入块。
- 途中在设置里保存了模型是作者最常见的来源变化，单列一个码，界面才能说清是模型变了。 用冻结的模型凭据再重建一次：仍与原绑定一致才是只有模型变了；作品设定等也变了时报通用码。
- `recoveryAbandoned`：作者点了「不再恢复」，之后也没写出新的文字（新输出或同一输出变长）。重启后未落盘尾段没了、内容变少不算。
- `setRecoveryAbandoned`：只在运行上记一笔，不动生成记录、候选原文与正式内容。
- `completedOutput`：首稿已发出时，只有首稿提示经复核确实带了注入块，续写/压缩才沿用；首稿尚未发出时沿用记录的对账结果。
- `listRecovery`：运行侧页「可恢复」区的数据。只读操作类型可能恢复的运行；一个运行读不出不挡其余运行，只标 partial。 只列作者还能从这里拿回或接着做的运行。这次打开里还留着没落盘文字的一律列出，那段文字只能从这里复制。 规划恢复稿是否列出按 planningRecoverable 判定，与蓝图页横幅、架构页大纲提示同一条。
- `candidates`：已保存的审修、写稿不再列出，也不再重证（ADR-0029 决定 1）；这次打开里还有没落盘尾段的照旧列出。
- `finalizationRetriesWithNewRun`：作者点重试时能否另开运行：本运行没有写入结果、没有在途请求，最后的候选也不能直接提交。能提交的候选沿用它，不重新计费。
- `explicitRetry`：作者重试没有可提交结果的运行：在同一 root 另开运行，用作者现在选的模型，修正次数与首跑相同。
- `selectedModelId`：作者点重试而另开的运行（包括要点改过、root 被取消的情形）一律用作者现在选的模型。
- `target`：只查新运行要加入的根（已取消的根不会被加入）：它已阻断或预算用完时新运行也发不出请求，直接报原因，不留空运行。
- 根被阻断时先给出阻断原因（如超时后的 ROOT_BUDGET_EXHAUSTED、写入失败的 GENERATION_STORAGE_FAILED），再点重试也不会解除。
- `explicitExecute`：显式请求按幂等 nonce 先回放；首次才在 resume 前后各校验一次可用性再发出。
- `generateWithRepairs`：角色状态结果 JSON 不合格时在同一运行里自动修正，连首个请求共 3 次；nonceOf 给出每一轮的幂等键，已有的轮次只回放。
- recoverFrom 只对本运行的尝试有效；属于同 root 的另一步骤或已被新运行取代时，按普通路径处理。
- 只有未产出可用结果的尝试才可重发：可用的 stop 结果走提交或 retryOf 修正，不重复计费。
- `running`：显式序号重放必须读取原请求与收据，即使调用方后来改模板或换模型。（原文：Explicit ordinal replay reads the original request/receipt even when the caller rebuilt a template or changed its current model selection.）
- 即便已有 ACK，效果所有者仍须验证确切目标与哈希。（原文：The effect owner still validates the exact target/hash on a saved ACK.）
- `next`：先准入替代运行再取消原运行，新来源被拒时原运行仍可恢复。（原文：Admit the replacement before cancelling; rejected sources must leave the original resumable.）

### `electron/services/main-generation-plan.ts`

- `MAIN_GENERATION_POLICY`：有限根额度与任务语义规模在每份来源绑定中冻结。（原文：Finite root ceilings and semantic sizing are frozen into each source binding.）
- `importRunRequestBound`：一个导入运行的所有 slot 共用第一个 slot 建的根，所以根按整个运行的工作量定额： global 与 style 各按单个导入 slot 的请求序号上限计，蓝图沿用目录路径的 recoveryCallBound。 这是兜底上限，不是预留；正常用量约为每 5 章 1 次加 global、style 各 1 次。
- `characterStepRequestBound`：角色步骤按名单人数 N 的请求上界：名单 1 次 + 截断后整份重写 2 次 + 详情 2N − ceil(N/3) 次 + 唯一一次语法修复。 详情 3 位一批，截断就对半拆到单张，k 位一批最多 2k − 1 次（structured-batch-executor）。 开跑时名单还没返回，按 N = 0 定额；名单返回后由 characterRosterBudget 按实际人数加额。
- `characterRosterBudget`：名单返回后的根预算，只升不降，每次请求的时长与 token 责任不变。 架构根按冻结意图和实际人数重算；Agent 回合的根还要给回合本身和别的工作流留额，在冻结额度上加角色步按人数多出的次数。
- `BATCH_ROOT_PHYSICAL_REQUESTS_PER_CHAPTER`：批量根预算按章数缩放（线程 10 复用原有写前调用余量）。 批量创作的所有子运行（每章首稿、auto_finalize 的 notes/cards）共用批次根的一份预算。短细纲让 auto_finalize 每章最低物理请求从 3 次（首稿、notes、cards）变为 4 次，10 章最低 40 次， 超过单根的 32 次上限，第 9 章起会确定性 ROOT_BUDGET_EXHAUSTED。 每章预算 8 次 = 最低 4 次（细纲、首稿、notes、cards）+ 4 次余量，足够覆盖典型的一次压缩或续写 加两次角色卡修复；余量在整批内共享。单章理论上限（细纲 1 + 首稿 1 + 续写/无进展恢复 7 + 压缩 1 + notes 1 + cards 3 = 14 次）不按章预留：超出仍 fail-closed。token 责任上限与活动时长按每次 请求的同一比例（65 536 tokens、112.5 秒）缩放，使批量每次请求可用的额度与单根一致；单章非批量根不变。

### `electron/services/sqlite-project-migration.ts`

- `ReviewCycleEvidence`：迁移通道对审修循环证据的要求（ADR-0029）。strict：任何一条验不过就整本拒绝，导入、恢复用它。 no-new-failures：迁移前已经验不过的循环放行，迁移不许新弄坏一条；打开作品时的升级、导出与备份用它。
- `verifyOpenedSchema`：打开时的校验：不跑全书 M03（耗时随章数增长），仓库读写改为逐条校验（ADR-0029）。
