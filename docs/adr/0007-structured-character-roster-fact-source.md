# 结构化角色名单是角色事实源

角色身份、定位、资料与关系只以 SQLite `characters` 中的结构化角色名单为事实源；`characters_arch` 是由角色名单确定性生成的只读角色图谱投影，旧项目的原始 Markdown 另行保留作迁移证据。新生成直接要求版本化结构数据，并在完整校验后用单个事务提交角色名单与角色图谱；正常运行时不再从 Markdown 反向提取角色卡。这样牺牲角色图谱自由编辑和部分排版自由，换取角色卡、角色图谱与工作流成功状态不可分裂，并消除模型排版变化导致角色名单归零的故障类别。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/__tests__/relationship-presentation.test.ts`

- 展示层不自动改写持久化数据；用户主动编辑前保留原有值。

### `src/shared/character-roster.ts`

- `CharacterRole`：结构化角色名单的跨进程契约。 角色的持久化事实仍只存在于 SQLite characters 表；本文件只定义读写 seam 的数据形状，不引入第二份 roster JSON 事实源。
- `characterRosterIdentityKey`：角色名单变更边界共用的规范身份键（原文：Canonical identity key shared by roster mutation boundaries.）
- `CharacterRosterStatus`：面向界面的可执行状态。migrationState 保留持久化来源，status 则把安全 判断收敛为调用方真正需要处理的四种情形。
- `targetCharacterId`：M02 作者编辑需要 ID，target 只是显示快照（原文：Author editing on M02 requires an ID; target remains a display snapshot.）
- `provenance`：来源按字段记录，因为同一个状态对象可同时含作者值与派生值（原文：Field-level because one state object may contain author and derived values.）
- `CharacterRosterEntry`：旧候选里名字仍可读，M02 作者编辑要求稳定 ID（原文：Names remain readable in old candidates; M02 author edits require stable IDs.）
- `characterId`：draft:UUID 是本地作者创建的选择键，从不是持久 ID（原文：draft:<UUID> is a local author creation selection key, never a persisted ID.）
- `legacyRelationshipNotes`：旧 characters.relationships 的自由文本证据。只会由 read 返回，或由 manual_edit 原样回写；模型生成、导入、蓝图同步、章节推进与旧图谱修复 均不可提交此字段。
- `currentDerivedFields`：只读界面视图：由写稿来源投影证明为当前的派生字段，不持久化不提交（原文：Read-only UI view: derived fields proven current by the drafting source projection. Not persisted or committed.）
- `factHash`：覆盖角色资料、结构化关系与 currentState 的完整事实哈希。 身份 schema 项目按稳定 characterId 与关系目标 targetCharacterId 派生， 因此角色改名或同名目标重指向都会改变它；旧项目沿用姓名版本，保持兼容。
- `nameOnlyFactHash`：持久化在 `character_roster_meta.fact_hash` 的姓名版本哈希。 身份 schema 项目升级后公开 `factHash` 会变成 ID 版本，但按姓名写入的历史 收据（例如旧项目导入回执）只能与这个值比较；读取路径不改写它。 已知限制：同名角色之间的**纯 ID 变化**（例如 A→B 重指向同名目标）只体现在 `factHash` 上，不会改变这个值，因此按姓名写入的历史收据看不到它。这是按姓名 记录回执本身的性质，不是本字段的缺陷；重放返回的是当前快照，不是历史事实。 需要区分 ID 版本历史时，应改为按 facts 契约版本记录回执，而不是重定义本字段。
- `legacyMarkdown`：升级前的 characters_arch 原文，仅作迁移证据，绝不反向解析为角色名单。
- `expectedIdentityRevision`：M02 作者编辑边界要求与名单修订号一起提供（原文：Required by the M02 author-edit boundary, alongside roster revision.）
- `renames`：仅 manual_edit 使用；由角色管理的草稿账本明确给出身份映射。
- `stateEffectiveChapter`：仅 manual_edit 使用。
- `revision`：始终等于 snapshot.revision；幂等 replay 返回当前无写入观察，不重放历史 payload。

### `src/shared/generation-owner-contract.ts`

- `characterRosterRevision`：authorInputs 和提示词里的档案读自哪个名册版本；没读到名册时不填。

### `src/shared/ipc-channels.ts`

- `db:character-roster-read`：结构化角色名单的唯一提交 seam。角色条目仍持久化于 characters 表； 返回的快照经过主进程事务内 read-back 验证。

### `src/shared/relationship-presentation.ts`

- `parseStructuredRelationships`：接受旧项目已持久化的结构化关系形状；返回 null 区分无结构的用户笔记与有意为空的结构化关系列表（原文：Accepts the structured relationship shapes already persisted by legacy projects. Returning null distinguishes unstructured user notes from an intentionally empty structured relationship list.）
- `formatRelationshipsForEditor`：为角色编辑器格式化结构化持久数据：自由笔记有意原样不动，语法合法但不认识的 JSON 给修复指引，不向用户暴露存储语法（原文：Formats structured persistence data for the character editor. Free-form notes deliberately stay untouched; syntactically valid but unrecognized JSON receives repair guidance instead of exposing storage syntax to the user.）
- `relationshipStorageFromEditor`：仅当每个非空行都是对已知角色的无歧义关系时才转成图谱可读 JSON，否则保留原文，由名单接缝按旧笔记保存（原文：Converts an editor value to the canonical graph-readable JSON only when every non-empty line is an unambiguous relation to a known character. Otherwise it retains the original text, which the roster seam preserves as legacy notes.）
- `parseRelationshipEdges`：持久 JSON 与旧纯文本笔记的共享图谱解析接缝，调用方可传可见名单防悬空边（原文：Shared graph/parser seam for persisted JSON and existing plain-text notes. Callers may supply the visible roster to prevent dangling graph edges.）

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/__tests__/vela-protocol-character-roster.test.ts`

- 清空创作字段经作者退休路径删除角色卡，不直接写 roster 表或 characters_arch 投影。

### `src/services/character-roster-client.ts`

- `characterRosterEntryFromCard`：Renderer/workflow 侧只负责把现有角色卡形状送入唯一 roster seam；最终 schema、闭包与事务校验都留在主进程 CharacterRosterRepository。

### `src/stores/__tests__/character-project-context.test.ts`

- 断言前提：同一 ID 且规范化字节与已持久化卡片相同，则不再留有脏草稿（原文：Same ID and normalized bytes equal the persisted card; no dirty draft remains.）

### `src/stores/character-rename-ledger.ts`

- `mergeCharacterDraftWithRemote`：角色改名尚未落盘时，base/remote 仍使用旧主键，draft 已使用新主键。 先按改名账本统一身份，再对同一角色执行字段级三方合并。
- `baseById`：现行规则：名称与旧的改名元数据从不建立身份，未绑定的草稿单独保留，稳定 ID 写入器不能保存它们（原文：Names and legacy rename metadata never establish identity. Unbound drafts are retained separately and cannot be saved by the stable-ID writer.）
- `rebuildCharacterRenamesAfterSave`：保存期间允许继续编辑。除了把显式的二次改名接到刚落盘的新主键后，还要从 本次实际落盘的角色与当前草稿中恢复“改回原名”的身份链： A -> B 正在保存时，用户可能把 B 改回 A。此时普通草稿账本会正确认为草稿 回到了旧基线并清空 A -> B；但首个事务成功后，数据库基线已变成 B，所以 后续仍必须记录 B -> A。

### `src/stores/character-store.ts`

- `characterSelectionKey`：现行规则：未绑定草稿的选择键只是本地界面地址，绝不是持久化的角色身份（原文：Unbound draft selection keys are local UI addresses, never persisted character identities.）
- 现行规则：账本在磁盘上是异构的，只经类型化编辑器辅助函数读取请求的项目，其他项目的负载保持不透明并逐字节原样带过（原文：The ledger is heterogeneous on disk. Only the requested project is ever read through the typed editor helpers; foreign payloads stay opaque and are carried through byte-for-byte at the value level.）
- `rosterRevision`：当前角色卡来自的 roster revision；所有保存都必须带回这一乐观并发令牌。
- 现行规则：历史元数据只保留，绝不用作身份（原文：Historical metadata is preserved, never used as identity.）
- 删除同样是完整手工名单保存：由 roster seam 在一次事务中清理关系、 蓝图引用、投影、revision 与 receipt。失败时草稿仍在本地可重试。
- 空名单仍通过既有 roster 原子提交；主进程据此同步删除角色、关系和投影。
- `payload`：角色主键改名、删除、蓝图结构化引用、角色图谱、revision 和 receipt 都由主进程 roster seam 在同一事务内完成。

### `src/stores/project-editor-draft-ledger.ts`

- `mergeObjectDraftWithRemote`：以 base 为共同祖先执行字段级三方合并。 本地实际改过的字段保留 draft；其余字段采用最新 remote。
- `mergeNamedRecordDraftWithRemote`：角色名是现有角色卡的稳定记录键。对每条记录执行三方合并： 本地改/增/删优先，未改记录以及远端新增记录采用最新 remote。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/characters/CharacterProposalSelectionPanel.tsx`

- `CharacterProposalSelectionPanel`：分工：面板只受控展示作者选择，确认归宿主、原子写入归主进程（原文：Controlled author choices; the host owns confirmation, main owns the atomic effect.）

### `src/components/editor/character-extraction-policy.ts`

- `isCharacterExtractionReady`：零条角色只有在当前项目角色数据已成功加载并完成绑定后才代表“真的为空”。 加载中、未绑定或加载失败都不能开放会覆盖角色记录的重新提取操作。

### `src/components/editor/character-roster-repair-controller.ts`

- `CharacterRosterRepairPort`：分工：控制器管请求顺序，hook 提供 React 状态与实时项目会话守卫（原文：Renderer-specific port for the structured roster read / explicit legacy migration seam. The controller owns request ordering; the hook supplies React state and the live project-session guard.）
- `CharacterRosterRepairController`：不变式：名单读取、显式迁移与错误状态在项目会话切换时保持内部一致，且不依赖 React 以便直接测会话竞态（原文：Keeps the roster's read, explicit migration and error state internally consistent across project-session switches. It has no React dependency so the session race boundary remains directly testable.）
- 契约：invalidate 作废全部在途操作，且不触碰已卸载的视图（原文：Invalidate every in-flight operation without mutating an unmounted view.）

### `src/components/editor/character-roster-repair-state.ts`

- `getCharacterRosterRepairPresentation`：将持久化状态翻译为作者能理解的动作。这里不做任何数据访问或自动修复， 组件必须显式调用 migrateLegacyCharacterRoster 才会产生写入。

### `src/components/editor/use-character-roster-repair.ts`

- `settled`：本会话至少读完过一次名单（成功或失败），之前的 snapshot 为空不代表没有名单。
- `useCharacterRosterRepair`：分工：hook 共享只读名单状态与作者显式的旧名单迁移动作，加载视图时从不写入，控制器守完整项目会话身份（原文：Shared renderer hook for the read-only roster status and the author's explicit legacy migration action. The controller guards complete project session identity; it never writes while merely loading a view.）
- `projectId`：原因：只订阅身份字段，配置字段更新才不会重建名单请求或使有效编辑草稿作废（原文：Subscribe only to identity fields so a config-field update does not recreate a roster request or invalidate a valid editor draft.）
- `rosterRevision`：角色名单保存后修订号前进，名单全文投影与名单状态随之重读。修订号从无到有是角色卡首次载入， 首次读取已由上面的 effect 负责，不再多读一次。
- `visibleState`：规则：切换项目会话时从不渲染上一会话的状态，旧控制器由上面 effect 清理时作废（原文：The previous session's state is never rendered during a switch, even in the small interval before the next read resolves. The old controller is invalidated by the effect cleanup above.）

### `src/components/stage/architecture/ArchitectureSection.tsx`

- `RosterNotice`：角色名单需要修复或采用旧角色卡时的提示条，以及保存过的旧修复运行。
- 旧修复运行要查 generation:list（主进程串行处理，运行多时要几十毫秒），等四节读完再挂，不挡在打开架构的路上。

### `src/components/stage/architecture/StageArchitecture.tsx`

- `useCastSummary`：角色名单一节的摘要。角色卡在打开作品后单独载入（角色多时要几百毫秒），载完之前只这一节写「正在读取」，其余三节照常可用。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/migrations/baseline-schema.ts`

- 角色事实继续存放于 characters；这里仅建立 revision、迁移与幂等元数据。 旧角色图谱原文在首次打开时只归档，不自动解析或改写。

### `electron/migrations/m02-character-identity.ts`

- 历史关系字符串不能证明目标身份，即便名字唯一也不能据此绑定。（原文：The old string has no source-bound target authority, even if a name is unique.）
- 迁移事务内核对旧字段并独存原值，以允许日后作者合法编辑。（原文：Check every old field while the migration still owns the transaction. Later verification must allow legitimate author edits, so immutable originals persist separately.）

### `electron/repositories/__tests__/character-roster-identity-fact-hash.property.test.ts`

- `Database`：属性测试：S09C P1 的公开事实哈希必须在「同名角色」和「关系重指向」这类 组合空间里真的可区分。这些正是手工 fixture 最容易漏掉的角落。 每个 run 都要一个干净的物理库，但每次重跑迁移太慢，所以先建一份模板库， 之后每个用例只复制文件 —— 仍然是真实 SQLite，不是内存替身。
- 两次提交的显示名完全一致，只有稳定目标 ID 不同。
- 身份项目里两个契约必须真的不同，否则 P1 的区分没有意义。
- 中途改过一次又改回来：事实相同就必须得到相同的哈希，不能被隐性历史污染。

### `electron/repositories/__tests__/character-roster-identity-fact-hash.test.ts`

- `fixture`：两个同名角色加一个观察者，用来证明公开 factHash 以稳定 ID 而不是显示名取事实。
- `retarget`：观察者指向某个同名目标，显示名在两次提交中完全相同。
- `observer`：两次提交的可见事实在显示名层面完全相同，只有稳定目标 ID 不同。

### `electron/repositories/__tests__/character-roster-repository.test.ts`

- 将元数据刻意置为“待修复”而数据库已有卡，代表损坏/不一致状态。

### `electron/repositories/__tests__/import-global-facts-legacy-receipt.test.ts`

- 身份 schema 项目里两者必须真的不同，否则本文件的区分就没有意义。

### `electron/repositories/blueprint-repository.ts`

- `rosterReceipt`：名单回执只记录哈希与版本，事实表保有权威快照。（原文：Hash/revision evidence only; the authoritative roster snapshot stays in its fact tables.）

### `electron/repositories/character-repository.ts`

- CharacterRepository — 角色卡 (characters 表) currentState 子结构已拍平为 cs_* 前缀列，杜绝 JSON 大字段。

### `electron/repositories/character-roster-repository.ts`

- `requiredTextOrFiniteNumber`：只有领域允许数字标量表达的字段才能走文本或有限数的规范化。（原文：Only fields whose domain explicitly permits numeric scalar expression use this normalizer.）
- `normalizeAuthorRosterEntry`：标量验证可共用，作者提交的关系必须另按稳定身份校验。（原文：Shared scalar validation; the author boundary validates relationships by ID separately.）
- `renderCharacterRosterMarkdown`：只从结构化角色名单生成展示 Markdown。此函数绝不读取或解释旧 Markdown。
- `clearLegacyCharacterArchitecture`：清空故事架构时丢弃升级遗留的角色架构原文，再按当前 ID 事实重建投影。
- `refreshCharacterIdentityProjection`：兼容展示文本只由 ID 事实派生，不能反向写入身份。（原文：Compatibility prose is derived from ID facts and never acts as an identity write source.）
- `identityEntries`：身份 schema 项目额外读取带稳定 ID 的事实，用于公开 DTO 与公开事实哈希。 持久化 meta.fact_hash 仍是姓名版本，ready 校验不受影响。
- `commitCharacterIdentities`：只有主进程审批边界能提供 authorize，旧姓名提交不得进入身份写入入口。（原文：Only the main approval boundary supplies authorize. Legacy name-only commits never reach this API.）
- `prior`：采用生成文字时须逐字段合并来源，未改动的作者字段保留原归属。（原文：Field provenance is merged so adopting generated text never relabels untouched author fields.）
- 通用旧关系解析不能改写不可变定稿快照或版本化提议封装。（原文：Generic legacy resolution cannot mutate immutable finalization snapshots or versioned proposal envelopes.）

### `electron/repositories/character-roster-schema.ts`

- `ensureCharacterRosterSchema`：结构化角色名单只保存并发控制、迁移和投影元数据。 角色条目本身始终留在已有的 characters 表中，避免建立并列 JSON 事实源。
- `initializeCharacterRosterMetadata`：复制后分类已有角色事实，不执行 DDL，也不改写既有名单收据。（原文：Classify copied facts without DDL or rewriting an existing roster receipt.）

### `electron/repositories/project-clear-repository.ts`

- session 是清空角色卡所需的作者身份；角色走与作者删除相同的退休路径，历史身份记录保留。

### `electron/services/__tests__/finalized-character-generation.test.ts`

- 显式确认角色身份不能用历史标签覆盖作者后来改过的名字。（原文：Explicit identity confirmation must not write the historical label back over a later author rename.）

### `electron/services/__tests__/legacy-project-copy-import.test.ts`

- 旧 ready 哈希应通过既有名单提交路径生成，使夹具保留真实来源。（原文：Produce old ready hashes through the existing roster commit path.）

### `electron/services/__tests__/main-generation-owner.test.ts`

- 采用提议会改变名单来源，重放阶段仍须通过写入时效校验。（原文：Adoption changes the roster source; a stage replay must retain its write-currentness gate.）

### `electron/services/character-asset-service.ts`

- 崩溃遗留的资产只登记为可回收孤儿，不在扫描时删除。（原文：Records crash leftovers as recoverable orphans; it never deletes them.）

### `electron/services/character-proposal-service.ts`

- 提议来源与持久封装使用同一 JSON 表示，可选字段的省略方式也要一致。（原文：The source and durable envelope share one JSON representation, including omitted optional fields.）
- 提出它的蓝图或生成来源变了，接受必然失败；这里抛错就不列出。
- 定稿里的历史显示名不能授权覆盖作者后来改过的角色名。（原文：A finalized occurrence carries a historical display label, not permission to rename an existing identity.）
- `findCharacterProposalEvidence`：提议证据必须精确匹配持久来源，不能用最近的同名角色或提议替代。（原文：Find an exact durable source, never a latest-name or latest-proposal fallback.）

### `electron/services/character-roster-author.ts`

- `field`：校验须原样保留未修改的作者字段及留存的旧文本。（原文：Validation must not trim unchanged author fields or rewrite preserved legacy text.）
- `commitAuthorCharacterRoster`：作者提交只接受捕获会话的主进程 IPC，不许可生成或仅凭姓名的提交。（原文：Called only by the captured main project-session author IPC. No generation or name-only admission.）

### `electron/services/finalized-character-generation.ts`

- `batch`：未命名的出现项保留在持久产物内，不能为采用它而编造姓名。（原文：Nameless occurrences remain visible in the durable artifact; never invent a name for adoption.）

### `electron/services/generation-character-proposal-proof.ts`

- `last`：补卡失败后不再有请求，最后那次失败的补卡没有可用输出，它那批人按没补出算。
- `assertDirectoryBlueprintsUnchanged`：只拦列出、检查和接受，不拦登记：作者改过提出它的那章后，提议照样能登记，但不能再接受。

### `electron/services/legacy-roster-source.ts`

- `factsHash`：factsHash 按实际行计算，涵盖退休身份和作者状态，不采用元表的存储哈希。（原文：Actual rows, including retired identities and author state, not stored meta.fact_hash.）
- `receipt`：首次确认和每次持久化重放须返回相同 JSON 表示。（原文：Return the same JSON representation on the first ACK and every persisted replay.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/characters/use-pending-character-proposals.ts`

- `usePendingCharacterProposals`：定稿或导入产生的待处理角色决策：列出、检查、接受、拒绝。
- 名单卡片上可能有未保存的改名和草稿，关系目标只按已保存的角色解析。

### `src/components/dialogs/use-architecture-confirm-form.ts`

- 前置校验 2：如果勾选了角色名单（意味着将重新生成角色卡），则必须确保蓝图为空

### `src/components/editor/ArchFileViewer.tsx`

- `castTextForView`：名单全文由主进程按名单生成，开头的「# 角色图谱」标题是持久投影的一部分（改它会让既有作品的投影校验全部失配）， 只在查看时去掉，标签与视图头已写明「角色名单全文」。
- 旧项目只可显式安全修复；不再从 Markdown 标题/排版提取角色卡。

### `src/components/editor/use-architecture-overview.ts`

- 故事前提、世界观、情节大纲的正式内容；角色名单以角色卡为准，不在这里。

### `src/services/workflows/architecture-workflow.ts`

- `migrateLegacyCharacterRoster`：旧角色名单迁移的显式、安全入口。它会根据持久化状态执行“旧 Markdown 迁移”为结构化名单，或“已有角色卡采用”为只读投影；正常角色架构不会 启动 Markdown 提取。

### `src/services/workflows/blueprint-character-sync.ts`

- `syncBlueprintCharacterCandidates`：角色候选同步必须使用确切的持久蓝图操作，渲染端角色名不构成写名单授权。（原文：Stage the exact durable directory operation. Renderer names never authorize roster writes.）

### `src/services/workflows/chapter-context-readers.ts`

- `unavailable`：名册读不出或来源待修，text 只是一句说明。
- `card`：旧名被另一角色复用时无法判断蓝图指谁，宁可不注入也不注入错的档案或中断写稿。

### `src/services/workflows/character-card-fields.ts`

- `CHARACTER_ARRAY_KEYS`：名单发现与落库规整必须共用同一套角色字段别名。（原文：Canonical aliases shared by roster discovery and persistence normalization.）

### `src/services/workflows/character-card-normalizer.ts`

- `mergeRawCharacterCards`：角色身份以架构为准，模型可补充卡片，不能覆盖显式角色定位或因提前停笔漏掉来源角色。（原文：The architecture is the identity source of truth. A model card may enrich it, but must not replace an explicit architecture role or remove a source character because the local model stopped early.）
- `extractCompleteCharacterCards`：自动提取前须从架构确定应存在的角色，否则部分模型结果可能覆写同名手工卡，不得保存。（原文：This is the persistence boundary for automatic extraction. If the source architecture cannot tell us who must exist, a partial model response is not safe to save because `character-save-all` may overwrite matching manual cards.）
- `parseCharacterProposalCards`：提案解析保留独立来源记录，显示名不构成身份键。（原文：Proposal parsing preserves separate source records. A display name is never an identity key.）

### `src/shared/character-proposal-preview.ts`

- `defaultCharacterProposalSelections`：角色建议只有经过作者显式批准和主进程校验后才能产生写入效果。（原文：Suggestions become effects only after the explicit approval step and main validation.）
- `adoptableRelationships`：按落库后的两端去掉自指和重复：主进程遇到任一条都会拒绝整批。

### `src/services/workflows/character-roster-parser.ts`

- `collectNumberedCharacterBlocks`：`character_dynamics` explicitly permits numbered/list paragraphs such as `1. 姓名/代号：...` under a role section. Treat only those explicit name-field boundaries as cards; free-form prose stays outside the roster.

### `src/services/workflows/commands/architecture.command.ts`

- `MIN_CHARACTER_SLOTS`：不可由设置页模板覆盖的结构契约。用户仍可调整角色创作指导，但角色身份 不再依赖 Markdown 标题或后续第二次模型提取。

### `src/services/workflows/commands/import-inference-contract.ts`

- `people`：导入中每次人物出现都作为独立候选，同一显示名可能指另一人，须完整传到批准边界。（原文：An occurrence is a candidate, not a name-keyed identity. A shared label may refer to another occurrence and must reach the approval boundary intact.）
- `nameOccurrences`：首轮卡片加 otherCharacters 里每个名字出现的次数。同名的人可能还没有卡，自指要按这个数判断。

### `src/services/workflows/commands/planning-material.command.ts`

- `planningMaterialCharacterRecords`：创作资料的每一条提取记录都保留其来源内身份，同名不足以证明是同一人。（原文：Each extraction record keeps its source-local identity; equal names are not evidence of sameness.）

### `src/services/workflows/directory-character-sync-recovery.ts`

- `completed`：同步完成只表示提案已持久暂存，尚未采用进名单；收据由主进程根据操作与提案账本生成。（原文：Completion means the proposal has been durably staged, not adopted into the roster. Main derives the receipt from the operation and proposal ledger.）

### `src/services/workflows/source-selection.ts`

- `characterId`：角色来源身份；未知来源不得被洗成 author。
