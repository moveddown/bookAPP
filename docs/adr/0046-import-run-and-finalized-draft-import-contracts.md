# 导入运行与定稿草稿导入的共享契约

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`import-run.ts`、`import-generation.ts`、`import-global-facts.ts`、`import-fill-empty.ts`、`finalized-draft-import.ts` 定义导入运行的阶段、冻结的来源快照与收据。注释记录了哪些字段只在主进程、哪些对渲染端安全。

## 决定

导入运行的来源清单、授权与身份只留在主进程；渲染端拿到的是有界、安全的显示视图。作者原稿导入要把确认绑到被检查的章节清单与权威指纹，并在提交事务里复核。反推结果写进设定、文风与蓝图一律只补空白，不论用途和导入目标（2026-11-28，#855 后续）。下面按文件列出各条口径。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/finalized-draft-import.ts`

- `expectedAuthorityFingerprint`：作者原稿预览时冻结，提交事务里复核（原文：Frozen during author-manuscript preview and rechecked in the commit transaction.）
- `expectedManifestFingerprint`：把确认绑定到被检查的那份章节清单（原文：Binds confirmation to the exact inspected chapter manifest.）
- `expectedCommitManifestFingerprint`：把收据绑定到本次操作写入的恰好那批新增章节（原文：Binds the receipt to the exact new-only chapter subset written by this operation.）

### `src/shared/import-fill-empty.ts`

- `ImportFillField`：只补空白：每个可补字段按类型判空，非空且与反推值不同的进建议。
- `FILL_RULES`：suggest=false：导入章数不是作者计划的总章数，只在项目总章数为空或仍是建库默认值时补上，不当作建议。
- `projectDefault`：总章数 100、每章 3000 字、三幕结构、第三人称有限是建库时 project_core 的列默认值。项目里的值等于它就算空白，反推值照补（维护者 2026-11-28 选定）。作者有意设成同样的值也会被补上，这是接受的后果，而且只在导入的只补空白写入里生效。只用来判断项目现值，反推值碰巧等于默认值时仍算反推结果。

### `src/shared/import-generation.ts`

- `IMPORT_SLOT_MAX_REQUESTS`：一个导入 slot 最多发出的请求数（含推演、语法修复和补卡）。主进程按请求序号核对，根的额度更大也不能超过。
- `ImportGenerationSlot`：持久的导入检查点，绝非渲染端选定的生成根（原文：A durable import checkpoint, never a renderer-selected generation root.）

### `src/shared/import-run.ts`

- `ImportCoreWriteMode`：导入运行一律 fill-empty（2026-11-28，#855 后续）：非空字段不动，不同的反推值进 suggestions，已有蓝图的章不调模型、不改动。维护者原话：「继续导入」「重新开始」一律只补空白，不会再丢作者手改的设定。对话框新建的项目除 `projectDefault` 列出的四项外都是空白，又没有蓝图，所以首次导入的结果与原来的整体写入一致；导入运行不再冻结写入模式，也不再带导入目标。replace 只剩直接提交全局事实的通道使用。
- `IMPORT_STAGE_PLANS`：阶段顺序由运行用途和冻结的反推选项决定；作者原稿的反推放在后处理之后，知识库里已经有定稿正文。
- 蓝图分批、持久收据与仓库检查点共用的规范身份（原文：Canonical identity shared by blueprint batching, durable receipts, and repository checkpoints.）
- 存储提交前与渲染端重放共用的绑定检查（原文：Common binding checks used before storage commit and renderer replay.）
- `ImportSourceDisplayMetadata`：仅作显示的来源事实，路径、授权、凭据与服务商数据一律禁止（原文：Display-only source facts. Paths, grants, credentials, and provider data are forbidden.）
- `ImportSourceFileIdentity`：外部文件授权签发时捕获的别名，仅主进程用（原文：Main-process-only aliases captured while the external file grant is issued.）
- `sourceIndex`：主进程来源列表的下标，绝不由渲染端输入（原文：Index into the main-process source list; never supplied by renderer input.）
- `sourceChapterNumber`：单个来源内稳定的章归属（原文：Stable chapter affiliation within one source.）
- `content`：项目自有的冻结快照，外部授权有意不持久化（原文：Project-owned frozen snapshot; external grants are deliberately not persisted.）
- `ImportRunChapterSnapshot`：对渲染端安全的冻结章节快照，来源归属仍仅主进程（原文：Renderer-safe frozen chapter snapshot; source affiliations remain main-process-only.）
- `sourceIds`：与 sourceDisplay 对齐的每来源不透明 ID，仅主进程（原文：Opaque per-source IDs aligned with sourceDisplay. Main-process only.）
- `sourceFingerprints`：与 sourceIds 对齐的每来源指纹，用现行算法对单个来源 ID 计算，仅主进程。原注释称它为旧算法（Legacy），有误；旧算法的是 `legacySourceFingerprints`（2026-12-05，#872）。
- `authorityFingerprint`：作者原稿必填，从只读项目预览冻结（原文：Required for author manuscripts; frozen from a read-only project preview.）
- `expectedManifestFingerprint`：作者原稿必填，把确认绑定到被检查的章节清单（原文：Required for author manuscripts; binds confirmation to the inspected chapter manifest.）
- `authorInference`：作者原稿：「同时反推设定、架构、角色和蓝图」，创建运行时冻结。
- `ImportChapterTargetStatus`：对渲染端安全的检查元数据，章节正文与来源身份留在主进程内存（原文：Renderer-safe inspection metadata. Chapter content and source identities stay in main memory.）
- `targetStatus`：持久项目账本给目标章分过类之后才有（原文：Present once the durable project ledger has classified the target chapter.）
- `previewRemaining`：有界持久预览才有，旧的内存检查可省略（原文：Present for bounded durable previews; legacy in-memory inspections may omit it.）
- `authorInference`：「同时反推设定、架构、角色和蓝图」，创建运行时冻结。
- `ImportNovelFileSelectionRequest`：当前项目选择把解析绑到一个冻结的项目租约，早于读任何来源（原文：Current-project selection binds parsing to one frozen project lease before any source is read.）
- `manifestFingerprint`：作者原稿快照只暴露恢复其已确认提交所需的哈希（原文：Author-manuscript snapshots expose only the hashes needed to resume their confirmed commit.）
- `authorInference`：作者原稿：创建运行时冻结的「同时反推设定、架构、角色和蓝图」。
- `unfinishedSourceDisplay`：仍需用户重新授权的来源的安全显示事实（原文：Safe display facts for sources that still need user reauthorization.）
- `inspection`：由主进程冻结清单派生的、有界且渲染端安全的视图（原文：Bounded renderer-safe view derived from the main-process frozen manifest.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/generation-controller.test.ts`

- `index`：导入后的冻结历史原样带着原作品号：只有原作品号能在索引里认出它。

### `electron/controllers/__tests__/import-controller-persistence.test.ts`

- 重选同一来源应续接已存的英文运行，即便界面换成中文并签发新运行号。（原文：An ordinary re-selection uses a fresh UI run id and current Chinese UI locale, but matching source identity must resume the durable English run.）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- 导入运行的授权与收据校验（#474 B1）：先于写入抛出的与知识库交回的码都按导入运行的语言说明。

### `electron/controllers/import-controller.ts`

- `defaultFileIdentity`：原文件身份仅留在主进程内存，项目持久化只接收加盐 HMAC。（原文：Raw identities never leave main-process memory; project storage only receives a salted HMAC.）
- `selectedFileIdentity`：解析所选文件的路径在安全文件层之前，系统拒绝时 Node 只给错误号。
- 在第一个章节标题之前的内容 → 创建前言/序章
- `hasChapterHeadings`：如果内容中没有匹配到任何章节标题，则整文件视为一章
- 选择、限量读取和检查合为一次主进程操作，对外只给检查令牌及安全展示信息。（原文：Selection, bounded reading, and inspection are one main-process operation. The renderer receives only the final inspection token and safe display facts.）
- 重选按来源身份续接未完成运行，解析文案及失败均沿用持久化运行的语言。（原文：An ordinary selection may discover an unfinished run by source identity even when the renderer supplied a fresh run id and a changed UI locale. From this point onward, the durable run owns user-facing parsing copy as well as persisted failures.）
- `numbered`：预览编号仅供渲染层展示，稳定全局章号由 SQLite 按来源及源内章号分配。（原文：Preview numbers are renderer-only. Stable global numbers are assigned later from (opaque source id, source-local chapter number) in SQLite.）

### `electron/controllers/import-run-failure.ts`

- `importErrorLocale`：导入的运行语言来自请求或运行记录，界面语言取主进程配置。

### `electron/knowledge-base.ts`

- `importReferenceText`：稳定来源身份只用于参照导入，普通文本与定稿导入继续沿用各自身份规则。（原文：Reference-import-only seam with a stable identity; ordinary/finalized text keeps legacy behavior.）

### `electron/migrations/baseline-schema.ts`

- `importRunColumns`：早期导入表分次引入字段，升级既有库须补齐租约和清单约束。（原文：Import-run columns were introduced incrementally during pre-release development. Existing project databases must receive the same lease and manifest invariants.）

### `electron/migrations/m04-import-effect-ledger.ts`

- `applyM04ImportEffectLedger`：中央事务负责 M04 和版本推进，旧完成字段须逐字节保留作证据。（原文：The central runner owns the transaction and user_version. Old completion fields remain byte-for-byte evidence.）

### `electron/repositories/__tests__/import-run-author-inference-integration.test.ts`

- `runRemainingStages`：照导入对话框建的工作流，按运行冻结的阶段表从当前阶段一路跑到完成。

### `electron/repositories/__tests__/import-run-author-inference.test.ts`

- `authorRunAt`：作者原稿已定稿后，把运行推到某个反推阶段。

### `electron/repositories/finalized-draft-import-repository.ts`

- `deletedChapterNumbers`：留有删除收据的章号：这些章的缺口是作者删掉的，不是误导入。
- `FinalizedDraftImportRepository`：导入小说的不可分割数据库提交：正文、finalized 草稿与发布 outbox 要么全部 成功，要么全部回滚。operationId 只允许重放完全相同的规范化载荷。

### `electron/repositories/import-global-facts-repository.ts`

- `ImportGlobalFactsRepository`：导入配置、非角色架构及名单事实必须原子提交。（原文：Atomic import seam for config, non-character architecture and roster facts.）
- 历史 ACK 只证明当时提交的操作，不能证明当前项目仍是相同事实。（原文：Historical ACK only: proves the saved operation, not the current project facts.）
- 已提交的导入效果以只读回执提供权威证据。（原文：Read-only authoritative evidence for a previously committed import operation.）

### `electron/repositories/import-run-repository.ts`

- `RUN_OPTION_STAGE`：运行创建时冻结的选项，占导入账本里的一行，有这一行即选中。 它不是进度：completedBatches 不读它。
- `nextStageForRun`：完成只能走 complete()，所以 refresh 之后没有可推进的阶段。
- `ledgerBound`：快照是提交当时的蓝图。作者之后改或删这些章是正常编辑，收据只和提交账本比。
- 载荷、谱系或元数据任何一项校验不过都按收据损坏处理，不重放。
- `chaptersMissingBlueprint`：只补空白的运行只为还没有蓝图的章反推，已有蓝图的章不归本次运行。
- `present`：作者删掉蓝图的章要补回，不算已完成。
- `recordAuthorInference`：evidence_kind 只能取 M04 的四个值；legacy-checkpoint 是现有直接检查点（无收据）用的那个，校验也认它。
- `prepareImportsForBlueprintClearWithinTransaction`：清空蓝图前调用，返回要保留的蓝图提交记录；有导入正在运行时抛 BLUEPRINT_CLEAR_IMPORT_RUNNING。
- `authorManuscriptConflictGuidance`：作者原稿与现有定稿冲突时给作者的说明，带上章节号，按导入运行的语言写。
- `boundImportSlot`：槽位不合法就不可能开过；封存的运行不算。

### `electron/repositories/import-source-identity-repository.ts`

- `sourceId`：来源以位置为主键以支持原位替换，文件别名把重命名后的文件连回同一不透明身份。（原文：Location is primary so replacing a file in place preserves source identity. The file alias links a later rename to the same opaque id.）

### `electron/services/__tests__/import-generation.test.ts`

- `legacy`：master 上一次补卡可以在同一份 delta 里补完所有悬空端点（最多补到 8 张）。

### `electron/services/character-proposal-service.ts`

- 导入角色提议的操作号是 novel-import-global-<导入运行号>；找不到这次运行时分不出用途，界面用通用说法。

### `electron/services/draft-unit-migration.ts`

- 迁移缺少完整冻结章节集时保留旧汇总，不能用部分章节低估可恢复导入。（原文：Preserve legacy or interrupted source aggregates when their complete frozen chapter set is unavailable. Reconstructing from a partial subset would silently undercount a resumable import.）
- 原稿运行可只存新提交章而清单含重复章，缺少不可变快照时保留已有汇总。（原文：Some author-manuscript runs intentionally persist only newly committed chapters while the manifest also includes exact duplicates. Those missing immutable source snapshots cannot be reconstructed safely; preserve the existing aggregate instead of inventing a new value.）

### `electron/services/epub-extraction-service.ts`

- `extractEpubChapters`：EPUB 只按阅读顺序提取文字，图片、样式与阅读器排版不纳入导入。（原文：Extracts only the textual EPUB reading order; images, CSS and reader layout are intentionally ignored.）

### `electron/services/import-generation-source.ts`

- `captureImportGenerationContext`：导入生成的不可变材料须从捕获的数据库读取，渲染层样本无权提供。（原文：Read immutable import material from the captured database, not renderer samples.）

### `electron/services/import-generation.ts`

- `SINGLE_BATCH_STAGE`：批次号固定为 done 的阶段：开树点击的槽位键能用导入号重算。
- `ImportGeneration`：效果归既有导入检查点所有，生成服务只关联相应运行。（原文：Existing import checkpoints own effects; this class only joins their generation runs.）
- 空白回复没有可提交的内容，结构化批次会拆开重发，所以它不单独拒收运行；只有空白、没有一份可用输出时才拒收。 补卡批次失败后渲染端不再发请求（主进程也不再接），这最后一次补卡不拒收运行，它那批人列进缺卡提示。
- 导入运行要停在这一阶段且仍在进行；作者已请求取消时报取消码，渲染端才能如实显示已取消。
- `lineage`：清空蓝图退役了最新的运行，这条根就到头了：重新导入另开一条根，不等旧根上还在途的请求。

### `electron/services/import-inspection-store.ts`

- 每个渲染会话只持有一份待检查结果，重选须撤销先前结果。（原文：One renderer session owns at most one pending inspection; reselection replaces it.）

### `electron/services/import-source-identity-secret.ts`

- `loadApplicationImportSourceSecret`：导入来源 HMAC 密钥属于应用级，项目库不得持有。（原文：Application-level HMAC key. The project DB never receives this value.）

### `electron/services/project-archive-service.ts`

- `PRESERVED_SAFE_ID_FIELDS`：导入效果的命名空间与键由运行号和固定字面量拼成，各行互不相同（receipts 表有唯一约束），校验后保留原值。

### `electron/vector-store.ts`

- `getDocumentIntegrity`：稳定导入须同时复核文档提交行及每个规范分块。（原文：Validate both the document commit row and every canonical chunk for a stable import.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/dialogs/ImportNovelDialog.tsx`

- `resumableFailure`：取消的运行也会残留上次的原因，只在失败时显示。

### `src/components/stage/run/ImportSuggestions.tsx`

- `ImportSuggestions`：作者原稿反推只补空白；与已有内容不同的反推结果在这里逐条采用。 列表每次从收据和当前设定算出来，采用过或作者改成一样的不再出现。
- `session`：建议存在这次运行的收据里：同一作品重开后会话换了新的，用当前会话照样能读；换成别的作品就不显示。 只随会话本身变化，设定页改字段不触发重读。

### `src/services/workflows/__tests__/import-failure-copy.test.ts`

- `importStopsAtGenerationBegin`：主进程在生成开始前就以码拒绝这一步；cancelFirst 时作者先点了取消。
- `blueprintFailure`：结构化批次的会话在发请求时就抛出：蓝图推演按批次失败收尾。

### `src/services/workflows/__tests__/import-inference-syntax.fixture.ts`

- `unclosedNovelConfig`：真实模型（DeepSeek V4.1 Flash）的导入推演原文：novelConfig 少了闭合的 `}`。

### `src/services/workflows/__tests__/import-run-orchestrator.test.ts`

- `storedText`：续导入面板按界面语言说明存下的失败。

### `src/services/workflows/__tests__/import-workflow.test.ts`

- `cancelDuringFirstChapter`：主进程收到取消请求后，这一批剩下的章节都被拒绝；reply 是这时 kb:import-reference-text 给的回答。

### `src/services/workflows/commands/__tests__/import-novel.command.test.ts`

- 此断言仅核验渲染端构造的 IPC 收据，不能作为 SQLite 已持久化的证据。（原文：This checks the renderer's synthetic IPC receipt, not SQLite persistence.）

### `src/services/workflows/commands/analyze-style.command.ts`

- `fillEmpty`：作者原稿导入只补空白：保存结果按库里的值发布，作者还没保存的文风保留。
- 返回实际保存下来的文风（作者原稿补空时可能保留原值）；不返回就当作照写。

### `src/services/workflows/commands/import-inference-contract.ts`

- `ImportRecoveryTarget`：一位还没有角色卡的人。合同允许不同人物同名，所以按出现位置算，note 是原稿里的身份，用来区分同名的人。
- `importEndpointRecoveryTargets`：名单里的人逐条算、按模型列的顺序（和卡上或彼此同名也是另一个人），再是关系指向、卡和名单里都没有的名字（按被指向的次数）。
- `importRecoveryBatches`：按出现顺序连续切，每批最多三位；遇到和本批同名的人就另起一批，模型回的卡按名字就能对上是哪一位。中途停下时没卡的总是排在后面的人。
- `accepted`：按顺序用上的补卡批数。遇到第一批不合格就停，后面的批不再算。

### `src/services/workflows/commands/import-novel.command.ts`

- `ImportedChapter`：拆分后的章节数据（从 context.data 中传递）
- `importGenerationSelection`：导入生成身份必须来自持久编排器，不得借用界面工作流 ID。（原文：Import identity comes from the durable orchestrator, never the UI workflow ID.）
- `importRunPurpose`：导入运行的用途：作者原稿反推停下时的说明与参考小说不同。
- 作者原稿只从作者自己的正文取材，不混入项目里的参考小说。
- 根的请求额度或这个导入 slot 的请求序号用完，某批到了模型却没拿回完整结果（失败、截断），或拿回的卡不合格时，不再发后面的批次，已补出的卡照常提交，其余的人列进缺卡提示。取消、租约过期这类错误照常抛出。
- ===== 解析 JSON 结果 ===== Keep the exact visible candidate even when the legacy name-based contract rejects ambiguity. This is not a formal fact or an adoption authorization.

### `src/services/workflows/import-run-orchestrator.ts`

- `stopIfCancelled`：取消在安全边界生效：这句进运行卡片的步骤详情与日志，按导入运行的语言写。
- `ImportRecordKey`：收据或检查点与持久化记录对不上的目录键：每句都接上继续或重新导入的办法。
- `importRecordError`：收据或检查点与持久化记录对不上：作者无法自行修复，只能继续或重新导入。
- 续租拿回的执行身份变了，与主进程判定的执行代号过期是同一件事，用同一句说明。
- 只有取消本身造成的中止才在边界记为取消；取消请求之后的真实错误照常记失败。
- `code`：生成开始或发送前就被预算、阻断拒绝时报错只有裸码，在这里换成导入的说明；码只进诊断日志。 只改写生成阶段（global、style、blueprints）：非生成阶段抛出的码保留原报错。
- 续跑时先按原检查点重放已提交的批次，再对没被它们覆盖的章分批。 蓝图集合在两次运行之间可能变了，重新分批会和旧检查点重叠。

### `src/services/workflows/import-suggestions.ts`

- `SUGGESTION_STAGES`：补空导入在 global、style 两个阶段的收据里记下建议。
- `loadPendingImportSuggestions`：还没采用的建议：当前设定已经等于反推值的（采用过，或作者自己改成了一样的）不再列出。
- `adoptImportSuggestions`：把选中的建议一次写进项目设定。采用的几项按库里的值显示并算已保存； 点击之后作者又改过的项保留界面上的值并仍算未保存，设定页里其他还没保存的改动也保持原样。

### `src/services/workflows/import-workflow.ts`

- `executionOwner`：导入各步骤共用一个冻结的渲染端执行身份。（原文：One frozen renderer execution identity for every step in this workflow.）
- `authorChapterNumbers`：作者原稿写入必须携带持久清单中的章号。（原文：Durable manifest chapter numbers; required for author-manuscript writes.）
- `required`：兜底说明按导入运行的语言写，不跟随当前界面语言（interfaceLocale 随 run.locale）。
- `durableReceipt`：重放须经主进程仓库重算哈希并校验结构，与持久收据不同的渲染端对象必须拒绝。（原文：Re-read through the main-process repository so replay receives the same canonical rehash and schema checks as get/commit, then reject any renderer-side object that differs from that durable receipt.）
- 取消判定只凭这个码，必须带上。
