# 定稿提交与实体稿发布

定稿以编辑器提交的不可变正文快照为输入，SQLite 中的定稿内容是事实源，根目录章节文本是可恢复的实体稿发布投影。一次定稿在数据库事务中更新正文与状态并登记发布任务，随后由实体稿发布器原子落盘并记录结果；落盘失败表现为“定稿已提交、实体稿待发布”，可以安全重试。完成结果携带定稿 ID、内容哈希和编辑器修订号，只有仍对应已提交快照的标签页才能清除未保存状态；提交后继续产生的本地编辑必须保留并显式进入冲突状态。

## 修订：章节的定稿可以被替换（2026-11-03，[ADR-0024](0024-replace-finalized-chapter-via-reopened-draft.md)）

每份定稿的正文快照和收据一经提交就不再改变。章节的权威定稿可以被替换：登记过重开关系的重开稿定稿时，commit 在同一事务里把本章原来的定稿降为只读的 `superseded`，再提交新定稿与收据。同一章任何时刻至多一行 `finalized`，由唯一写入口 `FinalizationRepository.commit` 在事务里保证。被替换的定稿不再发布实体稿，它留下的实体稿和知识库文档由新定稿后处理里的清理步骤处理。

## 修订：finalized 与 superseded 的唯一写入者（2026-11-05，[ADR-0025](0025-chapter-trash-soft-delete-and-restore.md)）

`finalized` 与 `superseded` 只由 `FinalizationRepository` 写。commit 替换、遗留重复定稿修复、从回收站作为旧版本放回，都经 `demoteToSuperseded`；从回收站放回原位经 `reinstateDeleted`，它在同一事务里检查本章至多一行 `finalized`，并把这份定稿的实体稿重新置为待发布。删除只把行标为 `deleted`，由 `ChapterDeletionRepository` 写。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/__tests__/finalization-step-error.test.ts`

- `contractCodes`：合同解析函数抛出的每个码都会在提交时记到「角色状态更新」步骤上（#552）；从源码取全集，新增的码漏登记时这里先红。

### `src/shared/finalization-generation.ts`

- `notesBaseline`：notesBaseline 是实际的先前派生笔记，只作提交时的比较基线（原文：Actual prior derived notes, used only as a commit-time comparison baseline.）
- `latestAttempt`：本运行（不是整个 root）最近一次尝试。章节要点与角色状态共用一个 root，作者重试据此判断本运行是否还有在途请求、上次结果能否提交。
- `finalization-generation:begin`：retryRunId：作者点重试时看到的那次运行。它没有留下可以提交的结果时，主进程在同一 root 另开运行， 按 modelId（作者现在的分工模型）重新生成；有可提交的结果时沿用它。
- `finalization-generation:execute`：recoverFrom：以最近一次未成功尝试的 attemptId 为幂等键重新请求一次。界面重试改用 begin 的 retryRunId，不再发它。

### `src/shared/finalization-step-error.ts`

- `StepRetry`：失败后再点「重试」有没有用，决定界面摆不摆重试、说明末尾补不补「请点『重试』」： prompt 有用，说明末尾补提示；described 可能有用，说明里已写明前提，不再补；never 结果也一样，不摆重试； after 要等那一步成功后才有用，整卡重试会把它排在那一步之后一起重跑。
- `CHAPTER_RESTORED_REPROJECTION_PENDING`：从回收站恢复的章：知识库文档在删除时已清掉，kb_import 记这个码等重导（ADR-0025）。
- `POST_PROCESS_INTERRUPTED`：后处理在这一步做完之前就停了（取消、前面的步骤失败或应用退出）。
- 定稿后处理步骤的错误码。步骤记录里存错误码本身，界面展示时再按当前界面语言换成作者可读说明。
- `FINALIZATION_STEP_ERRORS`：enMany：{names} 有多个文件时的英文。
- 写生成记录失败时主进程把整个 root 阻断，重试同样被拦下。
- 生成记录缺了没写进去的尾部、已被丢弃或校验不符，不能拿来提交或修正。
- 角色状态字段已由更晚章节写过或来源对不上（#491），提交拒写；正文定稿不受影响。
- 模型连续几次的回答都不合角色状态的格式要求（#552）。重试另开一次运行，按现在「定稿后处理」的分工模型重新生成。 章节要点与角色状态提交都会抛这个码，说明不能只讲角色卡。
- 生成期间字段被作者或其他提交改过（#484）。重试沿用生成开始时冻结的角色状态，仍会拒写。
- 生成开始后正文依据的连续性记录变了（#512）：运行冻结的上下文不会变，重试先按来源已变拒绝。 CONTEXT_CHANGED 比对的字段提交前的来源校验已整组比过，按同一情形说明。
- 定稿时在场的角色后来被删除（#512），重试同样先按来源已变拒绝。
- 作品放在不支持硬链接的磁盘上，知识库每次提交都失败（#571）；搬到支持的磁盘后重试才有用。
- `entryOf`：旧版本存下的步骤错误带 IPC 包装，先去掉再查表。
- `finalizationStepErrorCode`：本流程认识的错误码（去掉 IPC 包装）；不认识时返回 undefined，原错误照常保留。
- 用函数替换：文件名里的 $ 不当替换模式。
- `planFinalizationRetry`：一张定稿后处理卡（步骤名到结果）的重试安排。rows：可以单独重试的未成功步骤，各自对应这次重试要跑的步骤； card：「重试失败步骤」要重跑的步骤，按卡上顺序；retired：现在流程已没有的步骤，不重试。 现有步骤没有错误或错误没登记的照常可以重试。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/authoritative-chapter-sequence.ts`

- `AuthoritativeChapterSequenceError`：同一章有多行定稿，或主进程交来的章号不合法时，下一章无从确定。
- `next`：追加类入口（批量、新建章节、蓝图生成、导入）从这一章往后接，不往缺口里填。
- `writable`：现在能开写的章号，从小到大：每段缺口的第一章，加上 next。
- `readWritableChapters`：渲染端读取定稿序列的唯一入口。缺口是合法状态；重复定稿或章号不合法时抛 AuthoritativeChapterSequenceError。

### `src/services/auto-next-chapter.ts`

- `getAutoNextChapterPrefill`：定稿后的自动操作只负责打开紧邻的、尚未开始的章节创作窗口。 它不会直接调用模型，也不会覆盖已有草稿。

### `src/services/finalization-client.ts`

- `commitFinalizationSnapshot`：只接受已冻结快照；调用处不能把任意正文/目标路径塞给 retry。
- `retryFinalizationPublication`：实体稿重试只带已提交的 finalizationId，正文和路径始终从 SQLite outbox 读取。

### `src/services/finalization-snapshot.ts`

- `FinalizationSnapshot`：定稿输入在用户确认时冻结：后续异步流程只能消费这里的内容与会话， 不允许回读数据库正文来替换编辑器可见内容。
- `finalizationContentRevision`：约定：编辑器修订从 0 起，持久化的定稿来源修订从 1 起，函数里的 +1 看不出这层约定（原文：Editor revisions are zero-based; persisted finalization source revisions start at one.）
- `reconcileFinalizationCompletion`：纯 reconciliation seam：只有仍是同一个项目会话、同一草稿、同一修订且正文未变 的 tab 才能被旧完成事件结算为已定稿。否则保留用户后续输入并记录冲突。

### `src/services/project-service.ts`

- 只用完成事件携带的不可变快照结算 tab。不得为此回读数据库正文， 否则完成事件可能覆盖用户在定稿等待期间的新编辑。
- `syncFinalizedDraftTab`：将定稿完成事件与原始不可变快照进行精确 reconciliation。 绝不回读数据库正文：完成事件晚到时必须保留用户后续编辑。

### `src/services/workflow-guards.ts`

- `pending`：只是还没轮到（上一章还在整理），不是出错，界面不用错误样式。
- 关键步骤都没记失败、且还有运行占着上一章：只是还没跑完。批量运行一直占着本批各章，所以必须先看有没有记失败。

### `src/stores/draft-store.ts`

- `fetchChapterDrafts`：直接读一章的草稿列表，不写入 store，不受 loadAllDrafts 请求序号影响。
- `editorState`：必须在第一次 await 前冻结标签；否则动态导入/身份解析期间的新输入 会被误当成提交基准，并在完成回执到达时被覆盖。

### `src/stores/editor-store.ts`

- `draftId`：数据库草稿标识，用于定稿事件精确定位已打开的虚拟草稿。
- `draftStatus`：数据库草稿状态；定稿或归档状态必须只读。
- `contentRevision`：内容变更代次，用于阻止异步保存响应覆盖保存期间的新输入。
- `finalizationId`：已提交定稿的稳定身份，供发布重试和冲突提示关联。
- `finalizationPublication`：实体稿发布投影状态；pending 表示数据库已定稿但文件待发布。
- `finalizationConflict`：完成事件落后于本地编辑时保留的显式冲突信息。
- `settleTabSave`：按保存开始时的快照结算；期间有新输入时只更新已保存基准。
- `settleMergedRevision`：结算修订合并；期间有新输入时保留当前正文与未保存状态。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/stage/chapter/PostProcessSteps.tsx`

- `PostProcessSteps`：定稿视图里的后处理（F-090、F-091）：正文文件与后处理流水线逐步列出完成、处理中或失败。 重试有用的失败步骤各自可以重试，「重试失败步骤」只在至少有一步能重试时出现，重跑哪些由修复工作流按同一份安排选。 正文文件写入失败时重试的是已提交的发布（F-089），不重新定稿。 正文文件这一步只有本次打开期间定稿过才知道结果，否则不列出。 旧版本跑批里留下、现在流程已没有的步骤照常列出，不论当时成败都说明它已不再运行，不摆重试，也不算进完成数。

### `src/components/ui/use-post-process-status.ts`

- `getStepPresentation`：规则：新的后处理运行在尝试任何一步之前先持久化每一步，数据库默认 ok = false，所以要靠持久的失败证据把待处理与失败的尝试区分开（原文：A fresh post-process run persists every step before it attempts any of them. The database default is `ok = false`, so distinguish that pending shape from a failed attempt by requiring durable failure evidence.）
- `usePostProcessStatus`：读一个后处理 scope 的最新一次运行，定稿完成或任一工作流结束时重读。 定稿视图的后处理步骤用它。busy 由忙转闲时也重读：失败的修复不发 WORKFLOW_COMPLETE，否则失败说明会停在上一次。重读期间 refreshing 为真。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/generation-controller.test.ts`

- `finalizeIntoKnowledge`：照定稿后处理的顺序：先提交定稿，再导入知识库，最后登记文档身份。

### `electron/controllers/db-controller.ts`

- 派生定稿笔记须和产物及 ACK 在同一个主事务提交。（原文：Derived finalization notes are committed with their artifact and ACK in one main transaction.）
- `postProcess`：定稿先提交（finalize-chapter.command.ts 的 commitFinalizationSnapshot），后处理写失败不影响已保存的定稿。

### `electron/database.ts`

- 后处理在渲染端跑，打开项目时不会有还在跑的跑批。

### `electron/migrations/baseline-schema.ts`

- `outboxColumns`：兼容早期 #23 预览数据库：该表一旦已经存在，CREATE TABLE IF NOT EXISTS 不会补列。正文快照必须留在 outbox，重试时不能再从可变 contents.body 回读。
- 只在本次确实新增列时回填旧行。之后空正文也可能是合法冻结快照，绝不能在 每次项目重开时又把它替换为可变 contents.body。

### `electron/repositories/__tests__/finalization-repository.test.ts`

- `targetFileName`：第二次调用在物理文件已经出现时可能计算出不同的碰撞候选；不能因此破坏幂等。

### `electron/repositories/chapter-deletion-repository.ts`

- 这次定稿发布实体稿时用的章号、标题和正文快照；行已彻底删除时为 null。

### `electron/repositories/draft-repository.ts`

- DraftRepository — 草稿 (drafts 表 + contents 联动) 草稿是创作栈的主线。status='finalized' 代表定稿。 正文统一存储在 contents 表中，drafts 只持有 content_id 外键。
- `sealsLineage`：当前权威定稿是作者确认过的事实，只按自身正文与收据判定，不再追溯它当初由哪一稿写成。 否则作者在「留作草稿」批次后改过前面某章再逐章定稿，之后每一章都会被早已确认的 历史永久拒绝保存（#438）。候选稿仍沿整条链追溯。
- `tx`：事务内原子分配 version，避免 getNextVersion + create 竞态
- `target`：状态必须与 DELETE 位于同一权威事务；菜单打开时的 renderer 状态 不能授权删除在确认期间已经定稿的事实。

### `electron/repositories/finalization-repository.ts`

- `contentSnapshot`：outbox 内冻结的不可变正文；发布和重试绝不回读 contents.body。
- `FinalizationRepository`：定稿的数据库事实源。正文、字数、定稿状态与发布 outbox 必须由同一个 SQLite transaction 共同提交；任何一个 statement 失败都会回滚其余变化。
- 导出按章取最高版本的权威定稿，并在同一事务内冻结。（原文：One transactionally frozen, highest-version finalized fact per chapter.）
- renderer 可能在主进程已提交而响应丢失后重发同一冻结快照。此时新生成的 finalizationId/碰撞候选文件名都不能破坏幂等性，必须返回原提交。
- 定稿收进知识库的文档身份到章号；知识库凭它区分定稿章节与作者导入的资料（两者都写项目副本）。

### `electron/repositories/post-process-repository.ts`

- PostProcessRepository — 后处理跑批 (post_process_runs + post_process_steps) 每次后处理产生一个 Run（UUID 主键），下属多个 Step。 通过 trigger_source_type + trigger_source_id 溯源到业务实体。
- 步骤收据和跑批汇总必须在同一事务里切换为成功。
- 全量重跑可能把已成功步骤重新置为失败，汇总不能保留旧 true。

### `electron/services/__tests__/finalization-generation.test.ts`

- 确定性夹具只验证既有定稿保存路径，无法证明模型对内容的理解。（原文：Deterministic output proves the existing save path only, not model interpretation.）

### `electron/services/__tests__/finalization-service.test.ts`

- 即使其他路径随后错误地改写了 contents，重试也只能使用 outbox 的冻结快照。

### `electron/services/__tests__/main-generation-owner.test.ts`

- `first`：「留作草稿，等我审稿」批次：第 2 章以第 1 章候选稿为前驱。
- 作者审稿时改了第 1 章（编辑保存或合并修稿都是原地改正文），然后逐章定稿。

### `electron/services/__tests__/portable-author-file-names.test.ts`

- `finalizeChapter20As`：定稿时稿件名由 resolveManuscriptTarget 按标题生成，知识库文档名按定稿后处理的写法拼。

### `electron/services/finalization-service.ts`

- `committed`：false 代表数据库事务从未提交；true 则数据库定稿事实已存在。
- `FinalizationService`：主进程定稿应用服务：SQLite transaction 是事实源，实体稿仅为可恢复投影。 retry 只接收 finalizationId，正文、标题和目标文件名都只从已提交 outbox 读取。
- 上次响应可能在客户端收到前丢失。复用既有 finalizationId 与目标文件名， 而不是因新的 UUID 或文件碰撞创建第二次提交。
- 写实体稿期间换了作品：发布结果不记进另一部作品的库；原作品的 outbox 仍是待发布，重新打开后重试即可（同内容幂等）。
- outbox 在事务内已经以 pending 创建；即使补记错误失败，也不能把已提交事实伪装为回滚。

### `electron/services/generation-draft-effects.ts`

- `chapterFinalized`：审稿批次不替作者定稿；作者开始定稿其中一章即结束这一批，剩下的章另起一批（#568）。 按章查：作者定稿的可能是该章更旧的草稿。批次只能写还没定稿的章，所以这里查到的定稿都在批次之后。

### `electron/services/manuscript-publisher.ts`

- `resolveManuscriptTarget`：生成仅属于受信项目根目录的实体稿路径。目标名称会在 SQLite outbox 中冻结， 重试绝不重新接受渲染进程提供的路径或标题。
- `publishManuscript`：临时文件写入后在同一目录原位 rename。若重试时发现同内容目标已存在，视为 上次 rename 成功但状态回写中断，保持幂等；不同内容则永不覆盖。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/editor/use-draft-actions.ts`

- `Occupier`：谁占着、占着什么。批量自动定稿只写它自己的章节，但定稿都要更新全书共用的角色状态、 连续性与章节要点，所以别的章节的批量也会拦住本章定稿；这时不能说「占着这一章」。
- `canFinalize`：能否定稿：项目、元数据就位，本章没有写作任务在跑，也没有进行中的定稿或待处理的定稿冲突（ADR 0003 要求冲突显式保留， 再定稿会清掉它）。所有定稿入口都看这一项，finalize 自己也再查一次。
- `finalize`：定稿：冻结标签里可见的正文（含未保存的修改）作为提交快照。
- 确认框开着时也可能有运行占上本章；先查，免得清掉标签上的定稿冲突却没有发起定稿。
- `retryManuscriptPublication`：实体稿失败后只按已提交的 finalizationId 重试；不再交回正文或路径。
- `repairFinalize`：修复定稿后处理 — 不传 stepKey 时只重跑重试有用的失败步骤

### `src/services/workflows/__tests__/repair-finalize-workflow.test.ts`

- `failedCharacterRun`：上次后处理留下一个失败的角色状态步骤：整卡重试会选中它。其他通道不该被调用。

### `src/services/workflows/batch-chapter-workflow.ts`

- `captureBatchFinalizationSnapshot`：自动定稿与草稿标签须绑定同一不可变快照，未改标签转只读，并发编辑显式留作冲突。（原文：Bind the draft tab opened by GenerateDraftCommand to the same immutable snapshot consumed by automatic finalization. Existing reconciliation then marks an unchanged tab read-only and preserves any concurrent author edit as a conflict instead of silently closing or overwriting it.）
- 标签绑定只是渲染投影，未打开或已关闭时定稿仍可用数据库来源。（原文：Editor binding is a renderer projection. Finalization can still use its database-backed fallback when the tab was not opened or already closed.）
- committed 为 false 时重试根本没执行（定稿记录已不在、会话不对），不能说定稿已提交。

### `src/services/workflows/chapter-workflow.ts`

- `contentRevision`：contentRevision 必须与作者看见的正文一起捕获，标识渲染端编辑代数。（原文：Renderer edit generation captured with the body shown to the author.）
- `finalizeResourceClaims`：定稿与修复后处理声明的资源：本章，加上定稿要更新的全书共用资料。定稿入口先按它查占用。
- `onComplete`：定稿界面结算只由携带 immutable snapshot 的 FINALIZE_COMPLETE 完成；不要在 workflow onComplete 中重新读 DB 并打开/覆盖旧 tab。
- 按行与整卡重试都按当前状态重算卡上的安排：界面可能还拿着旧状态，重试结果也一样的失败不重跑。
- 修复运行也冻结一次模型租约，全部 LLM 后处理共享一个预算。
- 后处理修复不会产生新定稿快照，只请求项目资源刷新。

### `src/services/workflows/commands/__tests__/finalize-postprocess-character.integration.test.ts`

- `repairContext`：修复工作流每次新开一个运行，上下文里没有前一次冻结的模型。
- `retry`：与卡片上的重试同一套参数。

### `src/services/workflows/commands/__tests__/finalize-retry-rule.test.ts`

- 落库的步骤原因就是 executor 抛出的 message，重试规则只读它。

### `src/services/workflows/commands/finalize-chapter.command.ts`

- `buildFinalizePostProcessSteps`：构建章节定稿后处理步骤列表 每个步骤都是独立的 PostProcessStep，由 runPostProcessPipeline 统一调度执行、持久化状态、支持单步重试。 导出供 createRepairFinalizeWorkflow 复用。 @param project 当前项目信息 @param chapterNumber 章节号 @param chapterTitle 章节标题 @param draftContent 定稿正文内容
- `stepKeys`：只跑这些步骤；不给时跑全部。
- `RunFinalizePostProcessCommand`：章节要点和角色卡后处理共用本次运行冻结的模型与预算。（原文：One post-process run freezes one model and one budget across notes/cards.）
- `explicit`：流水线自动重试前只捕获一次待重试结果，避免传输重试更换了目标。（原文：Capture once before the pipeline's withRetry; a transport retry must keep the same failed result.）
- `latest`：章节要点与角色状态共用一个 root，只能看本运行自己的最近一次尝试。
- 没有可提交结果时，主进程按 retryRunId 另开运行，用作者现在的分工模型重新生成；能提交的角色状态结果只做校验与写入。
- SQLite 正文、状态和 publication outbox 由主进程在一个事务内提交。这里绝不 再读取旧数据库正文，也不以 renderer 路径写实体稿。
- 事实已提交就立即通知 reconciliation；即使实体稿或后处理随后失败，也绝不 将数据库定稿回滚为 draft，更不能让旧完成结果覆盖后续编辑。
- 3. 通过 PostProcessPipeline 执行后处理（状态持久化 + 支持重试）

### `src/services/workflows/stage-notice.ts`

- `FINALIZE_POST_PROCESS_KEY`：定稿执行器把本次后处理的步骤结果放在 context.data 的这个键下。

### `src/services/workflows/workflow-utils.ts`

- `key`：唯一标识，如 'chapter_notes'
- `critical`：关键步骤（失败阻断下游工作流）
- `scope`：唯一标识，如 'chapter_1_finalize'
- `onlyFailed`：true = 只重跑失败步骤（修复模式）
- `rerun`：修复模式下点名要重跑的步骤，即使已记为成功。
- `createdAt`：createRes.id 是本次跑批的唯一身份。禁止再以“最新一条”反查： SQLite 时间精度为秒，并发创建时反查可能拿到同秒内的另一条 Run。
- 最终汇总也必须按本次 runId 读取，避免并发跑批互相串台。
