# 全局数据迁移的准入、恢复与配置写入

2026-12-04，注释清理（#852）第 6 个 PR（electron）。

## 背景

services/app-data-locator.ts、services/global-data-migration.ts 与 utils/config-utils.ts 共同控制全局目录切换。定位路径、核对暂存文件、安装配置和开放业务读取发生在不同阶段，需要明确各阶段可以接受的磁盘事实。

## 决定

路径解析不创建文件，只有持有单实例锁的启动协调器完成核验后才能安装已准入的定位器。迁移保持来源只读，按收据确认切换，只对日志拥有的暂存内容重试，未知半成品留待显式处理。读取文件前核对类型和链接，凭据冲突只公开固定原因。增量写配置先区分缺文件与读坏文件，再用同目录独占临时文件刷盘并改名，Windows 仅对短时占用重试。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/services/__tests__/global-data-migration.test.ts`

- 即使配置有效，规范目录里的未知对象仍须显式裁定。（原文：Unknown canonical objects require explicit adjudication even when known config is valid.）

### `electron/services/app-data-locator.ts`

- `resolveGlobalDataRoots`：全局根路径解析不创建目录，也不读取作者配置。（原文：Resolving names never creates a directory or reads author configuration.）
- `initial`：Electron 提供 appData 前不能推定默认根，未准入路径使用含 NUL 的哨兵阻止误开。（原文：No production default can be resolved before Electron supplies appData. A NUL sentinel also prevents an unguarded consumer from opening a pre-admission file.）
- `installGlobalDataLocator`：全局定位器只允许由成功完成迁移的启动协调器安装。（原文：Called exclusively by the successful startup migration coordinator.）

### `electron/services/global-data-migration.ts`

- `GLOBAL_PRESERVED_OBJECTS`：共享旧目录中的任意内容没有已验证写入者，迁移应保留这些对象。（原文：No verified product writer owns arbitrary contents of these shared legacy directories.）
- `exclusiveAccess`：启动迁移前主进程必须持有原有应用单实例锁。（原文：Main must hold the unchanged application single-instance lock before calling.）
- Windows 上 Node 无法 fsync 目录句柄，同卷改名之前先刷文件，重启再按日志核对磁盘事实。（原文：Windows directory handles do not support fsync through Node. Files are flushed before same-volume rename; restart verifies physical state against the journal.）
- `configPath`：读取任何 JSON 或图片之前须验证链接与文件类型。（原文：Link/type proof precedes every JSON or image read.）
- 凭据不符仅返回固定原因，不能暴露值、标识或哈希。（原文：No values, IDs, or hashes escape.）
- `runGlobalDataMigration`：来源始终只读，切换须由已验证的收据授权，目录存在本身不算。（原文：Source stays read-only. Receipt, not directory existence, is the cutover authority.）
- 无法识别的半成品世代应保留，交给显式裁定。（原文：An unknown half-generation is preserved for explicit adjudication.）
- `names`：恢复中断暂存前先排除后来出现的链接，再打开任何文件。（原文：Reject links planted in a retained interrupted staging before opening any file.）
- `name`：中断写入只能针对日志明确持有的暂存目录重试。（原文：An interrupted write is retried only for this journal-owned staging.）
- `temporary`：残留 inode 可能已有其他硬链接，应独占创建临时文件并改名，避免截断或暴露半写。（原文：Never truncate a retained inode: it may have acquired another hard link. Exclusive temp creation + rename also keeps partial writes unobservable.）

### `electron/utils/config-utils.ts`

- `tryReadJsonFile`：区分“文件不存在”与“文件存在但不可读取/不可解析”。 对全局配置做增量写入的调用方必须在 error 时拒绝覆盖原文件。
- 同目录临时文件保证 rename 不会跨卷；wx 避免意外覆盖其他进程的临时文件。
- Windows Defender / 索引服务可能短暂阻止替换；只重试典型占用错误。 若最终仍失败，原文件保持原样，finally 只清理尚未安装的临时文件。
