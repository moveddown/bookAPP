# 定稿章节删除采用事实提交与可恢复投影清理

SQLite 中的已定稿章节、不可变正文和定稿收据是事实源；删除命令必须绑定当前项目会话，在同一事务中先冻结草稿 ID、章节号、定稿 ID、实体稿目标、知识文档 ID 与后处理记录 ID 并登记删除操作，再删除章节事实和后处理记录。实体稿文件和知识库文档及切片是事务外的可恢复投影，每项清理都持久化完成或失败状态与准确原因，重复请求必须匹配完整冻结身份，应用重启后继续重试同一操作。旧定稿若没有可靠的知识文档来源身份，也没有明确的“不需要知识投影”后处理证据，系统先登记 `authorization_required` 收据并保留全部事实与投影；只有用户在双语危险确认中声明已人工核对或清理、且没有需要应用自动删除的知识投影，才能在同一事务中记录一次性授权时间并继续事实删除，应用仍不猜测或删除任何来源不明的 reference 文档，普通知识库清理失败也不能使用此授权绕过。

## 补注：被替换的定稿与重开稿（2026-11-03，[ADR-0024](0024-replace-finalized-chapter-via-reopened-draft.md)）

删除一章时，被重开稿替换下来的 `superseded` 定稿和当前定稿一起删除。每份被替换的定稿各登记一份附属删除操作，分别清理自己的实体稿和知识库文档，失败同样可以重试。还没定稿的稿（包括打开着的重开稿）不删；重开稿指向的定稿没了，重开关系随之过期，它退回普通草稿。

## 修订：删除进回收站（2026-11-05，[ADR-0025](0025-chapter-trash-soft-delete-and-restore.md)）

删除不再物理删除章节事实：本章定稿与被替换的旧定稿在同一事务里标为 `deleted`，按章号登记的后处理改记到 `finalization:<id>`，都留到彻底删除。冻结身份、收据、投影清理与重试照旧。

收据的幂等形态随之变化：
- 放回原位或作为旧版本放回时，主收据与附属收据一起删掉，同一章以后才能再删。
- 收据还在、清理没完成时拒绝恢复。恢复会先续跑一次清理。
- 彻底删除保留收据，作为转移历史的删除证明。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/chapter-deletion.ts`

- `CHAPTER_RESTORE_MODES`：回收站里的一项怎样恢复，由恢复那一刻的状态现算（ADR-0025）： - into-gap：本章没有定稿，被删定稿原样回到原位； - as-history：本章已重写出新定稿，被删的各版本作为被替换的旧定稿放回版本列表； - reopen-as-draft：本章没有定稿，但被删定稿的收据随作品转移而冻结，只能以它的正文开一份新草稿。

### `src/shared/chapter-sequence.ts`

- 定稿序列：哪些章已定稿、中间缺了哪些、下一章是几、现在能写哪几章。 主进程按定稿行算序列，渲染端按序列算可写章号，都用这里的纯函数。
- `ChapterGapCause`：缺口的来历。deleted：段内有章留着删除收据，是作者删掉的；unexplained：没有删除记录，多半是旧版误导入。
- `ChapterSequence`：缺口是合法状态：作者删掉中间一章后，原位置可以重写，后面照常可写。 只有同一章有多行定稿才是 invalid，这时不给下一章。
- `AuthoritativeChapterSequence`：主进程经 IPC 交给渲染端的序列，带上定稿事实的指纹，导入提交时用它判断预览是否过期。
- `chapterSequenceFrom`：finalizedChapterNumbers 是每一行定稿的章号（同一章多行就出现多次）； deletedChapterNumbers 是留有删除收据的章号。
- `writableChapterNumbers`：现在能开写的章号，从小到大：每段缺口的第一章，加上下一章。 段内其余章写不了：写作前置检查要求前一章已定稿（workflow-guards 的 guardChapterWriting）。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/repositories/__tests__/chapter-deletion-repository.test.ts`

- 角色派生字段的改记把「删章记录已离开 authorization_required」当作「这次定稿的事实已经不在」的证明。

### `electron/repositories/chapter-deletion-repository.ts`

- 实体稿还没清理完的删除收据（含旧版本收据）占着的文件名，小写。

### `electron/services/__tests__/chapter-trash.test.ts`

- `fileCleaner`：实体稿用默认清理器的删法；知识库清理不涉及。

### `electron/services/__tests__/project-restore-service.test.ts`

- 夹具里这份定稿没有后处理记录，先走旧定稿的人工核对再删。

### `electron/services/chapter-deletion-service.ts`

- published 是这次定稿发布出的实体稿内容；文件内容不在其中就不是这份定稿的，保留不删。
- `removeDeletedManuscript`：删除清理删实体稿：只删内容仍是这份定稿发布出的那份，其余（作者的文件、改过的、别的定稿）原样保留。
- `publishedManuscripts`：这次删除要清理的实体稿当初发布出的内容。同名文件可能已经不是它：作者删后放了别的文件， 或作为旧版本放回的行还记着旧文件名。只删内容一致的；行已彻底删除、读不到快照时一律保留。
- `operationFailure`：每项投影各自的失败原因留在 operation 的 manuscriptError、knowledgeError 上，由删除清理提示逐项显示。

### `electron/services/finalization-service.ts`

- `reserved`：删除清理还没记完的文件名不能用：续跑那次清理会把新发布的这份删掉。

### `electron/services/manuscript-publisher.ts`

- `reserved`：还没清理完的删除收据占着的文件名（小写）。文件可能还在也可能不在，都不能拿来发布，否则续跑清理会删掉它。
- `removePublishedManuscript`：删除 outbox 中已冻结的实体稿目标。缺失文件表示投影已经清理，按幂等成功处理。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/panels/sidebar/finalized-chapter-deletion.ts`

- `retryWhere`：清理没做完时，在这一章的单章视图里提示重试。
- `deleteFinalizedChapter`：删除已定稿的这一章：单章视图的章节操作直接调用，删除这一稿（draft-deletion）删到定稿时也走这里。

### `src/components/panels/sidebar/use-incomplete-deletions.ts`

- `useIncompleteDeletions`：没做完的正文删除（F-070）：正文文件或知识库清理失败、或待人工核对的操作，可以重试清理或确认人工核对后继续。 删除清理提示（DeletionCleanupNotices）用它，待写视图与这一章其余未定稿的稿都挂着那块提示。

### `src/components/stage/chapter/DeletionCleanupNotices.tsx`

- `DeletionCleanupNotices`：删除这一章的正文后没做完的清理：可以重试，旧定稿要先人工核对知识库。 待写视图与这一章其余未定稿的稿都挂着它，删除提示说的「这一章的页面」无论落在哪一种上都有入口。

### `src/components/stage/trash/trash-actions.ts`

- `retryTrashCleanup`：续跑这次删除没做完的实体稿与知识库清理。等待核对旧定稿知识库的删除还没进回收站 （chapter-deletion-repository 的 begin 与 confirmLegacyKnowledgeAbsent），这里不会遇到。
