# 工作流命令的执行、取消与有界恢复

2026-12-04，注释清理（#852）第 7 个 PR（src/services/workflows 与 src/components 余下文件）。

## 背景

单章与批量创作在工作流工厂里登记，在 commands/base-command.ts、structured-batch-executor.ts、bounded-completion.ts 和 workflow-utils.ts 中执行。调用预算、取消归因和恢复边界跨越这些文件，单看某个命令难以得知哪些请求可以重发，以及中断后应保住哪些成果。

## 决定

工作流登记前冻结本次执行所需的输入，嵌套命令共享所属执行的模型租约、预算和取消信号。批量写作按章推进，后处理最终失败时停止后续章节。区分作者请求取消和实际由取消造成的中止，真实失败保留原码并记录到对应步骤。只有命令契约允许时才有界续写或拆批，纯语法修复不能改写标量证据或补造缺项。恢复绑定作者选中的持久运行和原快照，可信的部分正文在失败前交还调用方，重放不重置已消耗的额度。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/__tests__/cancel-window-wrappers.test.ts`

- `projectPath`：#587 第三轮：包装层只因「取消已请求」就把任何错误改写成取消，store 便把真实失败记成已取消。 这里走真实的包装（callLLMResult、withRetry 与后处理流水线）和真实的 store，看作者最后看到的运行状态。

### `src/services/workflows/__tests__/structured-batch-executor.test.ts`

- `attempt`：修复额度全局只有一次：批[1] 截断走语法修复；批[2] 再次截断时不重复修复， 而是按预算回退到紧凑单项重建（作者 #202 评审点：修复用尽后仍应能恢复）。
- `attempt`：作者 probe：截断被报成 stop，语法修复只补闭合括号 → 得到合法但仅含 第一章的 JSON（修复不能补造尚未生成的章节）→ 执行器应拆半并请求小批次。
- 修复只闭合结构，不得改动候选中的非结构证据（保留 title 原值）
- `attempt`：作者 probe：一次执行已消耗唯一一次语法修复后，[2,3] 子批再次 stop 截断； 不应在解码前退出，而应按预算继续拆半到单项完成。
- 修复只闭合结构，不得改动候选中的非结构证据（保留 title 原值）
- [2,3] 子批再次被截断（语法修复已用尽，不得再次 repair）

### `src/services/workflows/batch-chapter-workflow.ts`

- 单次批量创作的安全上限，避免无边界调用模型；主进程准入（assertGenerationBatchIntent）同样执行。
- `chapterCount`：本次连续创作章节数（强制限制为 1–10）
- `chapterWordsTarget`：点击开始时从全局默认值初始化并由用户确认，本批次每章一致。
- `completionMode`：点击开始时冻结；草稿待审与自动定稿在同一批次内不得混用。
- `resumeBatchId`：批量恢复只使用主进程签发、作者选中的批次身份。（原文：Exact main-issued batch identity selected for recovery.）
- `chapterWordsTarget`：随定义冻结的每章目标可见单位。
- `completionMode`：随定义冻结的批量完成模式，供启动收据与 UI 验证。
- `resumeBatchId`：恢复定义必须记录选中批次的主进程身份。（原文：Exact main-issued batch identity selected for recovery.）
- `guardedChapterNumber`：草稿待审模式不会把本批次前一章变成定稿事实；首章仍遵守外部连续性门禁， 后续章只重复校验蓝图/角色等全局前置条件。
- `createBatchChapterWorkflow`：受控批量创作：每个步骤完整处理一章。 工作流层只会在章节边界推进；因此暂停/取消不会将一个正在进行的模型请求或后处理 截断到不一致状态。后处理任一步骤最终失败会抛出错误，阻止后续章节启动。

### `src/services/workflows/blueprint-batch-policy.ts`

- `MAX_BLUEPRINT_ITEMS_PER_BATCH`：蓝图语义批次的章数上限由产品规则确定。（原文：Product-level maximum for one semantic blueprint batch.）
- `expectedCalls`：expectedCalls 是每个语义批次均无需拆分时的基线调用数。（原文：Baseline calls when every semantic batch completes without splitting.）
- `planBlueprintGenerationCost`：任务成本按逻辑工作量推导，与服务商名称、模型 ID 及模型专属 token 表无关。（原文：Derive a task cost envelope from logical work only. This deliberately does not inspect provider names, model IDs, or a model-specific token registry.）
- `uncappedMaxCalls`：拆半调用形成满二叉树，N 项分 B 批共至多 2N−B 次，另准每项一次紧凑回退及全局一次语法修复。（原文：For a semantic batch of n items, recursively splitting every non-single length result creates a full binary tree with 2n-1 physical calls. Across B initial batches this is 2N-B. The executor additionally permits one compact fallback per item key and one global syntax repair.）

### `src/services/workflows/bounded-completion.ts`

- `BoundedCompletionFailureCode`：受限续写以非正常结束状态作为失败原因，并按失败关闭。（原文：A non-stop terminal model state that made a bounded completion fail closed.）
- `onInterrupted`：可恢复失败前回传最新合并的可见文本供持久化，取消、内容过滤及未知终态不回传不可信文本。（原文：Called with the latest merged visible content just before a failure that still leaves recoverable text behind (automatic continuations exhausted, no-progress stop, or a mechanically-incomplete stop). Callers may persist the partial result so a later user-initiated continuation can resume from where the output actually stopped. Not called for cancellations, content-filter stops, or unknown terminal states where the visible text is not trustworthy.）
- `redactVisibleCompletionText`：构造续写上下文前必须移除隐藏推理和残缺的思考标签。（原文：Remove hidden reasoning and malformed thinking-tag remnants before any continuation context is composed.）
- `appendVisibleTextContinuation`：合并续写时应扣除重复的提示尾部；调用方可另外清除界面残留和重复段落。（原文：Join a visible text continuation without letting the repeated prompt tail count as newly generated content. Callers may supply their own domain sanitizer (draft generation removes UI residue and duplicate paragraphs).）
- `completeBoundedCompletion`：受限续写只有 stop 可以成功，结构化输出替换残片，正文按可见重叠内容合并。（原文：Complete one LLM task through a bounded, fail-closed continuation loop. A `stop` completion is the only successful terminal state. Structured outputs replace a partial response, while visible prose is overlap-merged.）
- `continuationPrompt`：构建续写提示或等待续写响应期间失败时，上一轮已收到的可见内容仍然 是可恢复的部分成果：先交给 onInterrupted 再抛出，避免调用方把 「首轮有效、续写请求失败」误判为零成果。
- 即使残留截断标记导致完整性无法确认，仍须先交还可恢复合并稿再报失败。（原文：The merged text may be a usable partial document even when it cannot be mechanically confirmed as complete (e.g. a leftover truncation marker). Hand it back before failing closed.）

### `src/services/workflows/chapter-creation-parameters.ts`

- `normalizeChapterWordsTarget`：对话框、持久配置及工作流传入的章目标共用支持范围的规整规则。（原文：Normalize UI, persisted, and workflow targets to the supported chapter range.）
- `createChapterInfoFromDialogInput`：对话框的字符串表单须在边界处转换为稳定的写章参数。（原文：Convert the dialog's string-oriented form state into the workflow's stable input.）

### `src/services/workflows/chapter-workflow.ts`

- `wordsTarget`：本次单章创作的用户目标字数；未提供时沿用项目默认值。
- `knowledgeQueryHint`：用户自定义知识库检索关键词（追加到向量搜索 query）
- `draftAIResourceClaims`：审稿与修稿声明的资源：只写本章，读全书设定。审稿、修稿入口保存修改之前先按它查占用。
- `idMatch`：优先处理 ai-novel://draft/{id} 纯数字 ID 格式（DB 化后的标准路径）

### `src/services/chapter-write-launch.ts`

- `blueprintWritePrefill`：蓝图里交给写作的字段；出场人物以顿号连接，启动时再按顿号或逗号拆开。
- `wordsPerChapter`：设定里的每章字数，表单字数无效时回退到它。
- `ignoreFindingsOnce`：一致性预检提醒「仅本次忽略」后重新开始。
- `kind: 'blocked'`：模型、章号、前置条件或资源冲突不满足，写明原因。
- `guard`：前置校验：章节蓝图是否已生成，以及（若篇章>1）前一章是否已定稿

### `src/services/workflows/commands/__tests__/directory.command.test.ts`

- #587 第八轮：作者点了取消之后，蓝图批次以真实的存储或预算失败结束，运行要记失败并带原码；只有取消造成的中止才记已取消。

### `src/services/workflows/commands/__tests__/generate-draft.command.test.ts`

- 新 run 直接生成正文，唯一压缩仍使用同一 run。
- `draftReconciliation`：首稿发出时未带注入块：主进程不再提供对账结果，续写与首稿保持一致。
- `f`：从恢复入口进来时，章节信息就是记录里的 JSON 原样展开，格式坏的任务也在里面。

### `src/services/workflows/commands/__tests__/import-novel.command.test.ts`

- #587：编排器只把取消本身造成的中止记为取消，蓝图推演的失败包装不能把取消身份丢掉。

### `src/services/workflows/commands/__tests__/mutation-failure-boundary.test.ts`

- `completeReview`：模型/网关在输出上限截断时把 finishReason 报成 stop（而非 length）： 坏 JSON 直接进入解析 → 命令应自动补一次完整替代输出并成功保存。

### `src/services/workflows/commands/analyze-style.command.ts`

- `AnalyzeWritingStyleCommand`：文风分析命令 从已写章节中采样正文，调用 AI 提炼作者文风特征， 结果写入 NovelConfig.writingStyle 以锚定后续生成/修稿。

### `src/services/workflows/commands/architecture.command.ts`

- persistAndRaiseResume 已以中断错误终结；此处仅为类型安全的兜底。

### `src/services/workflows/commands/base-command.ts`

- `keepReceiptFailuresOnCancel`：主进程把存储、预算这些失败写进收据后照常返回结果，取消截断的结果则不带失败码（取消码不交给渲染端）。 作者已取消时，带失败码的结果就地抛出带原码的失败，后面任何取消检查点都不会把它改记成取消；没取消时原样返回。
- `WORKFLOW_GENERATION_BUDGETS`：作者动作的成本上限由产品定义，每个物理请求仍按冻结租约的能力收据规划。（原文：Intent cost ceilings are product policy, never model profiles. The runtime still plans every physical request from the frozen lease capability receipt.）
- `maxAttempts`：最坏可恢复成本须涵盖替换清单、受限细节批次及慢服务商的一次纯语法修复。（原文：Worst recoverable path: manifest replacements, bounded detail batches, and one syntax-only repair on a slow provider.）
- `BaseWorkflowCommand`：工作流执行环节的抽象基类 (Command Pattern) 将原本混乱的 workflow 闭包拆分为可独立测试、状态解耦的命令单元。
- 每次命令执行独占一个不可变模型租约、尝试与 token 预算以及取消信号，嵌套辅助不能另开或重选。（原文：One command execute owns one immutable model lease, one attempt/token budget and one cancellation signal. Nested helpers consume this scope and cannot reopen or reselect a model.）
- 结构化编排可使用同一生成会话，但不得替换其预算。（原文：Structured orchestrators may consume the same session; they cannot replace its budget.）
- 只有正式批次提交得到核验后，才可在同一根运行下冻结新阶段。（原文：After a verified formal batch commit, freeze a new stage under the same root.）
- 仅产品契约允许的命令可走显式有界续写，普通模型调用保持单次请求并从严处理失败。（原文：Explicit continuation seam for commands whose product contract permits a bounded retry. Ordinary callLLM callers remain single-shot and fail-closed.）
- 追加型文本续写助手：以 seedText（可为空）为基线，在单个模型租约内反复 请求直到 stop 或自动续写耗尽。seedText 非空时等价于「断点续写」—— 不重发已有内容，只让模型从种子末尾自然追加。自动续写耗尽、无进展或 机械不完整等仍可能产出可见文本的失败，会在抛出前调用 onPartialAvailable(mergedText)，供调用方把已完成部分落盘后让用户从 断点手动续写。
- `seedText`：已完成可见文本种子；为空时先发起一次全新请求。
- `maxContinuations`：自动续写轮数上限（0–7）。
- `onPartialAvailable`：部分结果回调：在失败抛出前携带当前合并文本。
- `taskLabel`：进度日志用的任务描述。
- 重复响应应保留为独立产物，不得将其记作续写取得进展。（原文：A repeated response remains an independent artifact and is not acknowledged as continuation progress.）
- 只有获准有界续写的命令才消费带结束状态的部分输出，普通命令使用要求正常结束的调用。（原文：Returns partial text together with the provider end state. Commands that have a bounded continuation policy (draft generation) may consume a `length` result; all other workflow commands should use callLLM instead.）
- 在所有异步边界与落盘前复查取消，避免已取消请求继续污染项目。
- 去除 DeepSeek 等模型的 <think> 标签，保证落盘纯净

### `src/services/workflows/commands/directory.command.ts`

- `COMPACT_RECENT_BLUEPRINTS`：结构化规划须遵守受保护的输入边界并保全来源事实，实际模型上下文由主进程发送前核对。（原文：Match the existing protected structured-planning input envelope. Main still checks the actual model context before dispatch; no source facts are clipped.）
- 只有取消造成的中止才按取消抛出；作者已取消后的真实失败照常报出原因和错误码，只是不再写入已校验的前缀。

### `src/services/workflows/commands/finalize-chapter.command.ts`

- `stopOnPostProcessFailure`：批量任务中任一后处理失败即停止，不再继续后续章节

### `src/services/workflows/commands/generate-draft.command.ts`

- `reconciliation`：生成前定稿对账注入块；无对账时为空。
- `appendVisibleDraftContinuation`：正文续写合并须剔除重复的提示尾部，避免把已有文字算作新正文。（原文：Join a visible continuation without allowing a repeated prompt tail to count as new prose.）
- 恢复必须用主进程原始快照，连未出现在写稿提示中的检索提示也要复用。（原文：Recovery uses the original main snapshot, including retrieval hints outside the writer prompt.）
- `reconciledOnly`：对账已完成而首稿尚未发出（如进程在两者之间中断）：沿用记录的对账结果直接生成首稿。
- 作者取消时请求会被截断着返回，主进程不把取消码交给渲染端；带失败码的是真实失败，照常报短细纲失败。 重试结果直接来自 IPC，不经过 keepReceiptFailuresOnCancel，所以这里自己分辨。
- `range`：续写额度：未到目标时补足剩余篇幅；已到目标（长度截断）时只允许补完断句并收束。两者都不得越过门禁上限。

### `src/services/workflows/commands/generate-field.command.ts`

- `GeneratableField`：支持的单字段生成 Key 每个 key 对应 NovelConfig 中的一个文本字段

### `src/services/workflows/commands/refinement-completeness.ts`

- `countVisibleProseUnits`：修稿可见正文单位与服务商无关，只用于识别明显截短的结果。（原文：Provider-neutral prose units used only to reject a materially truncated revision.）

### `src/services/workflows/commands/review-revision-command.ts`

- `remainingRequests`：首次审修请求及三次续写跨恢复共用同一额度，恢复不能重新计数。（原文：The initial request plus three continuations share this bound across recovery.）

### `src/services/workflows/creative-workflow-launcher.ts`

- 加载定义期间可能有并发重放先登记同一主进程工作流，恢复后须防止重复注册。（原文：Definition loading can yield. A concurrent replay may have registered the same main-issued workflow while this caller was awaiting its definition.）

### `src/services/workflows/directory-workflow.ts`

- 注入节奏指导到 context，供 Command 读取

### `src/services/workflows/draft-recovery-workflow.ts`

- `createDraftRecoveryWorkflow`：草稿恢复须使用作者选择的持久身份，不能按时间自动挑选候选。（原文：The author selects a durable identity; this never discovers a candidate by recency.）

### `src/services/workflows/structured-batch-executor.ts`

- 紧凑单项重建只接收受限的领域事实，不能把已截断的部分输出再交给模型。（原文：Rebuilds one output-limited item from bounded domain facts; never receives partial output.）
- 纯语法修复的冻结证据须含全部输出字段与覆盖规则，不得携带用于生成值的大段来源正文。（原文：Optional immutable, compact syntax-only repair evidence. It must carry every output field and exact coverage rule, but never the large source prose used to generate values.）
- `maxBatchItems`：单批最多项目数按产品与契约确定，不作为模型能力值。（原文：Product/contract boundary for one semantic batch; never a model capability.）
- `maxCompactSingleFallbacks`：紧凑回退既受总次数限制，每个输入键也最多消耗一次。（原文：Total compact single-item attempts; each input key may consume at most one.）
- `acceptedArtifacts`：已接纳产物只含完整通过校验的响应，排除被拒、截断和已替换的尝试。（原文：Only fully validated responses; rejected, truncated and superseded attempts are excluded.）
- `terminal`：消费方原样抛出：服务商以上下文超长拒绝（保留登记的错误码），或取消造成的中止（保留取消身份）。
- `match`：Electron 可能给 IPC 异常加前缀，发送前拆分范围只能依据主进程规划器给出的有界整数。（原文：Electron may prefix an IPC error message. Only the main planner's bounded integer decision authorizes this pre-dispatch range split.）
- 本次执行已使用过唯一一次语法修复：再次语法损坏时不再重复修复， 让坏文本直接进入下方解码；解码失败路径会在预算内拆半或回退 紧凑单项重建，而不是在解码前整体终止。
- JSON 无法解码通常意味着输出被模型输出上限截断（截断不总是携带 可提取的结构化诊断）。只要批次含多章就拆半重试：让每一半在更小 的输出预算内完整生成；拆到单章仍未通过时，再回退到紧凑单项重建。
- 输出合法但缺少目标项。只有本批经历过语法修复（截断证据）时才值得 继续语义重试：语法修复只能闭合已写内容、不能补造尚未生成的章节， 因此在预算内把本批拆半或回退紧凑单项重建。普通漏写（模型 stop 且 无截断证据）保持 fail-closed，避免对偷懒输出无限重试。
- 取消造成的中止经 terminal 原样交给消费方抛出，各命令的失败包装不能把取消身份丢掉。

### `src/services/workflows/structured-syntax-repair.ts`

- `preservesStructuredJsonEvidence`：语法修复只能更正 JSON 标点或补缺失的闭合符，必须完整保留标量证据和容器结构。（原文：Repair may alter JSON punctuation only. Scalar evidence and container shape must remain identical; the sole exception is appending missing closers.）

### `src/services/workflows/workflow-cancellation.ts`

- `CANCELLATION_CODE`：仓库里所有取消码都是 CANCELLED 或以 _CANCELLED 结尾，例如 GENERATION_WORKFLOW_CANCELLED；模型的结束原因 cancelled 也算。
- `isWorkflowCancellation`：这次中止是不是取消本身造成的。认不出的错误一律不算，取消窗口里的真实错误才能照常记失败。 包装层的 catch 只凭它决定能否换成 WorkflowCancelledError；取消标记已置位只能停止重试，不能改写错误。

### `src/services/workflows/workflow-main-generation.ts`

- `resumeHandle`：恢复句柄必须是已持久化的精确导航身份，不得按最近运行推断。（原文：Exact persisted navigation identity. Never infer a recovery run from recency.）
- `onRunOpened`：第一次物理请求之前必须完成运行导航元数据持久化。（原文：Persist navigation metadata before the first physical request.）
- `createWorkflowMainGenerationRuntime`：同一作者动作的各阶段分别冻结来源，但全部共用主进程根运行。（原文：Each stage freezes its sources; all stages of the author action share main's root.）
- 收到的是已核验且持久化的完整快照，计算相邻快照差异仅用于显示。（原文：These are verified durable full snapshots; this difference is display-only.）
- `outcome`：整个请求沿用同一 nonce，传输失败不能签发新 nonce 自动重试。（原文：Keep this nonce for the entire request; transport failures never mint a retry.）

### `src/services/workflows/workflow-utils.ts`

- 剥除文本中可能包含的 <think>...</think> 思维链标签 用于清洗大模型在生成正文时输出的思维链，避免其被持久化写入磁盘文件
- `withRetry`：带重试的异步操作包装器 @param fn 要执行的异步函数 @param maxRetries 最大重试次数（不含首次执行） @param label 操作标签（用于日志） @param callbacks 步骤回调（用于输出日志） @returns 成功返回 { ok: true }，全部失败返回 { ok: false, error }。error 只放码（步骤表里的码，或报错带的稳定码），不放原文。
- `errMsg`：已取消时不再重试，真实失败照常交回；失败记录只存码，日志按冻结的界面语言说明。
- `retryCount`：每步重试次数，默认 2
- `stopOnFailure`：true = 任一步骤最终失败后立即停止，不再执行后续后处理
- `cancellation`：由所属工作流传入的取消标记，防止 LLM 返回后继续落盘。
- `stepError`：真实失败先记进后处理状态，再看取消：取消只决定后面不再跑，不能盖掉已经发生的失败。
