# 审修证明只冻结保存要读的字段

2026-11-20，#702 PR 2。

## 背景

审稿、修稿开跑时，主进程把这次要用的全部材料冻结进运行的 `binding_json.sourceManifest`（审修证明）：项目配置、世界观、角色状态、前文全部定稿原文、蓝图、本章目标、预检命中，同一份 JSON 还原样存进作者输入 `review-revision-context`。

前文越长，证明越大，长篇撞上两道上限：

- 作者输入单项 8 MiB（`GENERATION_AUTHOR_INPUT_TOO_LARGE`）：前文 1000 章、每章 3000 汉字时开跑即失败。
- 材料裁决最多 1024 条来源（`MATERIAL_DECISION_MAX_SOURCES`，`GENERATION_MATERIAL_DECISION_INVALID`）：前文 1100 章时开跑即失败。

## 决定

1. **新写入的证明是 v2，只留保存与续跑要读的字段。**
   - 字段：`version: 2`、`operation`、`source`、`sourceHash`、`writingLanguage`、`uiLocale`、`authorInputs`、`frozenGoals`、`preflightFindings`、`wordsPerChapter`、`confirmation?`、`recheck?`、`inputHash`。
   - `inputHash` 是主进程捕获的整份材料（原 v1 去掉 `version` 的全部字段）的 SHA-256。前文原文、配置、蓝图等不再进证明。
   - 体积不随前文章数增长，只随本章正文、确认清单和预检命中条数增长。
2. **材料每次用时都从数据库重新捕获，冻结成 v2 再与证明比对。**
   - 捕获返回 `{ frozen, materials }`。渲染端拼提示词读 `materials`，作者输入里放 `frozen`。
   - 开跑准入、绑定构建（含重开作品后的重建）和续跑都重新捕获，冻结成 v2 后与证明逐字段相等才继续，否则报 `GENERATION_REVIEW_CONTEXT_CHANGED`。`inputHash` 覆盖不在证明里的材料。
   - 续跑时主进程把重新捕获的材料随恢复信息交给渲染端；已保存的运行只打开收据，不给材料。
3. **v1 继续读，不再写（#870 改，2026-12-02）。** `readReviewProof`、M03 证明、主进程 `context()`、导出白名单认 v1 和 v2。导出白名单按版本分表：v1 才有的字段出现在 v2 里同样拒绝。
   - 已保存的 v1 运行照常打开收据。按它确认、修稿、复核都开新运行，写 v2。
   - 升级前开跑、升级时还没保存的 v1 运行，升级后只能复制。重新捕获得到 v2，与 v1 证明不等，恢复信息给 `canResume: false`、来源标为已变化。已生成的文字仍列在运行侧页的可恢复区，可以复制，不能续跑或保存，也不写库。
   - 触发条件是从 1.5.0 或更早直接升上来，且升级时正好有一份开跑了、没保存的审稿或修稿。
4. **库版本升到 12，不改表。** 版本号只为让 11 及更早的书童拒开含 v2 证明的书：旧版只认 v1，会把 v2 循环当作不可证，整本导不出。便携包的 `PORTABLE_SOURCE_SCHEMA_VERSION` 跟着升到 12，读端仍收 7 到 11；存档 `formatVersion` 不变。M11 的校验与 M10 相同（同一结构指纹）。
5. **去掉 1024 条来源上限。** 审修的每条来源都必须对上主进程捕获的唯一身份，条数受前文章数约束。写稿只取最近 12 章定稿、作者选的候选和参考，不会接近 1024；编辑器选区不走材料裁决。去掉后写稿路径也不再有这道硬上限，靠它自己的选材约束。
6. **脚本读证明也走 `readReviewProof`**（`scripts/review-proof-read.mjs`），守卫测试把解构读取也算作直接读。
7. **导出时封存已保存的 v1 证明（#702 PR 3）。** 只改存档里的副本，源库由决定 8 整理。
   - 对象：审修循环下、收据里记了 `reviewRevisionEffect` 的运行，证明是 v1 全文且自洽。没保存的运行、验不过的证明照原样处理。
   - 封存形是 v2 的字段加 `rewrittenFrom: 1`。`inputHash` 取原 v1 上下文的哈希，也就是收据里的 `contextHash`，收据不改写。清单里的 `reviewRevisionContextHash` 和作者输入副本按封存后的 JSON 重写。
   - `readReviewProof` 给它单独一态 `sealed`。M03、导出和主进程读已保存收据都认它：封存形自身的哈希照常重算，原哈希只和收据比。来源稿、确认稿、复核、审稿正文的核对与 v1 相同。
   - 少掉的是「当时审稿看到的前文和设定的逐字副本」，存档里不能再重算老证明的原哈希。恢复后老章节原来的审修循环本就不可重放（ADR-0018 C17），封存没有拿走能做的事。
   - 存档 `formatVersion`、库版本都不变：已发布的读端最高只收库版本 10 的存档，读到 12 就拒绝。
8. **打开作品时就地封存源库里的同一批证明（#702 PR 4）。**
   - 时机：打开作品的 worker 校验完、主进程拿句柄之前。这时没有别人持着这本书，改写和 VACUUM 不和主进程抢锁。导出时主进程持着可写句柄，不在导出里做。不进迁移：迁移失败会挡住打开，整理失败只记一条警告，照常打开。
   - 对象与决定 7 相同，另要求收据里的 `contextHash` 等于证明重算的哈希：源库没有导出前的从严 M03 兜底。64 KB 以下的不动，导出时照样封存。只换清单里的证明三项，模型收据、来源、`$` 记账原样。
   - 封存前后 M03 里随版本不同的那几项核对（`versionedProofFieldsOk`：v1 的配置、设定、前文、蓝图，v2 的每章字数、`inputHash`）都要过；其余字段封存前后要一样，`reviewRevisionContextV2` 会丢掉假值的 `confirmation`、`recheck`，v1 里有这两项而封存后没有的不封。所以整理不改变任何循环验不验得过，导出排除的循环也不变。坏了的 v1 原样留着。
   - 先用只读连接看有没有要封的、空闲页是否过半，都没有就不开可写连接：可写连接关闭时会把上次没正常关留下的 WAL 并回主文件，改掉 worker 已经算好的内容身份。开过可写连接就重算。
   - 按 `run_id` 写回，不按 rowid：rowid 可能超出 JS 的安全整数。
   - 一个事务封存完；空闲页过半才 VACUUM，看的是库的现状，封存提交后、缩文件前被打断，下次打开照样缩。整理改过库就按新字节重算内容身份。
   - 源库里进行到一半的 v1 审修循环在封存的父运行上接着走：续跑读的确认稿、修订稿、收据都还在。

## 后果

- 证明体积（112 章夹具截取前文，待审章 3000 字，无预检命中）：

  | 前文章数 | v1 字节 | v2 字节 |
  |---|---|---|
  | 3 | 42,964 | 9,454 |
  | 48 | 524,543 | 9,457 |
  | 112 | 1,208,331 | 9,460 |

  v2 只随本章正文、确认清单和预检命中条数增长。前文 1100 章短正文、1000 章每章 3000 汉字都能开跑、裁决、保存。
- 改动任一前文定稿、配置或蓝图后续跑，和 v1 一样报 `GENERATION_REVIEW_CONTEXT_CHANGED`。区别是 v1 能从证明里看到当时的全文，v2 只能看到哈希。
- 每次准入、构建和续跑都重新读一遍前文。改造前 v1 也是这样重新捕获后比对，读库次数不变。
- 每位作者升级到这一版后第一次打开大书要付一次升级。1.5.0 的书是库版本 10，走 10→12。112 章夹具的升级耗时见 PR 描述。
- 老书的存档不再带前文副本，存档大小不随章数平方增长。112 章手写夹具的存档库从 145.9 MB 降到 10.8 MB，导出耗时见 #702 PR 3 的描述。
- 打开时整理后，112 章手写夹具（升到 12 后）的源库从 186.3 MB 降到 48.9 MB。第一次打开在 worker 里多花约 1.8 秒，之后每次打开的校验从约 0.9 秒降到约 0.3 秒，导出清洗从约 4.6 秒降到约 1.1 秒。副作用：任何一本书，打开时空闲页过半都会顺带 VACUUM，不只是有旧证明的书。

## 测试口径

`test/helpers/review-cycle-fixture.ts`（注释清理 M30 第 2 个 PR 迁入）：

- `SeedOptions.history`：冻结进 v1 证明的前文，审稿与修稿两条运行都带。
- `attachStatementLedger`：计 prepare 出的语句每次 `run`、`get`、`all`、`iterate`，每次 `exec`（整段算一条），每次 `pragma`。不计 `db.transaction` 自己发的 BEGIN、COMMIT、SAVEPOINT，它们不经过实例方法。只看得到挂上之后 prepare 的语句。「升级后读库次数不变」这类断言就靠它。
- `StatementLedger.counts`：键是 SQL 原文（pragma 记为 `PRAGMA ...`），值是执行次数。
- `breakReviewProof`：造一种仓库入口自己的检查看不到、只有 M03 证明才发现的损坏：审稿尝试回执指向别的审稿内容。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/cloud-backup.ts`

- `omittedReviewCycles`：验不过、没放进这次备份的审修循环所在的章。

### `src/shared/damaged-review-cycle.ts`

- `DamagedReviewCycle`：循环自己的证据指不准章节时 chapterNumber 为 null。

### `src/shared/human-confirmed-review.ts`

- `HUMAN_CONFIRMED_REVIEW_KIND`：经用户确认的不可变审稿快照，持久化在既有 reviews.content，来源 AI 审稿保持独立记录（原文：Immutable, user-confirmed review snapshot persisted in the existing `reviews.content` JSON field. The source AI review remains a separate, unchanged review record; `sourceReviewId` points back to it.）
- `cycleId`：仅 v2 快照出现：其 AI 条目绑定到审修循环的发现（原文：Present only for v2 snapshots whose AI items are bound to review-cycle findings.）
- `sourceReviewId`：不可变的原始 AI 审稿行，从不是确认行本身（原文：The immutable original AI-review row; never the confirmation row itself.）
- `sourceDraft`：AI 审稿生成来源；仅旧确认缺失，缺失者必须 fail-closed（原文：AI review generation source. Missing only on legacy confirmations, which must fail closed.）
- `validateHumanConfirmedReviewSnapshot`：校验内存候选并返回冻结的规范快照，无效或历史值返回 null 不抛（原文：Validates an in-memory candidate and returns a canonical frozen snapshot. Invalid or historical review values return null instead of throwing.）
- `parseHumanConfirmedReviewSnapshot`：原始 AI 报告、畸形 JSON 与不支持的 schema 返回 null（原文：Returns null for raw AI reports, malformed JSON, and unsupported schemas.）
- `confirmationSourceReviewId`：确认后的清单另存为一份审稿，复验周期挂在它指向的原始审稿上；原始 AI 审稿就挂在自己身上。
- `createHumanConfirmedReviewSnapshot`：构造可持久化的规范快照而不改动来源 AI 审稿（原文：Constructs a canonical snapshot that can be persisted without mutating its source AI review.）
- `hasIncludedReviewWork`：作者指导也是明确确认的工作，即使没选任何 AI 条目（原文：Author guidance is also explicit confirmed work, even when no AI item is selected.）
- `renderHumanConfirmedReviewBrief`：传给修稿器的唯一审稿材料：选中条目与作者指导，有意省略忽略项、原始 AI 报告与 AI 概述（原文：The only review material passed to the refiner: selected items and explicit author guidance. It intentionally omits ignored items, the raw AI report, and the AI-produced summary.）

### `src/shared/ipc-channels.ts`

- `omittedReviewCycles`：验不过、没放进存档的审修循环所在的章。

### `src/shared/review-cycle.ts`

- `restoredHistory`：循环是作品从备份恢复前做的，只能看（ADR-0018 C17）。
- `problem`：来自原保存审稿的不可变人类可读问题陈述（原文：Immutable human-readable problem statement from the original saved review.）
- `expected`：合并稿必须真正满足的可选原目标语义（原文：Optional original goal semantics that the merged draft must actually satisfy.）
- `mustShow`：作者应用的显式目标，没有旧稿引文，原行保持未验证（原文：Author-applied explicit goal with no old-draft quote; the original row remains unverified.）
- `version`：v1 在引文锚定后信任模型的肯定语义判断，v2 让它保持待作者核实（原文：v1 trusted a model's positive semantic judgment after quote anchoring; v2 keeps it pending author verification.）。v3 沿用 v2，另允许「本章不要写」（`chN:avoid:M`）判已解决时引文为空：删段后没有可引的新句子，这一条落待作者核实并保留模型理由，同一次复核的其他条目照常判定；v1、v2 仍要求每条都有引文（#1192 第 3 项）。各版规则在 `RECHECK_CONTRACTS` 一张表里。
- `sourceContent`：仅用于未展示的 mustShow 目标，拒绝原稿里已有的证据（原文：Present only for unshown mustShow goals, to reject evidence already in the original draft.）
- `unshownMustShowRecheckFindings`：来自原保存目标与作者确认的窄投影，绝不伪造旧引文（原文：A narrow projection from the original saved goal and author confirmation, never a fabricated old quote.）
- `classifyFindingEvidenceChange`：只做确定性准入：未改动或有歧义的证据绝不花模型请求（原文：Deterministic admission only: unchanged or ambiguous evidence never spends a model request.）
- `recheckCommitPolicy`：新提交的复核一律按最新一版（现为第 3 版）判定，冻结在旧任务里的旧版本也不例外：模型判为已解决的仍待作者核实。M03 只认冻结版本不高于收据版本的配对。计划时冻结的版本决定提示词带不带「本章不要写」例外：升级前冻结为第 2 版的复核续跑时沿用第 2 版和旧提示词，已绑定的提示词哈希不变。 保存路径与恢复卡摘要共用这一口径，摘要才不会比保存结果更乐观。
- `buildReviewCycleRecheckReport`：按 reportVersion 保存解析，context.version 独立决定语义解决（原文：Preserves saved parsing by reportVersion; context.version independently governs semantic resolution.）

### `src/shared/review-generation-report.ts`

- V1 只为对照原始字节证明已保存的报告而保留（原文：V1 is retained only to prove already-saved reports against their original bytes.）
- `parseReviewGenerationResult`：接受一份完整可见报告，可带正文或围栏，保留模型形状门（原文：Accept one complete visible report with optional prose/fences; retain the model shape gate.）
- `buildReviewGenerationReport`：只用调用方的冻结来源与预检证据拼装保存的报告（原文：Assemble the saved report using only the caller's frozen source and preflight evidence.）

### `src/shared/review-proof.ts`

- `SealedReviewRevisionContext`：封存的 v1 证明：只留 v2 字段，inputHash 取原 v1 上下文的哈希，也就是收据里的 contextHash（ADR-0031）。
- `sealReviewContext`：调用方须已验过全文和收据：收据里的原哈希放进 inputHash，前文等材料丢弃。
- `reviewProofFields`：清单里的证明三项：上下文、它的哈希、作者输入里的同一份全文，三者必须一起写。
- `ReviewProofRead`：contextHash 是收据里应记的哈希。sealed 的这个哈希只能和收据比，不能从证明重算。
- `readReviewProof`：只验证明自洽：全文、哈希、作者输入副本互相印证。字段是否齐全、来源是否当前由调用方判。

### `src/shared/review-revision-generation.ts`

- `PrepareReviewRevisionRequest`：断言作者选的版本，正文与所有存储事实由主进程加载（原文：Asserts the author's selected version; prose and all stored facts are loaded by main.）
- `ReviewMaterialIdentity`：一条材料的来源身份：主进程捕获的、S10A 选择契约所需的最小集合。 它是**只增不减**字段。渲染层只能消费主进程给出的身份，绝不自行编造来源； 缺少身份的材料不能进入上下文（必需项缺失时整体显式失败）。 `provenance` 用选择契约的词汇，未知来源不得被洗成 author。 **它必须与会话无关**：这里绝不保存 `epoch`（会话租约）。同一项目重开后租约必然改变， 把租约冻进来源清单会让比较与准入在重开后假失败（见 `generation-source-binding.ts` 跨会话比较时对 `SourceRef.epoch` 的剥离， 两者是同一条规则）。活跃租约由使用方在构造 `SourceRef` 时按当前会话补上。
- `contentHash`：材料来源未经改动的 UTF-8 字节的 SHA-256（原文：SHA-256 of the unmodified UTF-8 bytes of the material source.）
- `projection`：只有当前投影才能提供派生事实，其他行提供原始正文（原文：Only current projections may supply derived facts; other rows supply original prose.）
- `identity`：主进程捕获的来源身份；渲染层据此做准入，不据此编造事实。
- `ReviewRevisionMaterials`：主进程捕获的审修材料：渲染端据此拼提示词，绑定构建与续跑都重新捕获并比对。
- `predecessor`：由源稿绑定的精确已保存前驱，绝非推断的最新版本（原文：Exact saved predecessor bound by the source draft, never an inferred latest version.）
- `ReviewRevisionContextV1`：库版本 12 之前写入的审修证明：整份材料原样冻结。只读不写（决定 3）。
- `ReviewRevisionContextV2`：库版本 12 起写入的审修证明：只留保存与续跑要读的字段，其余材料由 inputHash 证明（ADR-0031）。
- `reviewRevisionContextV2`：v2 只留保存与续跑要读的字段；inputHash 由调用方给出。
- `reviewRevisionAiBrief`：任务批准不会把 AI 提议的替换变成作者事实（原文：Task approval does not turn an AI-proposed replacement into an author fact.）
- `reviewRevisionAuthorMaterial`：渲染层准入与主进程哈希校验共用的一个不可变作者材料块（原文：One immutable author-material block shared by renderer admission and main hash validation.）
- `sources`：保留各来源标签，相同文本或前缀只在最长来源处输出，冻结原件对恢复与来源校验保持不变（原文：Keep each source label, but emit an identical text/prefix only at its longest source. The frozen originals stay intact for recovery and source validation.）
- `parentRootActionId`：由主进程从已保存的原始 AI 审稿派生，绝不由渲染端当作权威提供（原文：Derived by main from the saved original AI review, never supplied as authority by renderer.）
- `materials`：只在可续跑（带 contextId）时给出。
- `canResume`：终态候选没通过确定性保存校验时为 false，只能复制（原文：False when a terminal candidate failed deterministic save validation and is copy-only.）

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/stores/editor-store.ts`

- `reviewId`：原始 AI 审稿报告的数据库标识；人工确认快照与审稿修稿均以此为来源。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/db-controller.ts`

- `reviews`：审稿、批注写入各在一个事务里（review-repository.ts、annotation-commit），失败整次撤回。
- `revisions`：============================================================ 5. revisions — 修稿 ============================================================ 修稿写入各在一个事务里（revision-repository.ts），失败整次撤回，草稿不变。

### `electron/migrations/m03-review-cycle.ts`

- `versionedProofFieldsOk`：证明里随版本不同的那几项。封存只把 v1 的这几项换成 v2 的，其余核对原样； 封存前后这一项都过，循环的结论才不因封存改变（ADR-0031 决定 8）。
- `canonicalM03FindingSetHash`：发现按身份排序后计算哈希，空 span 明确表示锚点未经验证。（原文：Canonical order is finding identity order; a null span is the explicit unverified-anchor marker.）
- `applyM03ReviewCycle`：审修迁移由中央事务推进版本，既有审稿不得推断或回填为循环。（原文：The central runner owns the transaction and user_version. Existing reviews are deliberately not inferred or backfilled.）
- `applyM06ReviewCycleMerge`：Only a still-current, hash-matched v6 merge can supply a historical snapshot. 哈希对不上的合并在 v6 已经验不过，这里不补快照，迁移后照旧验不过；放不放行由通道的校验决定（ADR-0029）。
- `cycleTables`：v7 起必须有合并快照表。
- `cycleId`：TEXT 主键允许 NULL；为 NULL 的循环无法按主键放行，总是算新增失败。
- `structureOk`：为假时 unprovable 为空，整本拒绝。
- `inspectM03ReviewCycles`：全书校验，只在迁移注册表的校验里跑：升级旧作品、verifyProjectSqlite、备份与导出、存档导入。仓库读写用 verifyM03ReviewCycleById。 验不过的循环列成清单，由调用方按通道决定放不放行（ADR-0029）。
- TEXT 主键允许 NULL，外键也不查 NULL：无主快照只有这里能拦下。
- `assertM03ReviewCycle`：结构坏了，或有 `accepted` 之外的循环验不过，就拒绝。`accepted` 不传即从严（导入、恢复）。
- `unprovableReviewCycleIds`：现在验不过的循环主键。没有循环表或结构坏了时为空：那时由 assertM03ReviewCycle 整本拒绝，不存在可放行的循环。
- `priorReviewCycleFailures`：迁移前已经验不过的循环，第一次用到时才扫。原地迁移的库，迁移前的校验通过后调 `freezeIfUnread()`： 那次校验没取它，迁移前就没有坏循环，迁移新弄坏的不能算成已有的。
- `cycleLocation`：这条循环属于哪一章。循环自己的审稿证据要指向这次审稿，冻结的来源（草稿、章号、版本）要与审稿行和草稿行一致， 才报章节；任何一处对不上或读不出，就不报，免得指错章。
- `verifyM03ReviewCycleById`：只校验这一条循环；全库外键和结构检查已在打开作品时做过，见 verifyOpenedSchema。
- 已合并 ⇔ 有合并快照行；孤儿快照由全书校验的 foreign_key_check 挡。
- 证据尝试都在这条根下；封存的根里是占位值，不能当证据。

### `electron/migrations/m11-review-proof-v2.ts`

- `createM11Migration`：不改表。版本号让 11 及更早的书童拒开新版写入的 v2 审修证明（ADR-0031）。

### `electron/migrations/sqlite-schema-adapter.ts`

- 升级前已验不过的审修循环（no-new-failures）；不传即从严。

### `electron/repositories/__tests__/review-cycle-repository.test.ts`

- `statementsPerEntry`：每个仓库入口执行的语句数（只计入口本身，造数不计）。
- 写复核前循环尚无复核，入口检查只核回执字段；复核产物被改只有写后 M03 看得到。

### `electron/repositories/review-cycle-repository.ts`

- `candidates`：缺少引文的历史发现项在 M03 中保留未验证状态。（原文：The old finding has no quote and remains unverified in M03.）

### `electron/repositories/review-repository.ts`

- ReviewRepository — 审稿 (reviews 表 + contents 联动) 审稿是对某版草稿的评审反馈报告。
- `tx`：事务内原子分配 review_index，避免 getNextIndex + create 竞态

### `electron/repositories/revision-repository.ts`

- RevisionRepository — 修稿 (revisions 表 + contents 联动) 修稿是基于某一版草稿的探索分支。 状态流转：pending → merged / discarded
- `recheckOnMerge`：合并后会自动复验：修稿属于审修循环，且循环不是恢复前的（#702）。与 mergedReviewCycle 同一判别；只有待合并列表带它。
- `mergedReviewCycle`：恢复前的循环复验必然失败，所以回执不带它，免得自动发起复验（#702）。
- 原子替换同一草稿的 pending 修稿：新修稿创建失败时，旧 pending 状态与内容池分配会随整个 SQLite 事务一起回滚。
- 将人工确认的合并正文、草稿状态和修订关系作为一个 SQLite 提交写入。 revisionId 同时是天然的幂等身份：已完成的同一合并只返回读回结果， 不会再次覆盖之后产生的正文。

### `electron/services/__tests__/corrupt-review-cycle-export.test.ts`

- `shareRoot`：应用写不出同根多循环（每次首审都建新根），只能用 SQL 把第 2 章并到第 1 章的根下。

### `electron/services/__tests__/generation-source-binding.test.ts`

- 回归（s10b-2）：冻结的审修上下文绝不携带会话租约，否则重开项目（新 epoch）后重建 binding 会以 GENERATION_REVIEW_CONTEXT_CHANGED 假失败，审稿/修稿的续跑随之被破坏。
- `f`：捕获走现代 schema（审修材料来自 contents/drafts/characters 等表），用迁到当前桌面版本的库。
- `resumed`：项目重开：活跃租约改变（会话-2）。重建必须成功，且冻结上下文逐字节不变。
- 旧的第一版已被审过的第二版取代：改它不应让使用第二版的运行判定来源变化。

### `electron/services/__tests__/portable-schema11-restore.test.ts`

- `SCHEMA11_REVIEW_ARCHIVE`：从 26cb66a26（库版本 11）导出的真实便携包，带一条已保存的审稿与修稿循环（v1 证明）。

### `electron/services/__tests__/project-archive-service.test.ts`

- `seedOwnerCycle`：走真实的审修 owner，保证续写分段的落库形态与线上一致。 failedFirst：修稿首个请求失败且没有结束原因，作者重试；返回修稿各段的尝试编号。

### `electron/services/__tests__/restored-review-revision.test.ts`

- `freezeAsV1`：置真时模拟升级前的书童：审修证明一律冻结成库版本 12 之前的 v1 全文。
- `oldBook`：老书的设定写得长：v1 证明连同副本超过整理的 64 KB 预筛。
- `reopen`：关闭后重新打开，校验与整理在 worker 里完成。
- `upgrade`：不经 worker 整理，所以 64 KB 以下的 v1 证明原样留在源库（review-proof-tidy 只封存更大的）。

### `electron/services/__tests__/review-proof-seal-export.test.ts`

- `priorChapters`：升级前的书童把前文全部定稿原文冻结进每条审修证明。
- `tamperedArchive`：解开存档，改存档库里某条运行的绑定或收据，再重签转移凭据、重新打包：否则恢复在 M03 之前就因凭据不符被拒。
- `editReviewProof`：改第 1 章审稿运行的审修证明；write 决定是否把清单里的哈希和作者输入改成与改后上下文自洽。

### `electron/services/__tests__/review-proof-source-tidy.test.ts`

- `priorChapters`：v1 证明：前文全部定稿原文冻结在每条证明里。
- `reopen`：关闭后再打开：校验与整理在 worker 里完成。
- `stillFull`：验收口径：已保存、前文全文还在、超过 64 KB 的行。
- `rewriteProof`：改证明里的上下文，再把清单哈希、作者输入副本和收据哈希一起改到自洽。
- 封存时假值的 confirmation 会被丢掉：显式 null 在 M03 里验不过，丢了就验得过。
- 封存会丢掉 history：整理前这个循环验不过、导出时排除，封了就成了验得过的。

### `electron/services/__tests__/review-proof-tidy.test.ts`

- 同一本老书的两份副本：一份被打断后再打开，一份一次做完。

### `electron/services/__tests__/review-proof-v2.test.ts`

- `deadCharacterContext`：前文每章当前投影里都记着「林岚已经死亡」，待审章蓝图仍让林岚出场：每章命中一条预检。

### `electron/services/__tests__/review-revision-context.test.ts`

- `PROJECT_ID`：捕获身份与会话无关：主进程只交项目 id，会话租约不进入冻结材料（活跃租约在使用点补上）。
- 只增不减：每条材料额外带上选择契约所需的最小身份，旧字段一字不改。

### `electron/services/__tests__/review-revision-generation.test.ts`

- `legacyApp`：置真时模拟升级前的书童：审修证明一律冻结成 v1 全文。
- `legacy`：构造保留的 v1 字节时须独立于新解析器，以检验真实历史输入。（原文：Retained v1 bytes are constructed independently of the new parser.）
- `frozenAdmission`：审修先开运行、后选材：收据绑定前额度来自运行冻结的模型。
- `paragraph`：反例须达长度且不同于原稿，但重复同一长段落以检验组合拒绝。（原文：Long enough and different from the source, but the same long paragraph appears twice.）
- `recovery`：作者重开的是已被第一次执行拒绝的同一组合，不能重新当作可用候选。（原文：The author reopens the run after the first execution rejected this exact composition.）
- 便携导出保留尝试行，但机器用量收据会被投影成 SQL NULL。（原文：Portable export retains the attempt row while projecting its machine usage receipt to SQL NULL.）
- 升级前开跑并保存的复核是整份 v1 证明，复核契约也是 v1。
- `content`：历史严格解析可能保留完整封装产物却保存无效输出报告，回归须覆盖这组状态。（原文：Historical strict parsing kept this complete wrapped artifact but saved an invalid-output report.）
- `frozen`：升级前的版本按第 1 版语义保存：同一份复核输出存成已解决。

### `electron/services/generation-source-binding.ts`

- `reviewRevisionContext`：持久化主进程签发的审修输入，以便恢复时复核原始选择。（原文：Main-issued inputs persisted so recovery can revalidate the original selection.）

### `electron/services/project-archive-service.ts`

- `REVIEW_CONTEXT_V2_FIELDS`：v2 证明不带整份材料，v1 才有的字段出现在 v2 里同样拒绝（ADR-0031）。
- `omittedReviewCycles`：验不过、没放进存档的审修循环所在的章（ADR-0029）。
- 修稿续写时效果收据只落在最后一段，前面各段只有产物身份和结束原因；循环校验会逐段读这两项，所以不能丢。 投影不过的就不带：没被组合用到的尝试本来就不是证据，被用到的会在副本最后的从严校验里被拦下。
- `draftThreadTaskProofs`：未审稿件的审稿目标要读写稿运行冻结的线索任务（见 review-revision-context.ts 的 draftThreadTasks），导出时别把这两处一并清空。
- `omittedRoots`：必须在算 reviewRoots 之前删，删掉后这条根才会按普通根投影。验不过的循环自己的链接不可信，只取它的根。
- `artifactRoots`：对不上根的产物不归章，也不按审稿证据投影。
- `accepted`：校验时才知道有没有验不过的审修循环，有才再扫一遍取清单放行；健康的书只扫一遍。

### `electron/services/project-sqlite-worker.ts`

- 此时主进程还没持有这本书，可以独占改写；改过就重新校验。

### `electron/services/review-proof-tidy.ts`

- `SAVED_REVIEW_RUNS`：已保存的审修运行及收据里的上下文哈希。此时账本还没进门，读不出的收据直接跳过。
- 能封存的行和封存后的绑定，只读。已保存、验过、收据对得上的 v1，封存前后 M03 的版本相关核对都过、其余字段不变： 循环原来验不过的，封了也不能变成验得过。64 KB 以下的不动：留着也是合法的 v1，导出时照样封存。
- 封存丢掉假值的 confirmation、recheck；M03 判显式的假值为坏、缺省为好，丢了会改结论。
- `sealSavedReviewProofs`：就地封存，只换证明三项。按 run_id 写回：rowid 可能超出 JS 的安全整数。单事务提交，中途出错整批不落。
- `tidyReviewProofs`：打开作品时在 worker 里整理源库：封存旧证明，空闲页过半就 VACUUM（只看空闲页，封存后被打断，下次打开照样缩）。 先用只读连接看有没有要做的：可写连接关闭时会把遗留的 WAL 并回主文件，改掉内容身份。 失败只记警告，不挡打开。返回是否开过可写连接，开过则调用方要重算内容身份。

### `electron/services/review-revision-context.ts`

- `draftThreadTasks`：写出这份草稿的写稿运行在开跑时冻结的线索任务。修稿合并与作者改稿都沿用同一个草稿 id， 版本恢复等另起新草稿的路径找不到记录，与旧草稿一样不加线索目标。
- `reviewRevisionRequest`：重建只恢复作者原先的选择，不以新稿或新确认替换。（原文：Reconstruct only the original author selection, never a newer manuscript or confirmation.）
- `captureReviewRevisionContext`：捕获以主进程库和项目号为准，调度、恢复、保存重新读材料，活租约仅在使用点附加。（原文：Captured DB is the authority. The returned material is also re-read on dispatch/resume/save. Only the project id enters the captured identity: the session lease (`epoch`) is deliberately NOT an input, so the result is a pure function of `(db, request)` and therefore identical across a reopen. The live lease is attached to the `SourceRef` at the point of use instead.）
- `materialIdentity`：只增不减：身份走共享选择契约，不改变任何现有消费方读取的字段。 有终稿 outbox 凭据的是已证明的定稿；否则是旧版定稿（legacy），两者都不是 author。 身份**不含会话租约**：租约由使用方按当前会话补上，重开后同一份材料身份逐字段不变。
- `dependencies`：前驱取草稿已经记录的作者选择，不得按时间找一个更新的替代行。（原文：The draft already records the author's selected predecessor. Never substitute a newer row.）

### `electron/services/review-revision-generation.ts`

- `ReviewRevisionGeneration`：准入上下文仅供当次使用，恢复及正式效果的权威事实保存在既有运行账本。（原文：Admission contexts are disposable; recovery and formal-effect truth live in the existing run ledger.）
- contextHash 是收据里应记的哈希：封存的证明取原 v1 哈希，不能重算，只和收据比（ADR-0031 决定 7）。
- 正式效果封存其引用的证明，已存 ACK 的重试只能回读。（原文：Formal effects seal the proof they reference. Retrying their saved ACK remains read-only.）
- 已确认审稿仅证明谱系，不能替新修稿阶段确定模型。（原文：The confirmed review proves lineage, not the model choice of a new revision stage.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/editor/review-checklist.ts`

- `reviewSourceId`：修稿的 reviewSourceId 必须指向刚追加的确认行。（原文：The newly appended confirmation row, which is the revision's reviewSourceId.）
- `reviewId`：原始 AI 审稿报告的数据库 ID；确认快照必须持续指向该记录。
- `reportRead`：读出了审稿结论：结构化报告（哪怕一条意见都没有），或清单里已有条目。散文写的旧报告一条也读不出，不能当作没有要改的。
- `startConfirmedRevision`：按已确认的清单修稿；checklist 不传时取当前已确认且未再编辑的清单。返回错误说明，成功启动时为 null。
- `currentModelId`：每次异步预检后重新核对模型配置，防止已删除或改作他用的配置被固化到修稿流程。（原文：Re-check after every asynchronous preflight: a deleted or repurposed profile must never be frozen into a revision workflow.）

### `src/components/editor/use-draft-actions.ts`

- 待合并的修稿按保存的正文判断能否合并，正文变了就要重读。
- `openPendingRevision`：读出待合并修稿与它的真实冻结源，交给合并视图；正文有未保存修改或读取期间变了就不打开。
- 始终展示修订与其真实冻结源；旧行或 stale 源只读，不用当前正文重基。
- `completeMerge`：合并完成 —— 就地覆写原草稿（不新建版本，仅蓝图写稿时才产生新版本）。返回是否已提交。
- `discardRevisions`：丢弃不能再合并的修稿（生成后正文改过）；修稿记录标为已弃用，复验周期随之对账。

### `src/components/stage/chapter/ChapterActions.tsx`

- `revise`：按勾选的意见修稿：清单改过或还没确认就先确认成新快照，再按它启动修稿；失败原因写在侧页里。 每次等待回来先核对发起时那次打开：换了作品或重新打开后，侧页属于新的那次打开，旧稿的结果不碰它。

### `src/services/workflows/chapter-workflow.ts`

- `confirmedReviewContent`：confirmedReviewContent 取持久化的人工确认行 JSON。（原文：Persisted JSON from the human-confirmation review row.）
- `reviewSourceId`：生成的修订须记录所用确认行的 reviewSourceId。（原文：ID of the confirmation review row, recorded on the resulting revision.）

### `src/services/workflows/commands/__tests__/mutation-failure-boundary.test.ts`

- 草稿提交时使用已冻结的检查清单，迟到的编辑不得替换它。（原文：A late editor change must not replace the checklist sent with this draft.）
- 通用项+目标项，只有最终有效响应被归一化一次。

### `src/services/workflows/commands/__tests__/review-revision-runtime.test.ts`

- 修稿材料以落库的人工确认行为权威来源，不能回指原始 AI 审稿行。（原文：The material authority is the persisted human-confirmation row (10), not its original AI review (9).）

### `src/services/workflows/commands/refine-draft.command.ts`

- 发给模型的章节信息不带作品在本机的路径（#1218）。v1.5.5 及更早版本开跑的修稿，材料裁决里冻结的提示词哈希是带路径算出来的。续跑时先按现在的写法算哈希，和冻结的对不上才用带路径的旧写法重建，再交主进程照原样核对。旧写法也对不上的仍被拒。
- 旧写法只用来核对，不发出去。发出过请求的旧运行，续跑用不带路径的提示词，材料仍是原来选定的那些。
- 绑定了材料、一次请求都没发出过的修稿，续跑时用 `generation:restart` 重开一次并取消原来那次。主进程要求首个请求与冻结的哈希一致，接着跑旧运行就只能发带路径的旧提示词。它还没有生成任何内容，重开不会丢东西。
- 删除条件：不再支持续跑 v1.5.5 及更早版本开跑的修稿时，一并删掉：`render` 和 `compose` 的 `legacyInfo` 参数；`generateAndCommit` 里用旧写法重建的分支；`ReviewRevisionCommand` 里改用 `restartHandle` 的判断；恢复信息里的 `boundPrompt`；`refine-prompt-local-path.test.ts` 里 v1.5.5 的用例。

### `src/services/workflows/commands/refinement-completeness.ts`

- `assertMateriallyCompleteRevision`：渲染命令与主进程恢复提交共用完整性门禁，恢复的 stop 不再走续写循环，仍须机械校验。（原文：The one acceptance gate for a revision candidate, shared by the renderer command and the main-process recovery/commit. A `stop` finish reason does not prove the text is complete, and a recovered `stop` composition never re-enters the bounded-completion loop, so the mechanical integrity check runs here too.）

### `src/services/workflows/commands/review-chapter.command.ts`

- `canCommitRecoveredReview`：恢复界面与无需再发请求的保存路径必须共用审稿可提交判定。（原文：Uses the same contract for recovery UI and the zero-request save path.）

### `src/services/workflows/commands/review-revision-command.ts`

- `ReviewRevisionCommand`：审稿和修稿命令共享消费流程，来源权威与正式提交仍由主进程负责。（原文：Shared consumer lifecycle; source authority and formal effects remain in main.）
- 已正常停止的修稿组合恢复后跳过续写，因此也要经过统一完整性检查。（原文：A recovered `stop` composition skips the bounded-completion loop, so this shared gate is its integrity check too.）

### `src/services/workflows/review-revision-recovery-workflow.ts`

- `createReviewRevisionRecoveryWorkflow`：恢复使用选中的持久审修动作，已有保存效果时直接打开，不再请求模型。（原文：Recover the selected durable action; a saved effect is opened without requesting another model result.）
- `blueprint`：已保存的只打开收据，用不到蓝图；续跑时主进程一定给出材料。

### `src/services/workflows/workflow-main-generation.ts`

- `parentRootActionId`：父根动作标识由主进程为原审稿签发，准入时还要核验其持久效果。（原文：Main-issued lineage of the original review; admission verifies its durable effect.）
