# 项目 SQLite 的事务、迁移与开库校验

2026-12-04，注释清理（#852）第 6 个 PR（electron）。

## 背景

database.ts、migrations/、repositories/ 及 services/ 下的 SQLite 迁移、预览和 worker 代码共同管理作品库。现有共享契约规定了迁移注册与版本归属，这些注释另行说明桌面端怎样保全作者已提交的行，以及怎样验证正在打开的那份物理库。

## 决定

数据库模块负责句柄与结构，仓储负责业务事实，需共同生效的修改放在同一事务。历史迁移固定取值与指纹算法，逐步原子提交并从已提交版本续跑。旧结构只从已核验的行补充元数据，保留无法证明的来源状态。复制 SQLite 时按任务处理已提交 WAL 并避开可变的 SHM 读标记，交给可写句柄前复核源身份。开库尽量复用同一份内容的校验结果，概览只读取所需的表，不触发整书升级。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/db-controller.ts`

- `projectCore`：失败时故事设定没有改动：update、大纲提交各是一条语句，生成提交与作者恢复各在一个事务里。
- 失败时什么都没清：库内清除在一个事务里，挪进废纸篓的文件在事务失败时挪回原处。
- `drafts`：============================================================ 4. drafts — 草稿 ============================================================ 失败时已存的稿件都还在：新建、删除各在一个事务里，改状态是一条语句，改正文不删稿。

### `electron/database.ts`

- Vela SQLite 数据库服务 — 主进程使用 负责 SQLite 实例的连接、生命周期与建表。 具体业务逻辑由 /repositories 提供。

### `electron/migrations/__tests__/m07-installed-lane.test.ts`

- `managedShape`：每张表的外键目标与每个触发器挂的表；表名、视图、外键、触发器四者合起来就是 M07 改名后的形态。

### `electron/migrations/__tests__/m08-baseline-scale.test.ts`

- `OPEN_PROJECT_BUDGET_MS`：修后本机中位 394 ms、修前中位 5821 ms；4 秒给并行负载留约 10 倍余量，仍抓得住相关子查询那次退化

### `electron/migrations/baseline-blueprint-schema.ts`

- `ensureBaselineBlueprintTables`：规范项目由 M00 一次性建立原来按需创建的蓝图表。（原文：The legacy lazy tables are installed once by M00 in canonical projects.）

### `electron/migrations/baseline-schema.ts`

- `applyBaselineTables`：基线表只有一个定义来源，建表操作不负责回填数据或隔离会话。（原文：Single source of baseline tables; no data backfill or session fencing.）
- `initializeLegacyBaselineSchema`：旧结构规范化仅用于新空库及显式历史夹具。（原文：Legacy normalization is used only for new empty databases and explicit legacy fixtures.）
- `recoveryCandidateColumns`：旧候选未冻结草稿身份，升级保留未知状态以拒绝更新或续写，不能重绑当前草稿。（原文：Legacy candidates did not freeze the draft identity. Keep them marked unknown so update/continue fails closed instead of rebinding to today's draft.）
- `table`：旧行无法证明当时的正文，新增来源列须可空，来源未知时拒绝合并或细化。（原文：Legacy rows cannot be safely rebound to today's mutable draft body. Add nullable columns and leave old source identity unknown so merge/refine can fail closed.）
- `projectCoreColumns`：旧项目把作者配置字段映射到架构字段，导致重开漂移。新列保持独立事实： 大纲和世界设定可从旧显示来源无损继承；主角档案绝不复制 characters_arch， 因为后者是结构化角色名单的派生投影。

### `electron/migrations/m02-character-identity.ts`

- `applyM02CharacterIdentity`：M02 复用中央事务和版本管理，不得自行打开数据库。（原文：The central runner owns the transaction and user_version; this function never opens a DB.）
- `verifyM02CharacterRows`：不跑 foreign_key_check；调用方须已做过全库外键检查（verifyOpenedSchema 经 probeSchema 做）。

### `electron/migrations/m05-character-assets.ts`

- `applyM05CharacterAssets`：M05 角色资产迁移由中央 runner 管事务及 user_version。（原文：The central schema runner owns this transaction and PRAGMA user_version.）
- `migrateM05CharacterAssets`：迁移只许从来源快照读并写入暂存根，不可访问运行时定位器或活动数据库。（原文：S04-only file capability. It reads exclusively through sourceSnapshot and writes exclusively under stagingTargetRoot; no runtime locator or live DB is reachable.）

### `electron/migrations/m07-chapter-recycle.ts`

- `M07_CHAPTER_RECYCLE_SQL`：RENAME 会把其他表的外键与本迁移刚建的索引、触发器一并改指新名（legacy_alter_table 关闭时）。
- `applyM07ChapterRecycle`：M07 的结构变更与版本号统一由中央 runner 提交。（原文：The central schema runner owns this transaction and PRAGMA user_version.）

### `electron/migrations/m08-continuity-foundation.ts`

- `M08_STATE_COLUMNS`：迁移是冻结的历史：取值清单写死在这里，不引用会继续演进的共享常量，否则指纹会漂。

### `electron/migrations/m10-ai-sources.ts`

- `M10_AI_SOURCES_SQL`：旧作品得到空标记，全部按作者内容显示。

### `electron/migrations/runner.ts`

- `verifySchema`：独立的只读结构校验不获取会话，也不重新打开仓储。（原文：Separate read-only verification; does not acquire a session or reopen repositories.）
- `migrateSchema`：每步独立事务，重启按实际版本及指纹续跑，已提交步骤保留，物理切换另行协调。（原文：One transaction per step; a committed preceding step is retained after later failure. Restart re-probes the actual version/fingerprint and never reruns an already committed step. S04 closes source/staging handles and coordinates physical cutover separately.）
- `registry`：即便调用方手工构造注册表，runner 也须重新验证。（原文：Revalidate even if a caller constructed an object instead of using the constructor.）
- `installed`：开始首个事务前查全缺失的步骤，不得为空步骤写入版本。（原文：Discover every missing function before the first transaction, never stamp an empty step.）

### `electron/migrations/sqlite-schema-adapter.ts`

- 准入比对完整 DDL 及约束、索引、视图和触发器，不能仅凭熟悉的表列名接纳未知结构。（原文：Exact DDL, including constraints, indexes, triggers and views. Unknown forks cannot be admitted merely because selected table/column names look familiar.）

### `electron/repositories/__tests__/import-source-identity.test.ts`

- 显式旧结构规范化单独做回归，普通重开不得执行。（原文：Explicit legacy normalization regression; ordinary reopen never runs it.）

### `electron/repositories/blueprint-repository.ts`

- `clearBlueprintFactsWithinTransaction`：组合清理多个项目事实时，由调用方持有外层事务。（原文：Caller owns the surrounding transaction when composing a multi-fact project clear.）

### `electron/repositories/character-roster-schema.ts`

- M02 起由中央迁移通道管理结构，名单读取不能运行旧 DDL。（原文：M02 and later are owned by the central lane. Reads must never run legacy DDL.）
- `metaColumns`：SQLite 旧项目已经有第一版 roster 元数据时，补上完整事实哈希。不能依赖 CREATE TABLE IF NOT EXISTS 迁移既有表结构。

### `electron/repositories/content-repository.ts`

- ContentRepository — 文本内容池 (contents 表) 所有长文本（草稿正文、修稿内容、审稿报告）的统一存储池。 元数据表（drafts/revisions/reviews）仅通过 content_id 外键引用。
- 删除内容（仅在确认无外键引用时调用）

### `electron/repositories/draft-repository.ts`

- 删除草稿（级联删除 revisions/reviews，但 contents 需手动清理）
- 清空所有生成正文与派生产物，不删除角色卡或项目配置

### `electron/repositories/project-clear-repository.ts`

- `restoreMovedFiles`：挪不回去的文件留在废纸篓里，其余照挪；有留下的就报码，让作者知道去哪找。
- 数据库已提交后不得因废纸篓清理失败回放文件或误报项目清除失败。（原文：The database is committed; restoring files or reporting failure would misstate the project state.）

### `electron/repositories/project-core-repository.ts`

- ProjectCoreRepository — 项目主台账 (project_core 表) 合并 NovelConfig + 架构四大件的统一读写。 始终只有一行数据 (id = 'main')。
- 不在 ProjectCoreData 里：设定整份参与哈希、比对和提示词。
- 清空由架构/导入/AI 分析生成的创作字段，保留项目名、章节规模与基础偏好

### `electron/services/__tests__/project-format-migration.test.ts`

- `dependencies`：协调用例用确定性适配器，真实 SQLite、WAL 与 Lance 存储行为另行验证。（原文：This suite validates coordination with deterministic adapters; real SQLite/WAL/Lance tests are separate.）
- `suffix`：先冻结物理 WAL 夹具再关闭造数写者，测试不得打开原始来源的 SQLite 句柄。（原文：Freeze a physical synthetic WAL set, then release the seed writer. No original-source SQLite handle is opened.）
- `probeSqlite`：夹具的原生句柄已在冻结 WAL 后关闭，协调器的 closeHandles 在这里可以为空操作。（原文：All fixture-native handles were explicitly closed above.）

### `electron/services/__tests__/project-open-verification.test.ts`

- `commitToWalOnly`：只在 WAL 保留已提交行，模拟崩溃发生在检查点之前。（原文：Leaves committed rows only in -wal, as a crash before checkpoint would.）
- `afterVerification`：把变更安排在只读核验句柄关闭、可写句柄打开之间，验证交接边界。（原文：Runs the change once the read-only verification handle closes, before the writable handle opens.）

### `electron/services/__tests__/project-peek-readonly.test.ts`

- `raw`：schema 7 的夹具还没有 M07 改名。
- 最近项目列表在正常打开升级之前就预览，旧 schema 也必须照常统计，结果与已升级的书一样。
- 预览只读概览要的表；在副本上整本升级一遍，作者点一下封面就要等升级那么久（#702）。

### `electron/services/__tests__/review-proof-source-tidy.test.ts`

- `closedBytes`：关库后的文件字节数（WAL 已并回主文件）。

### `electron/services/__tests__/review-proof-tidy.test.ts`

- 主文件停在写之前，WAL 里留着已提交的帧，和进程被杀后一样。

### `electron/services/__tests__/sqlite-project-migration.test.ts`

- `currentBook`：时间戳列改成定值，内容哈希才能写成字面值。
- `preAiSourcesDomain`：加 ai_sources 列之前的哈希，等于 v10 时的 domain。
- `legacyAuthorContentHash`：改前的整表拼串算法，迁移日志里存着它算出的值。

### `electron/services/project-access.ts`

- 中央探测仅打开独立物理副本，不能触碰原库 WAL 或 SHM。（原文：The central probe opens an isolated physical copy, never the source WAL/SHM.）

### `electron/services/project-data-locator.ts`

- `verifyCanonicalProjectData`：升级与校验放进 worker：长篇升级时主进程不卡。
- `openCanonicalProjectData`：打开项目按需升级，并以同一次验证结果完成准入。（原文：Project open upgrades when needed and admits on that same verified pass.）

### `electron/services/project-format-migration.ts`

- 快照读取仅取已冻结的条目，每次复核大小与哈希。（原文：Reads only a file frozen in entries and rechecks its size/hash.）
- `authorizeSyntheticProjectMigration`：此处只签发合成项目迁移许可；旧二进制及写者排他性未验证前，不能为该原地迁移通道签发生产许可。（原文：No production permit exists until old-binary and writer-exclusion qualification.）
- `fd`：Windows 路径依赖文件 fsync 及改名，断电可靠性须另行验证。（原文：File fsync + rename; power-loss qualification is separate.）
- `treeFingerprint`：树指纹仅用于本机私有日志，不能作公开收据摘要，也不遍历未知链接。（原文：Private local journal fingerprint, never a portable/public receipt digest. Unknown links are not traversed.）
- `partial`：隔离范围只限本日志拥有的未验证产物，不能截断或复用残留 inode。（原文：Quarantine only this journal's unverified output; never truncate/reuse its inodes.）

### `electron/services/project-peek.ts`

- `OLDEST_PEEKABLE_SCHEMA_VERSION`：概览读的表和列自 v1.2.0-Preview 写出的 7 起都在，更早的库要先打开升级。
- `recognizedSchemas`：由主进程传入：worker 每次新起，自己建迁移注册表要几十毫秒。
- `copySharingWrites`：Windows 的 copyFileSync 复制期间不让别人写源文件，同时打开这本书的可写连接会退成只读；openSync 的句柄不限制别人写。
- `sameBytes`：同一时钟刻度内的等长写入不改大小和修改时间，复制期间有没有写入只能比字节（#985）。
- `readPeekSnapshot`：不升级：概览读的表和列各版本都在，升级留到打开作品时（校验范围见 ADR-0029 决定 1）。
- -shm 只是 WAL 的索引，只读连接也会改写其中的读标记，所以不比字节。

### `electron/services/project-sqlite-worker.ts`

- 先装好 electron 桩再动态 import：静态 import 会先于 stubElectron 执行。

### `electron/services/project-storage-preflight.ts`

- `assertDerivedStoragePathsSupported`：写项目前须验证每个固定原生存储路径，避免只跟当前最长路径而漏掉结构变化。（原文：Validate every fixed native-storage leaf before any project write occurs. LanceDB currently has the longest derived path, but keeping the full list here prevents SQLite or registry changes from silently weakening the gate.）
- `assertProjectMigrationPathsSupported`：Windows 上迁移暂存和隔离路径可能长于最终路径，也必须纳入预检。（原文：Temporary and isolated roots can exceed the final layout length on Windows.）

### `electron/services/sqlite-project-migration.ts`

- `DomainVariant`：跨版本比对用的内容哈希。每个变体都要全书读一遍，调用方只要它用到的。
- `physicalSnapshot`：原库只读 SQLite 句柄也可能改 SHM，须用文件读取复制库及侧文件，由协调器排除写者并双哈希核验。（原文：SQLite readonly handles may still write original -shm reader marks. Copy the physical DB/WAL/SHM set using filesystem reads, then connect only this copy. The coordinator owns source writer exclusion; double hashes detect drift.）
- `base`：安装态工作目录可能只读，外部快照须自有暂存目录并在句柄全关后清除。（原文：Installed apps may have a read-only working directory. Every external snapshot owns its scratch directory and removes it after all handles close.）
- `domainColumns`：跨版本比对正文时，后来迁移加的表和列不算，M08 补的基线节点同理。
- 逐行喂入 JSON.stringify([表名, encoded]) 的同一串字节：整表拼成一个字符串会撞 V8 的字符串上限，摘要值又已写进迁移日志。
- `backupProjectSqlite`：调用方须已排除其他写者并持有空暂存根，SQLite 备份捕获已提交 WAL，不开放业务会话。（原文：Caller has already proved exclusive access and owns an empty staging root. SQLite backup captures committed WAL pages. No business DB/session is exposed.）
- `fd`：备份 API 打开目标前须先独占保留全新 inode。（原文：Reserve a new inode before the backup API can open it.）
- 已在目标版本就没有迁移可做，迁移前后的两遍校验与下面 inspect 的那一遍验的是同一份内容。
- 旧库缺失的元数据只能在所有来源行通过验证后派生。（原文：Missing legacy metadata is derived only after every source row was verified.）
- `SqliteContentIdentity`：可读内容身份只含主库和 WAL，排除会因开句柄变化的 SHM，无 WAL 与空 WAL 等价。（原文：Bytes a reader of the main file and WAL sees. -shm is excluded because opening a handle rewrites it, and an absent WAL reads the same as an empty one.）
- 一张表都没有：新建作品时建库被中断，留下的是空库。
- `verifyLiveSchema`：源库的只读连接通过实时 SHM 读取 WAL，关闭时不会把未通过验证的 WAL 做检查点。（原文：A read-only handle on the source reads WAL frames through the live -shm index, which a snapshot rebuilds and may drop, and closing it never checkpoints a WAL that verification refuses.）
- `openProjectSqlite`：只从私有快照取得版本，旧结构走完整升级，返回前核验现场来源并交回可供可写句柄比对的身份。（原文：Opening reads the schema version from one private snapshot. Content fingerprints exist only to gate a migration, so a current schema skips them and an older one takes the full upgrade lane. Either way the live source is verified before returning; the identity lets the caller prove its writable handle sees the verified bytes.）
- `before`：升级前后都只算 domain：一个变体就是全书再读一遍，生产调用方都不读升级的返回值。要变体的走 verifyProjectSqlite。
- `current`：取得可写连接后须重新校验源库身份。（原文：Revalidate the source identity after acquiring the writable connection.）
- `unchanged`：迁移没加列时，改前那一列选取的摘要就是 after.domain，不再整本读一遍。

### `electron/utils/remove-directory.ts`

- `removeDirectoryWithWindowsRetry`：Windows 关库后目录项可能短暂残留，故自己重试。不用 fs.rm 的 maxRetries：它逐层各重试一遍，被占用时等待随目录深度成倍增长。

### `electron/utils/windows-file-busy-retry.ts`

- `retryWhileWindowsFileBusy`：Windows Defender、索引服务可能短暂占住刚写过的文件：只对占用类错误按固定间隔重试几次。 其他错误、其他平台、重试用完都把原错误抛出。

## 余下文件口径（注释清理 #852 第 8 个 PR，.cs、.m、.sql 与 #971、#1038 动过的文件）

旧版结构夹具里 CREATE 语句内的列注释一律保留：SQLite 把 CREATE 原文连同语句内注释存进 sqlite_master.sql，`sqliteSchemaFingerprint` 对它取 sha256，指纹钉在 `sqlite-project-migration.ts` 的 QUALIFIED_* 常量里，用来认出真实用户的旧库。删掉这些注释，夹具就不再是那份旧库的结构。下面只迁语句外的文件头。

### `electron/services/__tests__/legacy-v092-lazy-schema.sql`

- 官方 0.9.2 初始化器（提交 5c6e73e522a4499d1c90d389b548e2906fe820ef）加上它的懒建蓝图表；SQLite DDL 指纹 7a34ee78ddace39804d64ce8a42c054f11d9d27a559ff99cbd345921088ba050。（原文：Official 0.9.2 initializer at 5c6e73e522a4499d1c90d389b548e2906fe820ef, followed by its lazy blueprint tables. Exact SQLite DDL fingerprint: 7a34ee78ddace39804d64ce8a42c054f11d9d27a559ff99cbd345921088ba050）

### `electron/services/__tests__/legacy-v100-schema.sql`

- 取自 v1.0.0 真实旧库，只有 schema0，不含作者行与密钥。源库 SHA256 270925a7b15c43a2cd74c297d35d9edd9dac9d289524245ac17f1b4dac7f3987，sqlite_master 指纹 5e1ee5e03fa79bbf49694a680316ee74047f45901cd3f8affeaa0a7fda3ea414。（原文：v1.0.0 real old writer schema0 only; no author rows or secrets.）

### `electron/services/__tests__/legacy-v110-schema.sql`

- 取自 v1.1.0 真实旧库，只有 schema0，不含作者行与密钥。源库 SHA256 7c9c3c62828c1340def2feae027529a9da8364967879136414be0039bc87a3ad，sqlite_master 指纹 1207fd8203e31503e3cd09ba5b60a959c606ded34a8c8c7774a9e15edc8271ba。（原文：v1.1.0 real old writer schema0 only; no author rows or secrets.）

### `electron/services/__tests__/legacy-v110-schema0-early.sql`

- 取自 v1.1.0 旧版写作器二进制的原样 schema0 DDL，不含项目行。（原文：Exact schema0 DDL from the v1.1.0 old writer binary; no project rows.）
