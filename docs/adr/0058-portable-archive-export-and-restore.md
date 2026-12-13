# 便携存档的快照、发布与恢复

2026-12-04，注释清理（#852）第 6 个 PR（electron）。

## 背景

services/portable-export-*、portable-project-*、project-archive-service.ts、project-restore-service.ts 以及知识库快照代码实现便携存档。共享转移契约已在 ADR-0018（Program v3 共享契约），此处记录运行时怎样冻结文件和数据库、协调 worker、判定发布及续办恢复。

## 决定

主进程持有导出登记与知识库门闩，在同一快照边界取得数据库及资料，核对源文件身份与摘要。worker 与停止操作争用同一发布标志，实际退出后才能释放闸门和清理临时目录。资料变更可丢弃本轮暂存并重试，发布时不覆盖已有目标。恢复先按存档版本核验，再升级隔离副本，按实际安装字节认领结果并清理残留日志。知识库只恢复规范文本，向量加速由目标项目重建。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/services/__tests__/portable-export-host.test.ts`

- 拿到闸门后卡在同步子进程里：terminate 打断不了，worker 要等子进程写完标记才真正退出。路径经参数传，不拼进源码。
- `old`：目录里建了又删的条目不会留在列表里，但会改动所在目录的修改时间，所以快照连修改时间一起比。 先把 inside 拨回旧时间：时间精度粗的文件系统上，刚建好就变动也看得出来。
- `watch`：导出在打包后失败时存档永远不会出现：落定后就不再轮询，免得测试结束后还在调度。

### `electron/services/__tests__/portable-export-work.test.ts`

- 同一计数器看得见内容哈希：备份通道要读全书内容。

### `electron/services/__tests__/project-archive-service.test.ts`

- 依据维护者 2026-11-19 原话：「目标是生成的内容可以被正确导出就可以了」。
- `rewriteArchiveDatabase`：改了包里的库就要重签转移凭据，否则导入在 M03 之前就因凭据不符被拒。

### `electron/services/__tests__/project-restore-service.test.ts`

- `withReFsHardLinkNames`：ReFS（部分 Windows CI runner 的 D: 盘、开发驱动器）上，多链接文件的 realpath 可能报另一条链接的路径（#1005，CI 实测）。

### `electron/services/portable-export-host.ts`

- `exportPortableProjectInWorker`：导出在 worker 线程里跑，主进程只应答 worker 的提问并转发进度。 主进程在 attemptParentPath 下建一个 .pe- 目录交给 worker。结束后不论成败（含取消、worker 崩溃）， 都等 worker 真正退出才放开闸门、删目录、注销在途登记：退出应用和关库靠在途登记判断还要不要等。
- `stopPortableExports`：终止在途导出（不给作品路径就是全部），等 worker 退出、临时目录删完。 主线程实现在作品关闭后的下一次会话核对报 PORTABLE_CONTEXT_INVALID，这里报同一个码。
- `entries`：等待期间可能又起了新的导出，停到这本书一个不剩为止。

### `electron/services/portable-export-job.ts`

- `PortableExportJob`：交给 worker 的导出任务：只有可结构化克隆的数据，函数留在主进程。
- `now`：ISO 时间；不给时用导出当时的时间。
- `electronExports`：主进程里 electron 模块的导出名，worker 照着造一个空模块。
- `claimPublish`：发布存档是提交点。worker 发布前、主进程从外部停止前都抢这一个标志，先到的说了算： worker 抢到就一定把结果交回来，主进程不再报失败；主进程抢到，worker 就不发布。消息在路上时也不会两边各判一次。
- `SerializedExportError`：跨线程会丢掉错误的类和 code，按两个控制器认的几种错误逐一带过去。

### `electron/services/portable-export-worker.ts`

- 先装好 electron 桩再动态 import：静态 import 会先于 stubElectron 执行。

### `electron/services/portable-project-archive.ts`

- `stagingParentPath`：解包暂存父目录须已存在、归应用私有且不对外共享写入。（原文：Existing app-owned private directory. It must not be a user-writable shared directory.）
- `root`：随机命名仅隔离既有内容，暂存安全依赖应用私有父目录，不能承诺防御同权限进程。（原文：Security depends on this parent being application-owned and private. Random naming prevents pre-existing user content from ever becoming this attempt; it is not a defence from a same-privilege hostile process.）
- `temporary`：存档先在受控父目录的私有随机名下构建，再以不覆盖的硬链接发布。（原文：The archive is built under an unpredictable private name and only published by a no-overwrite hard link. This assumes the target parent is application-controlled; it does not claim resistance to a hostile peer process.）
- 存档在进来前已打开，读它不会报这几种；它们来自往所选文件夹里写解包暂存。

### `electron/services/portable-project-assets.ts`

- `fileNameKey`：Windows 和 macOS 默认卷不区分大小写，同一个文件可能被写成 Desktop.ini。

### `electron/services/portable-project-format.ts`

- `PORTABLE_READABLE_SOURCE_SCHEMA_VERSIONS`：可恢复的旧包版本：v1.2.0-Preview 到 v1.4.0 导出的是 7，之后到 M08 之前是 8。
- `assertPortableSourceSchema`：Read-only bidirectional schema gate. sqlite_* implementation objects are deliberately outside the portable contract. Views carry no data; only M07's live views are admitted, and verifySchema's fingerprint pins their exact SQL. A schema-7 source predates M07: no views, the managed tables under their original names, and none of M07's drafts columns. 字段策略在所有版本里都按原名登记受管表（drafts，不是 drafts_all）。
- `assertPortableExportSource`：导出的源库：版本不对报不支持；库损坏、审修循环验不过照迁移通道原样报出错误码和章节。
- `assertManuscriptFileName`：稿件名恢复后只落在项目根的直接子级，不是存档条目；不做 NFKC，全角「？：」是合法文件名。空串表示没有稿件。

### `electron/services/portable-transfer-authority.ts`

- `sourceSchemaVersion`：收据记的是导出时的 schema 版本：旧版本包导入的作品升到当前版本后，原收据仍须可读。

### `electron/services/project-archive-service.ts`

- `PortableSourceDigest`：快照时读到的大小与 sha。打包按路径重读并比这份 sha，对不上就整次重来。
- `PortableProvidedFile`：内容二选一：bytes 是生成的小文件，sourcePath 是作品存储目录里交给 digestFile 算过的文件。
- checked 是调用方查过项目根与链接时 lstat 到的身份，打开的文件必须就是它。
- `attemptRoot`：调用方在 attemptParentPath 下建好并负责删除，直接当临时目录；省掉一层嵌套，避免超出 Windows 路径长度上限。
- worker 里跑时经主进程取主进程那把锁；默认是本进程的 withKnowledgeSourceGate。
- round 从 1 起；资料被改而整次重来时加一。
- 发布前最后一步，同步调用。worker 里用它和主进程的停止抢提交点：抛错就不发布。
- `result`：没结算或请求失败的尝试没有结束原因，只带身份。
- `writeOwnedFile`：先建文件并登记再写：写到一半失败（如磁盘满），清理也认得它。
- `digestCheckedFile`：打开后再查路径上没有链接、路径指向的仍是打开的这个文件：查过之后父目录被换成联接也拦得下。
- `verifyFile`：字节与声明的大小、sha 对不上时，打包逐文件流式核对会拒绝，这里只查元数据。
- `missingSource`：打包器查过之后、打开之前资料被删，它报的是原始 ENOENT。
- `assertSourceStillOwned`：打包器不查硬链接，这里补上。快照后被删掉的算资料有改动。
- `AssetPhaseFailure`：只包住资料阶段的错。库一侧的错不包，所以永远不会被重来。
- `NOT_RETRIED`：资料阶段里也不重来：重来也不会变。
- `databaseReplaced`：库文件被换掉时，核对库身份的几处（含取快照）报的是迁移通道的码，作者看到的应是导出时资料被改。
- `exportPortableProject`：资料阶段出错：丢掉这次的临时目录，整次重来一次，仍失败报第二次的错。重来时库文件已被换掉就拒绝。本地导出和云备份都走这里。
- `SourceDatabasePin`：只比 dev、ino：写库会改大小和修改时间，不改身份。
- `assertPortableExportPaths`：必须先于任何写入。worker 宿主建临时目录前也要调它。
- 被拒的导出不能封存源库；重来不改变源库状态，不必再进门。发布时仍以不覆盖为准。
- 知识库的写入都持这把闸门。从取库快照到读完知识库一直持着，存档里的知识库就是库快照那一刻的，不会比库新。
- `orphan`：没归属角色的旧头像坏了或不见了，作者修不了，不进存档；角色头像坏了照报，作者能在人物页重选。

### `electron/services/project-restore-service.ts`

- `physicalPath`：ReFS 上多链接文件的 realpath 可能报另一条硬链接的路径（#1005）。只放行本次还原自己建的那一对链接。
- 旧版本导出的包：先按它自己的版本校验，再在解出的副本上迁到当前版本；包里的原件不动。
- `installedDatabaseSha256`：迁移后的库与包里的原件字节不同；已装好的项目按迁移后的哈希认领。迁移是确定的，重试得到同样的字节。
- `markerPresent`：上次装完删了标记、没删掉日志：副本是否完整交给 installedReceipt 核对，核对通过只补删日志。

### `electron/services/sqlite-project-migration.ts`

- `snapshotProjectSqlite`：导出用的源库快照：只读连接一步备份完。这一步持着读事务，拷到的是那一刻已提交的内容，期间别的连接写入也不影响它。 不迁移、不算内容哈希：导出源是打开时已升级的当前版本，由调用方校验快照。快照只在导出的临时目录里读一遍，不 fsync。 SQLite 按路径打开源库，打开前后主库文件必须是同一个（dev、ino），否则打开的可能是被换进来的另一本书。 不比大小：导出期间应用自己写库、检查点会改它。

### `electron/vector-store.ts`

- `readPortableKnowledgeSnapshot`：文档清单及有序规范文本必须在同一来源修改门闩下读取。（原文：Reads documents and ordered canonical text under the same source mutation gate.）
- `restorePortableKnowledgeSnapshot`：恢复只建立规范文本表，嵌入及本机注册状态留待重建。（原文：Creates only canonical text tables. Embeddings and machine-local registry state remain stale/rebuildable.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/backups/ProjectBackupPanel.tsx`

- `stopListening`：阶段只是提示：晚到或漏收的旧阶段不往回跳，也不影响导出结果。
