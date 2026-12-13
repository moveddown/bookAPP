# 可选材料的额度由模型窗口决定

2026-11-08，#279。本 ADR 补充 ADR-0023，不改它的原文。

## 背景

ADR-0023 取消了发送前按自估 token 拒绝，提示词放不放得下由服务商判定。但写稿和审修仍传 `budgetChars: 8_000`，乘字节系数后得到可选材料的额度。这个数的来历：

- 8a7c1792 把它定为材料总容量。
- 5b5a25dc 降为可选材料额度，取值沿用 DeepSeek V4 Flash 甜点区的经验。
- 成熟项目的必需材料常常已经超过它，知识库片段、活跃线索、较早定稿的证据于是全部被裁，不管模型窗口有多大。

## 决定

1. **窗口只决定放多少可选材料，绝不用于拒绝或失败。** 必需材料一律放，单独超过窗口也照常发出，由服务商按 ADR-0023 判定。作者不填数，也不会见到新的报错。
2. **额度由主进程算。** 可用输入 = 窗口 − 预留输出 − 安全余量（512），下限 0。
   - 窗口按「手填 > 拉取 > 预设 > 默认」取，不明模型默认 32,768。
   - 预留输出取实际发送值，与 ADR-0023 决定 2 同一个三者最小（预设、作者设置、根账单次上限）。
3. **这里的窗口优先级不改执行证据。** `resolveModelExecutionCapabilityEvidence` 是预设压过手填。它的结果进模型收据，恢复时要深比较，还参与输出钳制，改了会让在途运行报 `GENERATION_MODEL_CHANGED`。所以额度单独按决定 2 的顺序取窗口。
4. **换算只有一处：UTF-8 字节 ÷ 3**（`MATERIAL_BYTES_PER_TOKEN`）。不再按写作语言区分系数。
5. **可选材料按相关度放到整条提示词估算到达额度。** 材料以外的部分（模板、作者指令、系统角色）都计入。材料块的分隔符和覆盖缺口说明按每个来源 40 字节预留。首稿的短细纲是后追加的生成内容，按它的目标字数（500）预留。修稿把历史同时填进两个占位符，每条历史按两份计入额度。
6. **知识库片段之间保留快照排名。** 字面命中只决定片段和其他材料怎么穿插，片段彼此的先后归排名，额度不够时先裁排名靠后的。升级前冻结的快照没有排名，仍按字面命中。
7. **额度冻结进 `materialDecision` 收据。** 恢复同一次生成用冻结值，不按当前模型重算，否则提示词哈希和选中的定稿会对不上。审修在选材前才开运行，这时还没有收据，按运行里冻结的模型现算，选材后写进收据。

## 兼容

- 没有 `budget` 字段的旧收据不升版本。恢复时按收据记下的可选内容原样重现，也不按排名重排，代码里不留 8K 常量，收据也不会多出额度字段。
- 便携导出会清空 `materialDecision`（#634），恢复出的副本按没有收据读取，不影响审稿目标。

## 后果

- 默认窗口配很大的 `maxTokens` 时，可用输入可能压到 0，可选材料全不放。这是额度公式的直接结果，不另做兜底。作者填对窗口或调小输出上限即可，自动拉取窗口由后续 PR 处理。
- 字节 ÷ 3 对英文偏保守，英文项目放得比窗口实际能放的少。换算准确性让位于只有一处系数。
- 8 MiB 收据上限不变，各来源自身的条数上限也不在这次范围内。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/generation-owner-contract.ts`

- `MATERIAL_DECISION_RECEIPT_VERSION`：S10B 章节材料准入裁决的脱敏收据。 只允许编号、稳定 id、原因码与内容哈希：没有材料正文、没有作者文字、没有路径、 没有凭据。渲染层是唯一能产生它的人（`buildMaterialDecisionReceipt`），主进程按固定 形状逐字段校验后原样冻进 `RunBinding.sourceManifest`，并把它的哈希折进 `contextSnapshotHash`——恢复因此无法对着**另一份**准入裁决继续。 `contentHash` 是渲染层选择合同冻结的来源内容哈希，与主进程 `sourceRefs` 自己读库得到的 源身份所有权分开：主进程不重算正文，只校验闭集、计数与来源身份后绑定。
- `MATERIAL_DECISION_SOURCE_ID`：v1 只接收当前写/审/修材料装配器能铸造的稳定、非正文来源 ID。
- `MATERIAL_BYTES_PER_TOKEN`：选材按 UTF-8 字节估 token 的唯一系数。实测中文 3.78–4.37 字节/token，取 3 偏保守。
- `MaterialBudget`：本次生成可用的输入 token 及其来历。只决定放多少可选材料，绝不用来拒绝发送（ADR-0026）。
- `MaterialAdmission`：主进程裁决的选材依据。旧收据没有额度，只能照它记下的可选材料原样重现（frozen）。
- `DEFAULT_MATERIAL_ADMISSION`：没有主进程额度可用时的选材依据：窗口按默认值，不预留输出。
- `units`：该来源实际进入材料的 UTF-8 字节数（同一来源的多个片段在此合并）。
- `reason`：`SourceOmissionReason` 的闭合码；调用方已在源头限定取值，这里只放码不放正文。
- `verdict`：只有「必需材料全部纳入」的裁决才会走到生成，因此收据只存在这一种容量裁决。
- `promptHash`：精确初始 user message 的 UTF-8 SHA-256；main 在首个物理请求前复核。
- `capacity`：admittedUnits 只统计被选来源块，不冒充完整 user prompt 的总字节数。
- `budget`：恢复同一次生成时沿用，不按当前模型重算。ADR-0026 之前的收据没有这个字段。
- `MaterialDecisionDraft`：渲染层完成材料选择后、最终 prompt 尚未组装时的内部裁决。
- `materialAdmission`：写稿、审修运行的选材依据；其他运行没有。
- `materialDecision`：S10B 章节材料准入裁决（脱敏收据）。写稿在 begin 时提供；审稿/修稿在运行已开出、 首个物理请求尚未产生时通过受控绑定 IPC 补入。主进程校验后冻进 sourceManifest。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/services/generation-source-binding.ts`

- `editorInlineInputTokens`：开跑时按写正文同一份额度（resolveMaterialBudget）算出的输入额度；重建沿用冻结材料，不用它。
- `continuityInputTokens`：只决定放多少章，绝不用来拒绝发送（ADR-0026）。

### `electron/services/main-generation-owner.ts`

- `materialAdmissionOf`：已绑收据的运行沿用收据；审修在选材之前才开运行，尚无收据时按运行冻结的模型现算。

### `electron/services/main-generation-plan.ts`

- 范围过大时不分配预算也不发送，调用方须在保留必要输入的前提下重建较小范围。（原文：No reservation or dispatch occurs for a larger semantic scope. The caller rebuilds an exact smaller scope, preserving every required input byte.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/__tests__/chapter-materials.test.ts`

- `fit`：只看选材：把整个额度都给材料，不计提示词其余部分。
- `bundle`：决定 1B：必需材料也计入预算，先占容量；可选块只能竞争剩下的部分。
- 结尾不是证据：命中数只来自证据定位。
- `includeEnding`：其它路径不变：includeEnding 缺省/为假时仍只有证据窗口（命中段 ± 1 段）。
- `remainingOptionalRoom`：必需材料块的字节数随作者资料字数线性增长（每个「设」3 字节），据此算出各档的剩余容量。
- 预算只够必需材料：定稿块整体被省略，因此它的段落没有进入提示词， 参考材料族的子串规则也就没有理由跳过这条参考。
- `bundle`：切换权威后不再是「新章优先」：必需材料在最前，其后按相关度、再按 sourceId 的规范全序， 预算也按同一顺序结算。这里没有相关词，所以顺序就是 sourceId 的码元顺序。
- `references`：超预算的可选参考材料被**整条**省略，不是截断。

### `src/services/workflows/__tests__/context-entry-parity.test.ts`

- `input`：必需材料先占预算，其余按相关度与规范全序竞争；过大的可选块被整体省略（不是截断）。
- 必需材料排在最前，其后按相关度与规范全序（同分时按 sourceId 的码元顺序）。
- `input`：参考材料重复了已纳入定稿里的一段：合同的内容哈希判不出来（文本不同、哈希不同）， 参考材料族的局部子串规则仍然把它整条过滤掉。
- 必需锚点在；超预算的可选块连一个片段都没有进入材料。

### `src/services/workflows/__tests__/material-budget.test.ts`

- `ranked`：字面命中最多的片段排名最后；没带排名的线索块仍按相关度和片段穿插。

### `src/services/workflows/chapter-materials.ts`

- `ChapterMaterialCapacityError`：必需材料（作者资料 + 角色档案 + 后续计划）装不下容量时的唯一结果。 它携带合同的原始裁决（谁被阻断、原因、覆盖缺口），调用方据此给出可执行提示； 绝不静默截断、也不静默丢掉必需材料。
- `RENDER_RESERVE_UNITS_PER_SOURCE`：材料块之间的分隔符和「覆盖缺口」里的一条记录，每个来源最多占这么多字节。
- `selectReviewRevisionMaterials`：审稿/修稿入口共享来源与覆盖校验。合法必需材料保留到现有收据安全上限， 完整模型请求由 main 准入；局部选材额度只限制可选历史，不裁掉必需材料。 来源或安全上限冲突仍抛 ChapterMaterialCapacityError。 会话租约在这里按**当前会话**补上：冻结材料身份是会话无关的（不含 `epoch`），而 `SourceRef` 必须带上活跃租约才能通过 `sameProjectEpoch`。重开同一项目后租约变化， 冻结材料仍然合法——这正是把租约放在使用点、而不是冻进来源清单的原因。 本函数不读数据库、不写文件、不发请求。
- `nonMaterialUnits`：提示词里材料以外部分的 UTF-8 字节数。
- `capacity`：收据安全上限的单位已经是 UTF-8 字节，不按字符数或模型窗口再换算。（原文：The receipt limit is already in UTF-8 units; it is not a model window or a character allowance.）
- `nonMaterialUnits`：提示词里材料以外部分的 UTF-8 字节数。
- `authorFacts`：---- 必需材料（决定 1B）：作者资料 + 角色档案 + 后续计划是单一候选，---- ---- 装不下就整轮失败，绝不静默截断，也绝不让它挤掉别的块。 ----

### `src/services/workflows/commands/__tests__/generate-draft.command.test.ts`

- 必需材料现在也受预算（决定 1B），这份世界设定会同时进入架构与作者资料， 所以长度要留在材料容量之内，同时仍然长到足以验证架构侧的精确去重。
- 即使只有命中段触发检索，仍须完整保留它相邻的段落。（原文：Complete adjacent paragraphs are preserved even when only the hit drove retrieval.）

### `src/services/workflows/commands/__tests__/refine-draft.command.test.ts`

- 必需锚点在，超预算的可选块整体省略（不是截断），块头措辞不变。

### `src/services/workflows/commands/generate-draft.command.ts`

- `nonMaterialUnits`：短细纲是首稿提示词里后追加的生成内容，按它的目标字数预留。时间线有自己的条数上限，不占可选材料的额度。

### `src/services/workflows/commands/refine-draft.command.ts`

- `HISTORY_RENDERED_COPIES`：下面的 render 把历史同时填进 global_summary 和 short_summary。
- `current`：与写稿/审稿路径同一套准入：定稿历史按身份整段纳入或整段省略，绝不无预算地整段拼接。

### `src/services/workflows/commands/review-revision-command.ts`

- 审修在运行打开之后才选材，运行里冻结的模型这时才确定。

### `src/services/workflows/source-selection.ts`

- `renderedCopies`：提示词里出现几份，额度按全部份数算；默认 1。
- `OptionalMaterialRule`：可选材料的准入规则，必需材料不受它约束。ceiling 比的是已纳入总量（含必需）加本条。
- `relevanceOf`：只用于给可选材料排序，不作为事实判定依据。
- `keepKnowledgeRank`：字面命中只决定知识库片段和其他材料怎么穿插；片段彼此的先后归快照排名。
