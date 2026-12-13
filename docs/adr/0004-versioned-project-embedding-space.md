# 版本化项目嵌入空间

每个项目同一时刻只激活一个有版本的嵌入空间，空间身份包含模型指纹、向量维度、比较语义和索引代际；同一向量集合不得混入不同空间的数据。写入前必须验证批次数量、统一维度和全部有限数值，首次向量按实际维度创建 schema。模型或维度变化时不得追加、删除旧表或静默转换，而是保留旧代际、维持全文检索并标记需要重建；新代际完成验证后才能原子切换为 active，避免跨模型语义污染和用户数据损坏。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/pages/knowledge-rebuild-presentation.ts`

- `getVectorRebuildPresentation`：规则：确认主进程有可用嵌入模型之前故意不出现重建动作，状态检查本身从不联系该服务商（原文：The rebuild action is intentionally absent until the main process confirms that a usable embedding model is configured. The status check itself never contacts that provider.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/__tests__/embedding-batch-contract.test.ts`

- 首批少一个向量必须立即失败，后一批多出的结果不能补数。（原文：The later 51-item response cannot mask the first batch's missing item.）

### `electron/__tests__/knowledge-base-volume.test.ts`

- `volumeWithoutHardLinks`：exFAT、FAT32 卷上建不了硬链接（Windows 报 ERROR_INVALID_FUNCTION，#571）；LanceDB 本地提交靠硬链接，每次都会失败。
- macOS 的 msdosfs 没有 link 操作，返回 ENOTSUP（XNU vfs_init.c 的 vn_default_error）。
- 只有能证明卷不支持硬链接的码才引导作者搬书；权限、磁盘满、句柄用尽等照常报原因。 Windows 上 EPERM 来自 ERROR_ACCESS_DENIED（libuv win/error.c），是权限问题。

### `electron/__tests__/lancedb-contract.test.ts`

- `LANCE_2_0_FOOTER`：Lance 数据文件末 8 字节是 major(u16 LE)、minor(u16 LE)、'LANC'。 2.0 格式按历史编号写成 0.3（legacy 是 0.2，2.1 起写作 2.1），0.22.3 实测如此。

### `electron/__tests__/vector-store-dimension.test.ts`

- LanceDB 会列出无效的 .lance 目录，测试要求保全外来目录并避免分配新一代。（原文：LanceDB enumerates any `*.lance` directory as a table name even when it is not a valid table. The important invariant is that the foreign directory remains untouched and no new generation is allocated.）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- 导入路径同样不能带上生成模型：没有可用检索模型时应当以「未配置」的模型导入（纯 FTS）。

### `electron/controllers/kb-controller.ts`

- 配好可用嵌入模型后才展示操作或发起服务商请求。（原文：Do not cause a provider request, or even offer the action, until the user has configured a usable embedding model.）

### `electron/embedding.ts`

- Vela 嵌入服务 — 主进程使用 提供文本向量化能力（调用远程 Embedding API） 支持 OpenAI 和 Gemini 两种 Embedding API 注意：向量存储和检索能力已迁移至 vector-store.ts (LanceDB) 本模块仅保留 Embedding API 调用和文本分块功能
- `start`：单句可能远超分块上限；强制切分，防止本地模型仍收到超长输入。

### `electron/knowledge-base.ts`

- `ensureMigration`：每次知识库操作都要重查待迁移状态，不能沿用上次许可，也不能隐式启动迁移。（原文：Recheck every operation; an earlier successful read cannot authorize a newly appeared pending migration. This check never launches a migration.）
- 只持久化可公开比较的模型身份，绝不写入 API key。
- 向量代必须覆盖全部规范分块才能激活，纯全文库的增量导入维持现状直到显式全量重建。（原文：A vector generation must cover every canonical chunk before it can become active. If an FTS-only corpus already exists, keep incremental imports in FTS until the user runs the existing explicit full rebuild.）
- `captureWritingKnowledgeSnapshot`：One initial retrieval; later generation guards re-read identities without another embedding request. 重排请求在门闩外发，最长 10 秒的网络等待不挡知识库写入；门内先只读候选，重排后只对选中的段落做完整性核对。
- `reindexDocumentCopy`：显式重建全文索引只使用最新项目副本，不触发模型调用。（原文：Explicit local FTS rebuild from the latest project copy; no model request.）
- 直接将文本字符串内容导入知识库 用于定稿后自动导入、按章推演等无文件场景
- `backfillVectors`：批量回填向量（为无向量的块生成 Embedding 并写回） 单次全量加载→生成→写回，避免循环中的 schema 状态问题
- `probeVectors`：选择向量代须先用规范行的真实响应确认维数，指纹和距离度量不足以授权写表。（原文：Do not select a generation from fingerprint/metric alone. A real response for one canonical row establishes the only safe dimension for this operation before any table or registry write may happen.）
- `searchKnowledgeFTS`：FTS-only 检索（不需要 Embedding 配置） 用于 IPC 层在无 Embedding 模型时直接调用

### `electron/lance-database.ts`

- `openLanceDatabase`：应用打开 LanceDB 的唯一入口（eslint no-restricted-imports 兜住其他值导入）。 新表钉住 2.0 数据格式：0.41 默认格式建的表，0.22.3 能打开却一读就 panic，钉住后升级再回退仍读得回。

### `electron/rerank.ts`

- `parseOrder`：Jina/Cohere 兼容的 results[].{index, relevance_score}，按分数从高到低返回前 topN 个候选下标；不理 top_n、全部打分的服务也算成功。

### `electron/services/__tests__/vector-migration-snapshot.test.ts`

- 所有迁移持有的表和连接句柄关闭后，原来的实际根目录应可重命名。（原文：Exact roots can be renamed after all migration-owned table/connection handles close.）

### `electron/services/generation-knowledge-source.ts`

- `readStable`：稳定读取自管并关闭句柄，不得回退定位器、迁移、建表、建索引或写注册表。（原文：Owns and closes every handle. No locator fallback, migration, createTable, index, or registry write.）
- `excluded`：一个扁平的 NOT IN：逐个 `!=` 再用 AND 串起来，长篇补写时上千项会让 LanceDB 原生栈溢出，直接崩掉主进程。
- `recallGenerationKnowledgeCandidates`：只读候选的 id、正文和分数，不做整篇文档的完整性核对：重排丢掉的候选不该让取材失败。
- `freezeGenerationKnowledge`：按选中的 id 冻结快照；召回之后知识库变过（含作者保存了选中文档的副本）就返回 null，由调用方重新取材。
- `verifyGenerationKnowledge`：复核须重读精确 ID，不能重新检索或按名称追随替代文档。（原文：Re-read exact IDs, never re-search or follow a replacement by name.）

### `electron/services/knowledge-base-migration-error.ts`

- `LegacyVectorMigrationBlockedError`：迁移阻断码置于轻量模块，使 IPC 可解释错误而不提前加载 LanceDB 原生模块。（原文：A lightweight error module so IPC can map a blocked legacy migration without eagerly loading the native LanceDB knowledge-base module.）

### `electron/services/knowledge-source-gate.ts`

- `withKnowledgeSourceGate`：知识库规范变更须与短暂的来源复核及正式写入边界串行。（原文：Serializes canonical KB changes with a short source verification/formal-write boundary.）
- 脱离调用的服务商任务即使继承异步上下文，也不能继续使用已释放的门锁。（原文：Detached provider work can inherit this async context, but cannot retain a released lock.）

### `electron/services/vector-migration-snapshot.ts`

- LanceDB 返回 CommonJS 的 Arrow 实例，IPC 序列化须使用同一套运行时。（原文：LanceDB returns CommonJS Arrow instances; use that same runtime for IPC serialization.）
- `physicalManifest`：物理清单仅涵盖向量资产，SQLite 一致性和其他资产由迁移协调器负责。（原文：Only vector-owned assets. SQLite consistency and all other assets remain coordinator-owned.）
- `exportVectorStoreForMigration`：向量导出先由协调器排除其他写者并完成物理复制，绝不能连接原来源根。（原文：The coordinator owns exclusion and creates a physical copy before this call. Never connects to originalSourceRoot.）
- `verifyVectorStoreForMigration`：迁移验证只读本次尝试持有的暂存数据，不接触作者源库。（原文：Reads only attempt-owned staging, not the author's source.）
- `importVectorStoreForMigration`：向量迁入只写预建暂存根，禁止覆盖既有向量对象或调用嵌入服务。（原文：Writes only a pre-created staging root and never overwrites vector-owned objects. No embedding provider is used.）

### `electron/vector-store.ts`

- AI Novel 向量数据库封装 — 基于 LanceDB `chunks` 是始终可用的全文文本事实源。每个嵌入空间都有独立物理表，避免 不同模型、维度或距离语义的向量混写进同一 Arrow FixedSizeList。
- `chapterNumber`：章节号（可选，用于范围检索）
- `chapterTitle`：章节标题（可选，用于展示）
- `EmbeddingSpaceIdentity`：由调用方提供、且不包含密钥的嵌入模型身份。
- `VectorQuery`：查询向量只在生成它的嵌入空间里有意义，所以必须和那个空间的身份一起传。
- `EmbeddingVectors`：写入的向量同样只属于生成它的嵌入空间。
- `EmbeddingSpace`：一个可比较的向量集合及其物理表。
- `EmbeddingRebuildMode`：重建须先据真实响应确定维数，再把完整规范分块写入隔离的新代，不能追加到活动表。（原文：A rebuild is deliberately planned only after a real embedding response has supplied its dimension. `rebuild` always receives every canonical chunk and writes an isolated generation; it never appends to the current active table.）
- `connectionExposure`：连接可派生出独立表句柄，关闭连接池并不能证明全部释放，迁移要求全新进程。（原文：Exposing a Connection also permits independently owned Tables. Closing the pool cannot prove those handles were released; migration requires a fresh process.）
- `LINK_UNSUPPORTED_CODES`：能证明卷不支持硬链接的码。Windows 上 CreateHardLinkW 在 exFAT 报 ERROR_INVALID_FUNCTION，libuv 映射成 EISDIR， ERROR_NOT_SUPPORTED 映射成 ENOTSUP（win/error.c）；macOS 的 msdosfs 没有 link 操作，返回 ENOTSUP。 其余码（权限、磁盘满、句柄用尽等）与卷无关，原样报出，不引导作者搬书。
- `knowledgeStoreSupportsCommits`：LanceDB 本地提交靠硬链接（object_store 的 LocalFileSystem），exFAT、FAT32 等卷建不了硬链接，每次提交都会失败（#571）。 探测文件放在 temp：备份导出不收它，删不掉留下来也不挡导出。
- `dbPath`：项目会话撤销后仍须能够关闭该项目已缓存的连接。（原文：Closing a cached handle must still work after its DB session was revoked.）
- 只登记，不转换、更名或删除旧表。
- 原生建表失败可留下未登记空目录，仅清理精确且为空的候选，以便重试同代并保全已有数据。（原文：A native createTable failure can leave an empty unregistered directory. Removing only an empty exact candidate is safe and lets the same generation be retried without deleting any table that contains data.）
- `compensateEmbeddingWrite`：回滚只撤销本次物理写入，新代可整表清除，既有代仅删本次追加的确切行。（原文：Compensate only the physical embedding write owned by the failed operation. A newly-created generation can be dropped wholesale; a pre-existing generation must keep its table and all rows except the exact IDs appended by this operation. Keeping ownership explicit prevents cleanup from ever dropping an old or active generation.）
- 用真实向量做一次最小查询，确保“可读行”不是只有 Arrow schema 表面成立。
- `registryWithNoActiveGeneration`：纯全文增写前须先持久降级状态，崩溃可损失加速但不能留下漏行的活动向量代。（原文：Canonical text can outgrow every existing vector generation when an import falls back to FTS-only. Persist this conservative transition before any canonical write: a crash may lose vector acceleration, but never exposes an active generation that omits newly committed canonical rows.）
- 仅在表已写入、可重新打开且完整性已验证后切换 active 指针。
- `getCanonicalChunksForEmbeddingRebuild`：先从规范文本取一行做真实服务商探测，再决定可写入的向量代。（原文：Return canonical text without selecting an embedding generation. The knowledge-base layer uses one of these rows as an actual-provider probe before deciding which generation may receive a write.）
- 发服务商请求前只读校验已存元数据，不能顺带推断或登记历史空间。（原文：Validate persisted metadata before the caller makes any provider request. This is intentionally read-only and does not infer/register legacy state.）
- `planEmbeddingRebuild`：重建规划必须基于实际响应维数，只读探测或规划失败不得改变任何注册表或向量表。（原文：Plan an explicit rebuild only after a real response established the actual vector dimension. This is read-only: invalid probes and failed planning leave the existing registry and every vector table untouched.）
- `registry`：重建探测失败不得给旧表创建注册表，仅在验证后成功切换时才持久登记。（原文：Unlike ordinary reads, a failed probe/planning pass must not create a registry for a legacy table. A registry is persisted only with a verified, successful switch below.）
- 不原地修补缺行或维数冲突的代，隔离建表使旧活动代可继续查询。（原文：An incomplete or dimension-incompatible generation is never amended in place by this flow. A separate table lets the prior active generation continue serving queries until every canonical row is verified.）
- `activatePlannedEmbeddingSpace`：激活既有完整代前须重验其表并原子改指针，失败时保留原活动代。（原文：Atomically select a previously complete generation. It re-verifies the table before changing the registry, so a failed activation cannot demote an old active generation.）
- `rebuildPlannedEmbeddingSpace`：从完整冻结分块重建，新表失败即清除，通过完整性及查询验证后才更新原注册表。（原文：Build a fresh generation from a full, frozen canonical snapshot. Every validation happens before creating the new table; after creation the table is removed on every unsuccessful path. The prior registry is only written after the new generation has passed completeness and query probes.）
- `existing`：并发重建已完成时重新规划，未完成的代保持隔离，不能顺便追加或修改。（原文：A concurrent completed rebuild should be observed and replanned rather than appended to. An incomplete generation is intentionally left alone; this operation creates another isolated table instead of mutating it.）
- 先追加。若后续 canonical/vector/catalog 任一步失败，旧同名文档仍然存在， 回滚也只会删除本次 docId。
- `chunkId`：以本次生成的 chunk id 精确删除，避免触碰同一 docId 的历史数据。
- `addChunks`：写入文档块到 LanceDB。 文本先后均可独立检索；带向量时仅写入匹配的版本化嵌入空间。
- 普通导入不能把新模型当作“顺手重建”。存在任何已知空间，或已有仅全文 文本但尚未显式回填时，调用方必须进入明确的 rebuild/backfill 流程。
- 写文档或规范文本前先调整活动指针，失败也不恢复可能漏行的旧指针，全文仍为权威。（原文：This must precede document/canonical writes. Do not restore the old active pointer on a later write failure: it may no longer cover a committed canonical row, whereas FTS remains authoritative and safe.）
- 新文档已持久后不能因旧文档部分清理失败而撤销，以免丢掉唯一完整副本。（原文：The new document is durable. A partial old-document cleanup must not roll it back and leave the user with no complete copy.）
- `replaceDocumentChunks`：重建索引必须保留原文档身份，确保章节 outbox 引用持续有效。（原文：Reindex the existing identity so chapter outbox references remain valid.）
- `removeDocument`：删除文档及其在所有嵌入空间中的块，不删除任何表。
- `remainingTableNames`：LanceDB 不能跨代原子删除，须证明已登记及孤立代都无残行才确认幂等结果。（原文：LanceDB cannot atomically delete across physical generations. A retry is safe only after proving that every registered and orphan generation has reached the same zero-row postcondition.）
- `clearAll`：清空整个项目知识库。该函数是用户明确触发的清空操作，因而会删除所有代际。
- `search`：统一检索入口 — 仅对当前 active 且身份匹配的空间使用向量，其他情况安全降级 FTS。
- 文件名只是标签，不当路径校验；只拒绝绝对路径，免得带出本机目录。
- `complete`：回填中的 building 代可有有限前缀，活动及非活动登记均代表完成，未登记行视为崩溃残留。（原文：A building generation is intentionally allowed to contain a bounded prefix while backfill is running. Active/inactive registry entries are durable completion markers; unregistered rows are crash residue.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/stage/knowledge/use-knowledge-base.ts`

- `useKnowledgeIndex`：检索索引的状态与检查重建，放在设置的检索模型页； 状态检查只读本地数据，重建会按当前检索模型补全或重建。
