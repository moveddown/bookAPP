# Program v3 的共享契约与分阶段接入

阅读边界：本文的“尚未接入/尚未安装”及依赖 SHA 是 S01 决策时的实现快照，不是当前进度。领域边界继续有效；全部现行适用关系见[Spec 索引](../research/novel-quality-modernization/current-spec-index.md)。原 80 次实验硬帽已由 [ADR 0019](0019-remove-real-call-hard-cap.md)取消，计划分配和逐请求记账保留；下文末尾的历史预算声明不再拥有当前执行上限。

2026-09-24 部分取代：[ADR 0020](0020-legacy-project-copy-import.md) 将旧项目兼容改为新目录完整副本导入；下文 project-storage 的源侧 journal/原地隔离要求不再用于该路径，其余领域与 C17 边界保留。

状态：S01领域类型与纯拒绝检查；尚未接入生产运行。依赖S00 `657ce4aa5f2e13dda4be222e256cd3faaecc9559`，S00测试入口集成 `b90b91961bd301e271f8198280c7494f6534186c`。本ADR扩充0017，不废除定稿/outbox、项目租约、Writing Skill与剧情树边界。新类型不创建数据库、IPC、网络、后台工作或第二事实源。

`generation-contract`只描述根作者动作、Run、物理attempt/reservation与可见Artifact。生产main创建根ID，项目/操作/nonce/冻结输入形成幂等键；子调用与恢复继承根。reserve、dispatch-marked必须分别先持久再执行；unknown不释放，不自动重发；用量缺失按预留，实耗超估如实保留且停止后续。产品token/时间根账由S05/S07在同一事务实现，纯检查函数自身没有并发或持久保证。provider reasoning included/separate/unknown明确列出，未能约束总开销不得自动链式重试。

`source-ref`的span为UTF-16 code unit，hash为未改写UTF-8字节。原稿不做Unicode/换行规范化。候选必须保存且为当前draft，只能作者选择或本批直接前驱；partial/recovery/conflict/stale/replaced不得自动供上下文。ContextSnapshot只引用现有事实，不建可写事实库。C02快照检查校验原文hash、epoch/attempt/root、CAS revision和前缀；异步hash检查仅作写前预检，S05仍须在实际提交事务内重查epoch/revision并以持久收据ack，不能把预检通过当已保存。

`character-identity`复用现有CharacterStateFieldProvenance、CharacterStateTextField与FinalizedSourceIdentity；稳定characterId新增为接入DTO，尚未替换生产name-only引用。scope精确别名候选只能得到resolved/ambiguous/unresolved，不用相似度或first-match。C16纯决策必须由S09B在现有同步事务内，重新读取字段revision/hash/provenance、项目epoch与权威定稿，并重新计算提交值hash后调用；传入自报hash不是授权。derived缺sourceOrder或顺序不可信必须source-conflict；旧章迟到、同章旧版本、并发作者编辑拒绝，空legacy字段可非冲突转derived，author/非空legacy保全并提议。拒绝去重只限角色/字段/源hash/值hash。函数不分配ID、不自动批准，不新增提取请求。

`review-cycle`区分生成、合并、resolved/unknown/unresolved/author-waived。finding锚点绑定sourceHash、合法UTF16 span、occurrence、excerptHash、类别、稳定目标；实际唯一定位与excerpt回读归S11。no-op或无关hunk维持unresolved；复核必须绑定合并稿和finding集合，最多一次。纯函数消费主进程已核验的证据，不能接受模型自行宣称uniqueAnchor/authorWaived为作者授权。

`project-storage`固定M00–M05业务ID，数字版本只由唯一migration registry拥有。journal留在项目 `.ai-novel-migration/journal.json`，不随`.vela`隔离移动。全局legacy source/canonical target/userData分离，main先完成全局迁移和skin读取发mainReady，F01再hydrate renderer appearance。renderer单writer只持久shellPreference、颜色/字体/缩放；main SkinService独占背景。发布默认不是作者偏好，也不虚构跨进程原子快照。路径证明必须由main进行真实realpath/能力/reparse验证；本类型没有文件授权能力。

C17只转移可读authority，不转移执行权限。B01新projectId/epoch，领域ID、作者原文、权威定稿及有来源的derived保留；TransferReadableAuthority须源当前唯一且恢复文本hash相符，derived不升author。旧候选、outbox/import运行、未知dispatch都是nonReplayable历史，启动不得重放或释放旧预算。新ContextSnapshot重建，显式采用另走新lineage/root。排除秘密/机器路径的旧收据只能带redactedProjection及其hash，不能夹带原秘密digest；这里没有通用序列化器或允许任意字段的生产归档器，B01消费签署allowlist。

迁移数值与安装状态、portable字段签署参见S01 migration owner交付。M00–M05尚未安装的业务迁移不可用占位函数前进版本。schema verified不等于已fence或开放业务；未知高版本、未知来源fingerprint/字段、未证明平台flush/rename时拒绝。Windows/macOS物理持久与旧版重开仍归S04/S14C实测。

接线请求与唯一owner见[模块登记](0018-module-ownership.md)。本片通过只证明类型可编译和合成拒绝路径，生产持久/真实模型/桌面/升级/完整项目恢复均未获资格；原80次实验帽及post-UI预留保持S00协议。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/migrations/__tests__/runner.test.ts`

- `migrationRegistry`：夹具刻意使用空注册表，生产必须使用已安装的桌面迁移表。（原文：Deliberately empty fixture registry; production uses getDesktopMigrationRegistry().）
- 测试签名固定在历史 M00 结构，不能随当前桌面迁移版本变化。（原文：This signature is deliberately the frozen M00 domain, not the latest installed lane.）

### `electron/migrations/desktop-registry.ts`

- `getDesktopMigrationRegistry`：桌面迁移目录只从空内存库和受控 DDL 生成，未覆盖的历史结构须单独验证。（原文：Single installed desktop lane. Its source catalog is generated solely from the checked-in baseline DDL in an empty in-memory DB, never from author files. S04 recognizes the current baseline with/without the two legacy lazy tables. Historical binaries and other schema variants require their own qualification.）

### `electron/migrations/m00-baseline.ts`

- `createM00Migration`：M00 只占业务迁移位置，DDL 由中央数据库模块统一提供。（原文：Central database owner supplies the single baseline schema implementation. This slice owns only the M00 business slot, never a second copy of its DDL.）

### `electron/migrations/m01-generation-runs.ts`

- `M01_GENERATION_SQL`：M01 仅经桌面注册表安装，仓储不得执行建表语句。（原文：M01 is installed only by the desktop registry; repositories never execute DDL.）

### `electron/migrations/registry.ts`

- `MIGRATION_LANE`：桌面迁移版本 0 表示未编号的旧库，不能视为已知结构。（原文：The desktop-only schema lane. Version 0 is unversioned legacy, not a known schema.）
- `SchemaReader`：适配器只收已授权的独占暂存库，只读方法不得建文件、取租约、隔离会话或调用仓储。（原文：This adapter is supplied for an already authorized, exclusive staging DB by S04. Read methods must not create files, take leases, fence sessions or run repositories.）
- 迁移步骤的业务变更及 user_version 必须在同一事务提交或回滚。（原文：All changes, including PRAGMA user_version, commit together or roll back on throw.）
- `verify`：领域校验只读，失败须回滚该步改动和版本。（原文：Read-only domain invariants; failure rolls back this step and its version.）
- `fingerprint`：结构指纹不得包含用户数据、路径、密钥引用或凭据哈希。（原文：Safe structural digest only, never user data, paths, secretRef or credential hashes.）
- `createMigrationRegistry`：业务步骤和已验证结构只能由中央集成入口注册。（原文：Only the central integration owner installs the business functions and proven schemas.）
- 桌面生产步骤统一在 desktop-registry 安装，空测试表复用工厂且不能形成第二条运行路径。（原文：Installed business steps live exclusively in desktop-registry.ts. Tests can construct an empty registry with the same factory without a second runtime lane.）

### `electron/migrations/runner.ts`

- `probeSchema`：结构探测只读，已知版本号本身不能授权写入。（原文：Read-only probe. A familiar version number alone never authorizes writes.）
- 仅 runner 可推进 user_version，业务步骤不能跳过版本。（原文：The runner alone owns version advancement; business functions cannot skip the lane.）

### `electron/repositories/review-cycle-repository.ts`

- 恢复会换新 projectId，以此认出恢复前的循环（ADR-0018 C17）。

### `electron/services/portable-current-authority.ts`

- `readPortableCurrentAuthority`：转移凭据只证明可读回执身份，不转移源正文或原运行的执行权限。（原文：Returns only receipt identity; it never grants old execution authority or source prose.）

### `electron/services/portable-project-assets.ts`

- `createPortableProjectAssetProvider`：生产资产提供方按规范原件白名单及严格文本投影选择导出内容。（原文：Production provider for the canonical raw allowlist plus a strict canonical-text projection.）

### `electron/services/portable-project-format.ts`

- `getPortableFieldPolicy`：未知字段必须拒绝，调用方按登记的校验器和消费者处理，不能透传不透明 JSON。（原文：Unknown fields fail closed. Callers must obey the returned validator/consumer instead of copying opaque JSON.）

### `electron/services/portable-runtime-freeze.ts`

- `readPortableRuntimeFreeze`：项目边界读取便携冻结标记，缺少标记表示普通项目。（原文：Reads the portable history sidecar at the project trust boundary. No marker means a normal project.）

### `electron/services/project-archive-service.ts`

- `sanitizePortableDatabase`：Shared C17 copy-only history projection. Call only on an isolated target staging DB. omitReviewCycles：导出时验不过的审修循环。按根处理，与审修循环的校验同一单位：这些循环所在的根下的全部循环，投影前连同意见与合并快照从副本里删掉； 最后的校验仍从严，证明存档里没有坏循环。删掉以后根仍过不了投影，就带着这个根的定位报 MIGRATION_VERIFICATION_FAILED（指不出章节时定位不带章节）；其他失败原样抛出。 返回的 omittedReviewCycles 每个删掉的根一项，一根下有多条循环时不带章节。 verifiedSchema：调用方已对字节相同的库跑过 assertPortableExportSource 时传它的结果，这里不再重验。

### `electron/services/sqlite-project-migration.ts`

- `upgradeProjectSqlite`：规范库升级先验证清单并排除业务写者，探测不打开源库，迁移事务由唯一通道管理。（原文：Canonical-only upgrade seam. Caller validates its manifest and excludes business writers first. Probe never opens the source; the single lane owns the transaction.）

### `electron/vector-store.ts`

- `parsePortableKnowledgeSnapshot`：便携知识库只接受不可执行的文本投影，拒收路径、向量及嵌入身份。（原文：Strict non-executable projection: paths, vectors and embedding identities are not accepted.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/__tests__/chapter-materials.test.ts`

- `assemble`：S10B-1a：该接缝现在需要项目身份并额外返回差异清单，测试里用固定身份。
- `finalizedBlock`：定稿来源在提示词里的那一块（标题 + 摘取出的段落）。
- `expectReceiptSelfConsistent`：收据在装配层就必须自洽。规则与主进程 `freezeMaterialDecision` 同源：同一身份 （sourceId + revision + contentHash）不得既入选又被省略（定位类原因除外）、省略事件唯一、 必需覆盖按内容哈希闭合。
- 定位状态是内部决策信息：标题里不再出现，但已消费来源仍记录 stale。
- S10B-2：审稿/修稿入口与写稿路径共用同一条准入。这些断言钉住的是**共享语义**， 不是「各自能跑」：成员判定、失败码、固定内容哈希与项目会话校验都走同一个合同。
- `admission`：合同的 included 顺序是「必需优先 + 相关度 + 规范全序」，那是写稿路径的渲染顺序。 审/修入口只按身份判定成员：这里传入逆序，admitted 必须保持逆序，不能重排历史。
- `staleLease`：冻结材料身份是会话无关的（不含 epoch）；活跃租约由 selectReviewRevisionMaterials 按 **当前会话**补上。于是重开项目（租约必然改变）后同一份材料仍然合法：一条遗留的陈旧 租约字段不再把材料误判成 `invalid-source-ref`（这正是 s10b-2 回归）。
- `error`：必需锚点缺身份（主进程没给出）时按 `invalid-source-ref` 处理并整体失败， 绝不退回「静默省略必需材料」。
- S10B 步骤 3：准入裁决的**脱敏收据**。 收据是「本次到底放行了什么、排除了什么、必需覆盖是否完整、容量怎么判的」的唯一持久 记录。它必须只含编号、id、原因码与内容哈希——正文、作者文字、路径、凭据一律不进。 这些用例把收据的内容、顺序与脱敏性质钉死。
- 收据是来源级记录，按 (sourceId, revision, contentHash) 的码元全序排列。
- 哈希与字节数逐条来自**真正纳入的那份材料**，不是另算一遍。
- 来源级记录：同一份不可变来源在收据里只出现一次。
- 这里只做生产者格式回归；真正的脱敏边界来自 main 对 sourceId/枚举闭集的逐字段校验， 不能把“看起来像 ASCII”的正则当成隐私证明。
- 容量冲突在装配处就显式失败，根本没有运行被开出——不允许拿半份裁决冒充收据。

### `src/services/workflows/__tests__/context-entry-parity.test.ts`

- 定位失败只说明索引失效，原文仍可从同一可读来源回读。
- 族局部规则只是不重复发送已经发过的字节，不是一条准入裁决，因此不记省略。
- `PARITY_IDENTITY`：S10B-2 三类入口（写 / 审 / 修）的共享准入。 这三个入口的材料装配各写各的（来源族群与渲染措辞本来就不同），但**准入语义只有一套**： 三者最终都调用同一个 `selectChapterSources`，固定内容哈希与必需覆盖规则一致； 写稿保留局部材料额度，审修的完整请求容量由主进程裁决。这个套件驱动三个入口真实的装配缝， 断言的是共享规则本身，而不是「各自能跑」。
- `SOURCE_CHAPTER`：当前章；前一章（= 本字段 - 1）的定稿是审/修入口的必需锚点。
- `omissionReasons`：省略原因（合同词汇）。
- `failure`：显式失败时的稳定码与合同裁决；未失败为 null。
- `runFrozenEntry`：审/修共用同一条装配路径：冻结上下文 -> 本入口材料 -> 共享准入。
- `optionalOmissions`：写稿路径从不构造这类候选（它的来源族群全是主进程/作者自选），所以未知来源只在 冻结身份进入的审/修路径上可达；两者必须给出**完全相同**的裁决。 会话租约**不**冻进材料身份：活跃租约由 `selectReviewRevisionMaterials` 按当前会话 补上，因此一条遗留的陈旧租约字段不会让同一项目的材料在重开后假失败 （这正是 s10b-2 回归：epoch 曾是材料身份的一部分）。
- 陈旧租约被忽略：准入用的是当前会话的租约，材料照常纳入。

### `src/services/workflows/__tests__/context-snapshot.test.ts`

- 纳入顺序必须稳定，否则重放会漂移；省略项也要随快照一起解释。

### `src/services/workflows/__tests__/fixtures/s10a-chapter-sources.fixture.ts`

- `savedDraft`：已保存且在冻结 lineage 内的候选；是否入选完全由准入决定。
- 第二个定位索引指向同一份不可变内容，用来验证重复材料只进一次。
- 同章两稿：作者显式选中的当前草稿可以进入，另一稿不可以。
- 同一冻结 lineage、被采纳为前一章直接前驱的候选是唯一合法的未定稿材料。
- 已被替换的来源不能按相关性混入。
- 未来秘密：来源未知，不洗白、也不提前进入本章。
- 超容量长设定：必需材料，装不下时只能显式失败。

### `src/services/workflows/__tests__/source-selection.property.test.ts`

- 失败决策绝不能自称覆盖完整，反之亦然。这条在两边都会真正触发。
- `candidate`：ready 意味着每个必需来源的内容都真的进了上下文。
- 失败时必须说清缺口：要么给出无法继续的来源，要么列出未覆盖的必需范围。
- 来源本身不可用的候选必须留下可解释的拒绝记录；前缀规则先于来源真实性判定， 所以剧情树按剧情树记录，其余未知来源按 unknown 记录。
- 只可定位的来源不能把自己的陈述送进正文；stale 定位同理，只能回读原文。
- `ids`：同一份不可变内容只能有一个来源贡献材料；同一个来源拆成多段是允许的。
- 只守一条不变量：阻断原因必须来自候选真正受阻的那条记录，而不是信息性省略。 record/block 一旦被后来的改动用错，单元与其余属性测试都抓不到，只有这条能。
- 这条 stale 定位始终带可回读原文，因此它永远是可用的：只可能是装不下。

### `src/services/workflows/__tests__/source-selection.test.ts`

- `candidatesOf`：事实必须绑定到来源本身，不能绑定到数组下标，否则换序就等于换了材料。
- 同一组输入换序必须得到同一个结果，且顺序是码元升序。
- 记录触发条件：localeCompare 会把这两个不同字符串判成相等，因而它不是全序。
- `a`：同 ID、同内容哈希，只差 locatorOnly：比较器若只看前几个字段就会退回输入顺序， 这条曾经能让决策在 ready 与 capacity-conflict 之间翻转。
- `c`：同 ID、同内容，只差 revision：revision 参与快照哈希，因此也必须是排序键。
- `coverer`：需求顺序不应决定结果：必需来源自己产不出材料，但同内容的可选来源进得来。
- `split`：真正阻断的是「装不下」那个候选，不是同 ID 的另一个 revision，所以应当可拆分。
- `rejected`：同一条源修订被引用了两次，一条来源未知、一条来源正常。前者先被前置规则拒绝， 后者进入容量判定；阻断原因必须取自前者自己，而不是后者。
- `split`：该来源本身可用（能回读原文），只是装不下：应当可拆分，不是「来源不可用」的硬冲突。

### `src/services/workflows/chapter-materials.ts`

- `reason`：`evidence-not-locatable` / `source-invalid` / `no-relevant-passage` 由材料摘取给出， `budget` / `duplicate-content` 由选择契约的容量与内容唯一性结算给出。
- `SELECTION_OMISSION_REASON`：合同省略原因 -> 装配层省略原因。 装配层的联合体比合同窄，这里做一次有损投影：写稿路径上可达的只有 `budget` 与 `duplicate-content`（其余原因需要 provenance=unknown、`plot-tree:` 前缀、locatorOnly 或候选准入字段，而本函数从不构造这类候选），它们一律归为 `source-invalid`——都表示 「这条来源不可用」。
- `ChapterMaterialAssembly`：S10B-1b：选择契约是提示词材料的唯一权威。渲染、省略清单与依赖清单全部由 `selectChapterSources` 的一次裁决推出；传统遍历已经删除，不再存在第二条准入路径。
- `decision`：脱敏准入收据：随主进程冻结上下文一起持久化，并被恢复指纹绑定。
- `buildMaterialDecisionReceipt`：材料准入裁决 -> 脱敏收据（S10B 步骤 3）。 收据只承载**可核对的编号**：来源 id、修订、已渲染材料的内容哈希、类别、是否必需、 UTF-8 字节数、省略原因码、必需覆盖计数与容量裁决。正文、作者文字、路径与凭据一律 不进收据——「收据记明确认了什么」与「公开日志不放正文」是同一件事的两面。 只有 `ready` 裁决才配得上收据：容量冲突与拆分在调用方就已显式失败，根本不会开出 运行，也就不存在可绑定的指纹。这里因此对非 `ready` 输入直接抛错，绝不用半份裁决 冒充收据。 同一来源可能拆成多个片段进入材料（stale 定位回读、多段证据窗口），这里按 `(sourceId, revision, contentHash)` 合并为一个来源条目并累加字节数，使收据记录的是 **来源级**准入，而不是渲染分块。排序用码元比较的稳定全序，不依赖 locale。
- `compareCodeUnit`：码元比较：与选择契约同一套全序，避免排序依赖 ICU/locale。
- `REQUIRED_SOURCE_ID`：`SourceRef.sourceId` 里的家族前缀；渲染与省略清单都按它归类。
- ---- 审稿/修稿入口的准入层（S10B-2）---- 写稿路径在 `assembleChapterMaterials` 里把「渲染」和「准入」合在一个函数里，因为材料文本 本身由它生成。审/修入口的材料文本由各自命令按**原有措辞**渲染好后传入，所以这里只做准入。 成员判定的语义与写稿路径完全一致：同一份不可变内容只进一次、未知来源不得进入、 来源与覆盖仍由同一个 selectChapterSources 校验；审修的完整请求容量由 main 准入。
- `ReviewRevisionMaterial`：审稿/修稿入口的一条材料：主进程捕获的身份 + 该入口自己的渲染文本。
- `identity`：主进程捕获的不可变来源身份；渲染层不得自行编造来源。
- `required`：必需材料装不下时整轮显式失败，绝不静默丢弃。
- `admitted`：准入的材料，**保持调用方传入顺序**。 顺序是刻意的：合同的 `included` 按「必需优先 + 相关度 + 规范全序」排列，那是写稿路径 的渲染顺序。审/修入口不得因此重排历史（重排会改提示词），所以这里只按身份判定成员， 再由调用方按原有顺序渲染——准入没有真正改变集合时，提示词逐字节与接入前相同。
- `materialIdentityKey`：材料身份键：只取合同判定「同一份不可变内容」的字段，不含渲染文本。
- `unknownReviewMaterialIdentity`：没有主进程身份的历史材料一律按 `unknown` 来源对待：合同会以 `invalid-source-ref` / `unknown-provenance` 排除它，必需项因此显式失败。绝不用渲染层自己编的来源顶替。 这里只给出会话无关的最小身份；活跃租约由 `selectReviewRevisionMaterials` 按当前会话补上。
- `finalizedPassages`：定稿来源在本章的材料文本。摘取逻辑只有这一处：两套各自实现一份就会变成两个事实来源。
- `recovered`：定位过期只表示索引失败，从同一可读来源按确定性词匹配取回原文，不注入旧陈述。（原文：A stale locator is only an index failure. Recover nearby immutable prose from the same readable source with the existing deterministic term matcher, while never injecting the old statement itself.）
- `candidatePassages`：未定稿候选在本章的材料文本；同上，只有一处计算。
- `MaterialFamily`：每条候选在渲染与账目上额外需要的信息，只能由本函数的构造过程给出。
- 没有材料文本的来源贡献不了任何东西；如果给它建候选，只会在省略清单里 冒出一个成本为 0 的假纳入。
- stale 定位只说明索引失效：回读到的原文照常计入材料，过时陈述本身从不进入提示词。 定位状态只留在 consumedFinalizedSources / 决策里，不再印进模型可见的标题。
- `source`：---- 定稿来源 ---- 摘取顺序仍是新章在前，这样摘取层的省略清单保持稳定；**渲染顺序由合同决定**。
- `requiredBlock`：渲染：块头沿用各族原有的模板（在构造候选时就已经套好，这里不做二次改写）， 顺序就是合同的顺序——必需材料在前，其后按相关度与规范全序。 必需材料按**内容哈希**结算覆盖，`ready` 意味着该哈希已被某条 included 材料覆盖， 所以这里按哈希取回的就是实际进入提示词的那一份（同内容被兄弟来源满足时也一样）。
- `describeSelectionOmission`：合同的省略是全域的，这里只投影回装配层的族（并在必要时带上章号）。 `author:required` 的省略只出现在容量/拆分决策里，那时调用方已经抛错，不会走到这里。

### `src/services/workflows/commands/__tests__/generate-draft.command.test.ts`

- `observedTask`：S10B 步骤 3：写稿路径的材料准入先于运行开启，所以本次准入的脱敏收据随 selection 一起交给主进程去冻进 sourceManifest 并被恢复指纹绑定。
- 收据记的来源就是提示词里真正出现的那几份材料。
- `serialized`：脱敏：收据只是编号、原因码与数字，没有任何材料正文。
- `actual`：命令层不信任装配层的保证：来源存在不等于模型收到了它。这里让装配「意外」漏掉定稿块。

### `src/services/workflows/commands/__tests__/refine-draft.command.test.ts`

- `completeWithLease`：前一章的定稿是审稿的连续性锚点：装不下就显式失败，绝不静默省略必需事实、也不截断。

### `src/services/workflows/commands/generate-draft.command.ts`

- `selectedCandidateDrafts`：批量选择须指向确切的已保存草稿版本，这些草稿不能推定为定稿历史。（原文：Exact saved draft versions selected by this batch; never inferred as finalized history.）
- S10B 步骤 3：本次准入的脱敏收据随冻结上下文一起进主进程，并被恢复指纹绑定。

### `src/services/workflows/commands/refine-draft.command.ts`

- `historySummary`：只渲染已获准入的整份材料，不能截短被冻结的来源文本。（原文：Render only admitted materials; the frozen source text is never truncated.）

### `src/services/workflows/commands/review-chapter.command.ts`

- `render`：与写稿路径同一套准入：材料成员由合同判定，绝不按「最近/相关」自行拼凑。
- 必需材料装不下：显式失败，绝不静默省略必需事实。

### `src/services/workflows/context-snapshot.ts`

- `CONTEXT_ESTIMATOR_VERSION`：估计器版本随快照冻结；单位是包含材料的 UTF-8 字节数。
- `compareCodeUnit`：码元比较：不用 localeCompare，避免排序依赖 ICU/locale 或把不同字符串判成相等。
- `SLOT_BY_CATEGORY`：S01 的槽位只有三种，比类别粗，所以类别另写在 reason 前缀里（`<category>: ...`）， 下游必须按 reason 前缀取类别，slot 只作粗归类。 `derived-locator` 映射成 `finalized-fact`：stale 定位唯一能进入 included 的东西 是从同一可读定稿回读到的原文，那已是定稿事实，不是「未确认衔接」。 `future-plan` 与 `reference` 只作规划性约束，不构成事实。
- `buildChapterContextSnapshot`：冻结选择结果 -> 可重放快照。 指纹覆盖真正进入上下文的内容与完整的省略裁决，所以「同一 ref、不同正文」或 「同一来源集、不同省略」都不会撞成同一个 id。会话 epoch 只记不哈希：同一章 跨会话重放得到同一个快照 id。 边界：S01 的 `ContextSnapshot` 是被冻结的共享 DTO，只承载投影结果。必需的 coverage、decision 以及候选 state/lineage 留在调用方的 `SourceSelection` 上， 由 S10B 的 receipt 与快照一起持久化，本函数不扩展共享类型。 本函数不读数据库、不写文件、不发请求。

### `src/services/workflows/source-selection.ts`

- `MaterialCategory`：材料类别按来源性质区分，不建立第二份可写事实库。
- `required`：必需材料装不下时返回容量冲突，绝不静默裁掉。
- `locatorOnly`：只可用于定位并回读原文，其陈述本身不得进入正文材料。
- `staleLocator`：该来源的定位索引已过期（stale 摘要）。
- `recoveredProse`：从同一可读来源回读到的不可变原文；stale 定位的唯一合法替代。
- `candidate`：未定稿候选材料；只有通过准入的白名单项才可能入选。
- `UNUSABLE_SOURCE_REASONS`：这些原因说明来源本身不可用，不是容量问题：再拆小范围也解决不了。
- `SourceSelection`：`remainingRequired` 与 `blockingSourceId` 都是 `sourceId`，同一条源修订被引用 多次时并不唯一。需要精确定位到某一版时，必须与 `omissions`（带 reason / category / required）配合读取；本契约不为此把 payload 换成不可读的身份串。
- `unitOf`：估计单位固定为 UTF-8 字节；位置单位仍是编辑器的 UTF-16 code unit，本片不产生 span。
- `compareCodeUnit`：码元比较。不用 localeCompare：它依赖 ICU/locale（同一组中文 ID 在 zh-CN 与 en-US 下顺序不同），并且会把 collation 等价的字符串判成相等，因而不是全序， 会让排序结果继承输入顺序。
- `canonicalCandidate`：候选的规范序列化。比较器必须对**整条记录**构成全序，否则只在前几个字段上 相等的两条记录会退回输入顺序，进而让选择结果甚至决策依赖调用方传参顺序。 这里把每个决策相关字段都写进固定顺序的数组，比较这个字符串即可。
- `sourceIdentity`：不可变源身份。同一条源修订被引用两次属于矛盾输入（同一份内容不可能既是 author 又是 unknown，也不可能同时必需与可选），必须先拒绝，否则后续的 覆盖与排序判断都得依赖「谁先被处理」。
- `selectChapterSources`：纯选择接缝：先证明哪些资料可以进入本章，再由调用方接模型。 它不读数据库、不写文件、不发请求；相同输入（含调用方传参顺序）产生相同选择。 必需覆盖按**内容**判定并在选择结束后统一结算，不在循环里提前失败：否则 「必需但自身不产材料的来源」能否被同内容的兄弟来源满足，就取决于谁先被 处理，而不是事实本身。
- `requiredContent`：必需覆盖按内容统计，重复来源既不会重复进入上下文，也不会让覆盖看起来缺失。
- `reasonByCandidate`：阻断原因按**候选对象**记录，而不是按 sourceId 或源身份：同一 sourceId 可以 合法地出现在不同 revision 上，而同身份的两条候选也可能一条被接受、一条被 前置规则拒绝，任何字符串键都会让后写覆盖先写、把原因归给另一个候选。
- `markBlock`：省略清单记录所有被排除的材料；阻断原因只记录阻止它进入的那一条。 stale 定位的陈述未被采用是信息性的，来源仍然可用，不能算阻断原因。
- 同一份不可变内容已由别的来源贡献：只记一次重复省略就够， 不再叠加第二条定位省略。
- 只可定位、且没有可回读原文的来源本身不产生材料。它能否被满足由结算阶段 按最终内容判断：同内容的兄弟来源进得来就算满足，否则整体失败。 stale 定位已经记过同一条省略，这里不再重复。
- `reason`：blocking 取自 ordered，是同一个对象引用，因此这里取到的就是它自己的原因。
- 来源本身不可用：拆小范围也解决不了。
