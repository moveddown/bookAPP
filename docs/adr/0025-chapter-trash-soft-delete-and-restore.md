# 删除的章节进回收站，可以恢复，也可以彻底删除

2026-11-05，#564 PR3。设计见三份候选与综合（`design-recycle/synthesis.md`），维护者 2026-11-04 裁定。本 ADR 修订 ADR-0003、ADR-0011、ADR-0017 的相关条款。迁移 M07（回收站三列、`*_all` 改名与 live 视图）在 PR3a 已落地，本 PR 不改 schema。

## 背景

ADR-0011 的删除在一个事务里登记收据，再物理删掉本章定稿、被替换的旧定稿和按章号登记的后处理记录，并从本章起推连续性水位。删错了没有回头路：正文只剩实体稿文件，而它在清理里也被删了。

## 决定

1. **删除把本章行原地标为 `deleted`，不再物理删除。**
   - 本章的 `finalized` 与全部 `superseded` 在一条 UPDATE 里标为 `deleted`，`deletion_id` 记这次删除的主收据，`deleted_from_status` 记删前状态。正文、outbox、要点、线索确认都原样留下。
   - 读取一律走 live 视图，看不见被删行；被删章的正文、要点和派生物都不进写作提示。
   - 审稿、修稿不改视图，逐个入口按父稿是否在 `drafts` 视图里过滤（`LIVE_PARENT`）。改成视图会和 M03 校验的 `REFERENCES reviews(id)` 冲突。
   - 实体稿与知识库文档照旧在删除后立即清理，收据与重试不变（ADR-0011）。
   - 按章号登记的后处理改记到 `finalization:<id>`，留到彻底删除。缺口期间按章号找「最新后处理」不会找到被删的那份。
2. **删除不推连续性水位**（维护者裁定，修订 ADR-0017）。
   - 被删章自己的投影经视图排除。后面各章的要点与派生角色状态绑定的是它们自己的正文，删除不让它们变假，照常可信。
   - 后面章节可能依赖被删章的情节，这个代价写在删除确认里（PR4），由作者判断要不要改写。
   - 补写缺口章、恢复都不推水位。设计里「恢复时有条件撤回水位」（G1）随之作废。
3. **恢复有三种方式，由当前状态现算，事务内复核。**
   - 放回原位（`into-gap`）：本章此刻没有定稿。行翻回删前状态，主定稿的实体稿置为待发布，知识文档 ID 置空，最新后处理的 `kb_import` 记为 `CHAPTER_RESTORED_REPROJECTION_PENDING`，作者点「重试」重导知识库。删除时本来就没有知识库文档的（旧版章节确认过不在库里），导入步骤原样不动。要点与角色状态绑定的收据没变，水位也没动，不用重跑。
   - 作为旧版本放回（`as-history`）：本章已经重新定稿。被删的各行一律降为 `superseded`，当前定稿不动。
   - 以被删稿开新稿（`reopen-as-draft`）：被删定稿的 outbox 是便携导入冻结的，不能重发实体稿，也不能回链知识库。以它的正文开一份工作稿，回收站这一项保留。
   - 恢复请求带作者确认时看到的方式（`expectedMode`），事务里重算不一致就拒绝（`CHAPTER_RESTORE_MODE_CHANGED`）。
   - 这次删除的清理没完成时，先续跑一次清理，仍没完成就拒绝恢复（`CHAPTER_RESTORE_CLEANUP_INCOMPLETE`，带回收据）。否则留在知识库的旧文档从此没人清，还会被当成作者资料检索出来。
   - 放回原位时，实体稿原目标若已被别的文件或文件夹占用、读不了、还被另一次没清理完的删除收据占着，或收据里的目标名不合法，就换一个不撞名的目标。被收据占着的文件名即使内容相同也不复用，否则续跑那次清理会删掉放回的这份。
   - 本章属于还没写完的批量写作时拒绝放回。
   - 前两种方式删掉这次删除的收据，同一章以后才能再删（收据按 `draft_id` 唯一）。重复请求返回 `already-restored`。
4. **彻底删除物理删掉这一项的全部行、正文和后处理，收据保留。** 收据是转移历史的删除证明（见第 6 条）。单项与清空都在一个事务里；已不在回收站的列为 `alreadyGone`。
5. **`finalized` 与 `superseded` 只由 `FinalizationRepository` 写**（修订 ADR-0003）。
   - commit 替换、遗留重复定稿修复、恢复为旧版本，都调 `demoteToSuperseded`。
   - 放回原位调 `reinstateDeleted`。它在事务里检查本章前后各至多一行 `finalized`。
   - `deleted` 只由 `ChapterDeletionRepository` 写。
6. **转移历史校验认回收站行，但同样要删除凭据。**
   - 导出后才进回收站的行，正文与 outbox 还在，照常做内容校验。
   - 和彻底删除后行不在时一样，它还要有一张有效、未冻结的删除收据。
7. **删除、恢复、彻底删除在服务层串行。** 恢复后重发实体稿期间又删这一章时，删除清理排在重发之后，不会留下一个属于已删章的实体稿文件。排队的操作轮到时先核对打开的还是发起它的那部作品，换了作品就以 `PROJECT_CONTEXT_CHANGED` 拒绝，不碰另一部作品的回收站。跨过 await 之后的每次写入（清理结果、清理收尾、恢复事务、恢复后重发实体稿的发布记录）前也再核对一次；中途被拒的清理在原作品留作待续跑，重发停在待发布。
8. **删除清理只删属于这份定稿的实体稿，选新目标避开没清理完的收据。**
   - 清理按收据记的文件名删实体稿前，先比对内容是否仍是这份定稿发布出的那份（与 ADR-0024 删旧实体稿同一规则）。作者在那里放的别的文件、手改过的文件、作为旧版本放回后又被别人占用的旧文件名，一律保留；行已彻底删除、读不到快照时也保留。这是对 ADR-0024 删除路径的收紧：本章正在用的实体稿被作者在应用外改过时，删除也不再删它。本 PR 不改界面，「保留了哪些文件」的提示由 PR4 的回收站界面补上。
   - 正常定稿、导入已定稿章节、放回原位选实体稿目标时，都避开实体稿还没清理完的删除收据占着的文件名（`ChapterDeletionRepository.reservedManuscriptTargets`），文件在不在都算占用。
9. **回收站列表逐项容错。** 一项的行或收据残缺，只把这一项列进 `damaged`，其余照常列出。

## 不做

- 恢复时回退 generation 计数器或撤回水位（G1 作废）。
- 回收站过期自动清空。彻底删除只由作者发起。

## 后果

- 回收站随作品导出与云备份一起带走（维护者默认执行）。导入后回收站各项只能以被删稿开新稿。
- 删除不再推水位，所以删除前后、恢复前后，后面各章都不必「修复后处理」。
- 新的错误码的作者文案随回收站界面（PR4）一起登记；本 PR 只登记已有界面可能显示的 `GENERATION_REVIEW_SOURCE_DELETED`。

## 测试口径

`test/helpers/live-row-views.ts`（注释清理 M30 第 2 个 PR 迁入）：

- `createLiveRowViews`：给不走迁移、手写表结构的夹具补上 M07 的回收站三列（连同删除形状触发器）、改名与 live 视图；只处理还是原表的，处理过的跳过。
- 三列处理：三列全无，就照迁移补上（连同触发器）；三列全有，说明已迁移过（如 `dropLiveRowViews` 之后），触发器随表保留；只有一部分，是夹具写错了，抛 `LIVE_ROW_VIEWS_PARTIAL_DELETION_COLUMNS`。
- `dropLiveRowViews`：把迁到 schema 8 的库退回 M07 之前的表名，给「把当前库改成旧库再跑基线规范化」的夹具用。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/chapter-deletion.ts`

- `TrashedChapter`：回收站里的一项，即一次删除带走的全部行。deletionId 等于这次删除的主收据 operationId。
- `draftId`：删除时这一章的定稿；恢复请求用它识别「已恢复」。
- `versionCount`：1 份删除时的定稿加若干份被替换的旧定稿。
- `cleanup`：删除时实体稿与知识库的清理进度（ADR-0011 收据）。
- `DamagedTrashEntry`：读不全的一项单独列出，不挡其余各项。
- `expectedMode`：作者确认时看到的恢复方式；事务里重算的结果不同就拒绝（CHAPTER_RESTORE_MODE_CHANGED）。

### `src/shared/ipc-channels.ts`

- `chapter:trash-list`：回收站：每次删除一项；拼不成一项的残缺数据列进 damaged，不让整个列表失败。
- `chapter:trash-restore`：expectedMode 是列表给出的恢复方式；事务内复核，变了就返回 CHAPTER_RESTORE_MODE_CHANGED。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/project-clear-service.ts`

- 清除正文连回收站里的章节一起清掉，回收站与删除清理提示要重读。

### `src/stores/restored-publication-store.ts`

- `useRestoredPublicationStore`：从回收站恢复、实体稿没写出的定稿，按会话租约与稿号记。 单章视图渲染时按自己的稿号来读，不交给标签：这一章的标签怎么打开、开了几次都看得到「重新写入正文」。 重写成功后标成 published，直到换作品或重开。
- `recordRestoredPublication`：每次放回原位都按这次的结果覆盖：同一稿删了又恢复、这次写出来了，上一次的待写记录不能留着。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/stage/StageShell.tsx`

- `work`：清除生成内容与回收站只对打开它们时的那次作品生效：换了作品就关掉，回收站里的确认框随之作废。
- 去了书房就算关掉回收站，回来不再自己弹出。

### `src/components/stage/StageSpine.tsx`

- `trashCount`：回收站里的项数；大于 0 时出现入口，不论在哪个阶段：正文阶段打不开时它是找回章节的唯一入口。

### `src/components/stage/blueprint/GapNotice.tsx`

- `trashed`：有回收站项时提示可以恢复；它就是段首那章时，写作按钮叫「重写」。

### `src/components/stage/blueprint/StageBlueprint.tsx`

- `trashedInGap`：缺口段里章号最小的那一项回收站记录；段里任何一章都可能是被删进回收站的那章。

### `src/components/stage/trash/use-chapter-trash.ts`

- `entries`：新删的在前。
- `byChapter`：每章最近一次删除的那一项：蓝图页缺口卡只认它。
- `stale`：最近一次重读失败，列表是之前读到的：之后删的章可能不在里面，列表里没有不能当作不在回收站。
- `announceTrashChanged`：通知回收站各处重读：删除、恢复、彻底删除、重试清理之后都发这一条。
- `useChapterTrash`：当前作品的回收站。还没读到时是 null：不知道里面有什么，不能当作空。
- 读失败时保留这个作品上一次读到的列表，记为过期。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/chapter-lifecycle-deletion.test.ts`

- 进回收站：按章号登记的后处理改记到这份定稿名下，留到彻底删除，恢复时摘要、角色状态不必重算。

### `electron/migrations/__tests__/m03-review-cycle.test.ts`

- `trash`：回收站（#564）：这一章进回收站后，校验仍要看见全部行；审修循环与审稿按父稿存活过滤，放回后照常读出。

### `electron/migrations/__tests__/m07-installed-lane.test.ts`

- `v7WithHardDeletedMiddleChapter`：v7 作品：第 1、3 章已定稿，第 2 章已被旧版硬删（只剩删除收据）。
- `LIVE_VIEW_EXEMPT_TABLES`：G6：经外键挂在草稿上的表，要么本身改名为 _all 并在原名上有 live 视图，要么写明为什么暂不需要。
- `uncoveredDraftDependents`：从 drafts_all 与 contents 沿外键反向闭包出的表里，既没有 live 视图也没有豁免理由的。

### `electron/migrations/m03-review-cycle.ts`

- `draftRows`：drafts 自 M07 起不含回收站，直接读会让删过章的作品校验失败。
- `trashTitle`：审稿可能指向被替换的旧定稿；章名取同一删除组里唯一的当前定稿，取不到才用这一稿自己的。
- `chapterTitle`：回收站里那一项按它自己定稿时的章名；同章号可能已重写，蓝图标题是新章的。

### `electron/migrations/m07-chapter-recycle.ts`

- `M07_DRAFT_COLUMNS`：回收站的存储形态（#564）。被删章的行原地留在原表，drafts.status 置为 'deleted'。 四张受管原表改名为 <原名>_all，原名留给只含未删行的视图：读取写原名就看不见被删行， 写入与少数必须看见被删行的读取写 _all（视图不可写，写错会被 SQLite 拒绝）。 本迁移只改结构，不产生任何 deleted 行。
- `logicalTableName`：按表名登记的东西（便携字段策略、行数证据、历史投影）沿用改名前的名字，schema 7 与 8 之间保持一致。
- `deletionShape`：删除三列与 status='deleted' 同进退：被删行三列都有值，其余行三列都为空。
- `M07_DRAFT_SHAPE_SQL`：改名之前的部分：三列、索引与删除形状触发器。手写表结构的测试夹具也用它。

### `electron/repositories/__tests__/chapter-deletion-superseded.test.ts`

- `runs`：两份被删定稿的后处理留在回收站里（改记到各自定稿名下），彻底删除时一起删。

### `electron/repositories/chapter-deletion-repository.ts`

- `moveChapterToTrash`：删除把本章的定稿和全部被替换的旧定稿原地置为 deleted，进回收站（ADR-0025）。不推连续性水位： 后面各章的要点照常可信，被删章自己的要点与派生物经视图排除。按章号登记的旧后处理记录改记到这份定稿下， 否则缺口期间按章号找「最新后处理」会找到被删的那一份。
- `trashEntryOf`：一次删除带走的行收成回收站的一项；行不成形时抛错，由调用方决定是单列这一项还是拒绝。
- 回收站里一项的主定稿收据，恢复前用来选实体稿目标、判定批量。不在回收站时为 null。
- 回收站全部各项，新删的在前。一项读不全只单列这一项，不挡其余各项。
- 把回收站里的一项放回去，一个事务，全有或全无。恢复方式在事务里重算，与作者确认时看到的不同就拒绝； 这次删除的清理没完成也拒绝（被冻结的收据除外，它的清理不在本机）。放回原位与作为旧版本放回都删掉 这次删除的收据，同一章以后才能再删；以被删稿开新稿不动回收站。
- `run`：本章要点与角色派生字段绑定的收据没变，水位也没动，仍然可信；只有知识库文档在删除时清掉了，要重导。 删除时本来就没有知识库文档（旧版章节确认过不在库里），就没有要重导的，导入步骤原样不动。
- 彻底删除回收站里的项，一个事务。已经不在回收站的原样列为 alreadyGone。收据保留，作删除证明。

### `electron/repositories/draft-source-guard.ts`

- `LIVE_PARENT`：审稿、修稿的父稿还活着（drafts 视图不含回收站）。章节进回收站后，它的审稿和修稿既不读出，也不能再改状态。

### `electron/repositories/draft-version.ts`

- `nextDraftVersion`：本章下一版本号。回收站里的行仍占着版本号（idx_drafts_chapter_version 唯一），所以这里读原表。

### `electron/repositories/finalization-repository.ts`

- finalized 与 superseded 只由本模块写（ADR-0003、ADR-0025）。定稿或回收站里的行降为只读的被替换定稿； 回收站里的行同时清掉删除三列（M07 触发器要求它们与状态同进退）。
- 回收站里一次删除的各行回到 live，调用方持有事务。into-gap 按删前状态翻回，主定稿的实体稿置为待发布 （删除时已移除，可换不撞名的目标）；as-history 一律降为被替换的旧定稿。知识文档在删除时已清掉， 未冻结的收据把知识文档 ID 置空，等 kb_import 回链。

### `electron/services/__tests__/chapter-trash.test.ts`

- `projectRoot`：回收站（#564 PR3）：删除进回收站、恢复（三种方式）、彻底删除，在仓库层与服务层的行为。
- `finalize`：定稿并登记带知识库导入步骤的后处理；按章号登记模拟旧定稿，按定稿登记模拟新定稿。
- 状态与收据都改完、删收据时才失败：前面的写入都必须一起撤销。
- 进程停在重发里再也没回来；重启后是一个新的服务实例。
- 再删一次清理本章两份定稿（当前定稿与旧定稿）的实体稿，都在重发之后。

### `electron/services/__tests__/character-continuity-roundtrip.test.ts`

- `deleteFinalizedChapter`：走界面删除定稿章节的同一服务；正文文件与知识库投影换成空操作。

### `electron/services/__tests__/live-row-sentinel.test.ts`

- `SENTINEL`：回收站（#564）G7：被删行原地留在原表，任何读取路径都不能看见它。 走真实的删除路径造出被删行；正文、要点、线索证据、审稿与修稿都带哨兵串。

### `electron/services/__tests__/portable-schema7-restore.test.ts`

- `SCHEMA7_ARCHIVE`：v1.4.0 的 master 代码导出的真实便携包：第 1、3 章已定稿，第 2 章已被硬删，只剩删章收据。

### `electron/services/chapter-deletion-service.ts`

- 删除、恢复、彻底删除串行：恢复后重发实体稿期间又删这一章，删除清理要排在重发之后，否则重发的文件留在已删章外面。
- 从回收站恢复后、知识库重导前，kb_import 记着恢复码：确知没有知识投影，不该再要旧定稿知识授权。
- 恢复回收站里的一项。这次删除的清理没完成时先续跑一次（G2），仍没完成就拒绝；放回原位时实体稿撞名就换目标（G9）， 事务提交后重发实体稿。重发失败只让实体稿停在待发布，章节页已有「重试发布」。
- `settled`：放回会把发布与后处理重置为待处理；被删章删除前已确认完，才按确认完算批次进度。
- 恢复已经提交，重发失败或抛错都只让实体稿停在待发布，不能把这次恢复报成没成功。

### `electron/services/generation-draft-effects.ts`

- settledChapter 这一章按已确认完（已发布、后处理关键步骤都完成）算进度，用于放回删除前已确认完的章：放回会把它重置为待发布、待重导。
- 这份定稿已发布、后处理关键步骤都完成。读 _all 表，回收站里的定稿也能查：删除不动 outbox 与后处理，它们仍是删除前的状态。

### `electron/services/manuscript-publisher.ts`

- `republishTarget`：重新发布一份已冻结目标的定稿（从回收站恢复）。目标空着或已是同一内容就沿用；作者在删除后放了同名的 其他东西（文件、文件夹、读不了的文件），原目标还被没清理完的删除收据占着，或旧收据的目标名不合法时，换一个不撞名的目标， 否则发布永远失败，这一章也就放不回去。

### `electron/services/portable-transfer-authority.ts`

- `deletionProven`：本地删除的凭据：一张有效、未被冻结的删除收据。彻底删除后行没了要它，进回收站的行也要它。
- `stillReceipted`：回收站里的行原样保留正文与 outbox，下面的内容校验照做。

### `electron/services/review-revision-generation.ts`

- `ReviewSourceDeletedError`：审稿或修稿的来源稿已进回收站。恢复列表跳过它，不算读取失败。
- 源稿进了回收站或被彻底删除（删除收据保留）：它的审稿、修稿不再读出，恢复稿里的原文也不再显示或续写； 放回原位后照常可读。没有删除收据就消失的是被删的工作稿，照旧按来源冲突恢复。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/panels/sidebar/draft-deletion.ts`

- `deleteDraftVersion`：删除未定稿的一稿（连同它的审稿、修稿产物）。调用方先请作者确认，删除成功后自己处理打开的标签。 这一稿其实已定稿时转交定稿删除流程（它有自己的确认与投影清理），此时返回 false。 单章视图的章节操作用它。

### `src/components/panels/sidebar/finalized-chapter-deletion.ts`

- `consequence`：删除进回收站（ADR-0025）：不推连续性水位，所以不说要点会待更新，只说后面的章节可能依赖这一章的情节。

### `src/components/stage/trash/TrashDialog.tsx`

- `PurgeAsk`：确认框描述的是弹出那一刻的作品和回收站，确认时只对这些生效。
- `TrashDialog`：回收站：每次删除一项，可恢复、重试清理、彻底删除；读不全的项单独列出，不挡其余各项。

### `src/components/stage/trash/trash-actions.ts`

- `restoredMessage`：恢复成功后的说明。放回原位时，删除那会儿作者在软件外改过的 txt 是留着的（ADR-0025 第 8 条）， 重发的实体稿换了文件名；主进程不告诉界面这次有没有发生，所以按条件说。
- `purgeTrash`：彻底删除指定的项，或清空回收站。确认由调用方先做；session 与 emptying 都取自弹出确认框那一刻： 之后换了作品就不删，之后才进回收站的项也不删。
- `emptiedMessage`：只删了确认时的那几项，确认之后又进来的还在，所以重读一次，真空了才说已清空。
