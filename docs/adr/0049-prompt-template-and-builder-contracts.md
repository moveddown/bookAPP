# 提示词模板、目录与 Builder 的契约

2026-11-27，注释清理（#852）第 4 个 PR（src 其余，不含 shared、components、services/workflows）。

## 背景

`src/services/builtin-prompt-templates.ts`、`prompt-catalog.ts`、`prompt-templates.ts`、`prompt-language.ts` 与 `prompts/prompt-builder.ts` 决定作者看到和模型收到的提示词如何解析、覆盖与拼装。注释里写着哪些部分作者能编辑、哪些永远由内置模板追加，代码只剩字段名与调用顺序。

## 决定

提示词有三级来源，当前会话项目级大于全局级大于内置，水合与持久修改都归提示词目录这一个所有者，调用方不需要知道它来自磁盘、缓存、项目租约还是内置。作者只能编辑任务指导，不可编辑的系统约束（输出格式、JSON schema）始终从内置模板追加在正文末尾，自定义正文删掉占位符后权威上下文变量也必须由 Builder 补上。可选变量为空时留下的标签与空段落整段裁掉，作者确实填写的内容保留。面向模型的内置提示词只由项目写作语言选择，不由界面语言选择，前向写作用到的模板键每一个都必须有英文覆盖。下面按文件列出各条口径。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/builtin-prompt-templates.ts`

- `content`：模板内容（支持 {{变量}} 插值）
- `systemSuffix`：不可编辑的系统约束（输出格式、JSON schema 等），渲染时自动追加到 content 末尾
- `systemRole`：LLM system message 角色定位（由模板统一定义，command 不再硬编码）
- `taskGuidance`：用户可编辑的补充创作指导；不可替换内置任务与输出合同。
- `requiredContextVariables`：自定义正文即使删掉占位符，也必须由 Builder 追加的权威上下文变量。
- `EDITABLE_PROMPT_KEYS`：允许用户自定义编辑的模板 Key 列表（其余为系统模板，不可编辑）
- `PROMPT_VARIABLE_DESCRIPTIONS_EN`：Prompt 正文保持原始创作语言；这里只维护设置页会显示的变量说明。 以变量名集中索引，便于自动检查所有可编辑模板是否都有英文 UI 文案。
- `composePromptSystemRole`：现行规则：不可变的系统约束追加在可编辑的创作角色之后（原文：Immutable system contract appended after the editable creative role.）
- `OPTIONAL_PROMPT_SECTION_HEADING_PATTERN`：章节草稿中由运行时按需填充的上下文段：标题可带同行说明，正文可能只剩“- 标签：”空条目。 整段为空时连同标题一起删除，避免模型看到空段或引用不存在的内容。
- `pruneEmptyOptionalPromptSections`：清理可选变量为空时留下的提示词标签。 只删除“标签后立即是空行或文本末尾”的可选标签；如果作者确实填写了指导内容，标签与内容会保留。 可选上下文段的正文若只剩空的“- 标签：”条目，同样视为空段删除。
- `getBuiltinPromptTemplate`：现行规则：只有面向模型的内置模板才按项目写作语言解析（原文：Resolve only model-facing built-ins through the project's writing language.）

### `src/services/prompt-catalog.ts`

- `PromptPersistence`：现行规则：持久化是真正的接缝，生产用 Electron IPC，测试用内存替身（原文：Persistence is the real seam: Electron IPC in production, an in-memory fake in tests.）
- `PromptCatalog`：现行规则：提示词的水合、优先级与持久修改归它所有，调用方不需要知道它来自磁盘、缓存、项目租约还是内置（原文：Owns prompt hydration, precedence and durable mutation. Callers never need to know whether a prompt came from disk, cache, a project lease or a built-in.）

### 提示词文件的规范形态（#877）

- 提示词覆盖文件只有一种形态：文件名 `<key>.<语言>.json`，内容带 `writingLanguage`。设置页加载、渲染端目录、生成绑定三个读取方都只认它，不再有缺标记按中文、无后缀候选、显式优先比较这类兜底。
- v1.0.0 之前的无后缀 `<key>.json` 和缺标记的带后缀文件由规整步骤处理，规则只有一份（`src/shared/prompt-file-normalization.ts`）：全局在启动时（`activateGlobalData` 之后）跑一次，项目由主进程在 `project:open` 换库之前跑一次。项目规整放在主进程打开流程里，是为了让这本书的任何一次生成都排在规整之后：渲染端在打开后才规整时，作者立刻点生成会撞上还没规整的旧文件，被当成坏文件拒绝（final2 N1）。项目规整的列目录、读、写都走安全文件层，不用普通 fs 预读（链接的提示词目录会被普通 fs 跟进去）。安全文件层每次调用起一个辅助进程，读取最多同时 6 个（`PROMPT_FILE_READ_CONCURRENCY`），渲染端加载项目提示词同样按这个上限并行读。
- 规整只做三件事：无后缀文件补标记写成 `<key>.zh-CN.json`，带后缀缺标记的原地补标记，已有带后缀同名文件时旧文件只备份。旧文件一律改名备份到同目录的 `.legacy/<key>.json.bak`（同名已存在时加序号 `<key>.json.1.bak`），后缀不是 `.json`，启动时对提示词目录的 JSON 校验不会把损坏的旧文件当成数据损坏，不删除内容。项目侧用安全文件层的 `renameWithoutReplacing`（Windows 是 `FileRenameInformation` 不带替换，macOS 是 `renameatx_np` 带 `RENAME_EXCL`）：目标已存在报 `SECURE_FS_ALREADY_EXISTS`，换下一个序号，从不覆盖已有备份。改名是原子的，外部编辑器在改名前写的内容随文件进 `.bak`，改名后再写会生成新的无后缀文件，下次规整照常处理，所以规整不读比对、不写空串（#1059：原先「写 .bak 再写空串」在比对和替换之间有窗口，外部编辑会被清掉）。渲染端保存或删除中文提示词时退役旧文件，经 `fs:retire-legacy-prompt` 交主进程走同一个改名。加载和生成仍把空白文件当作不存在：`deleteProject` 用写空串表示删除，v1.0.0 起的发布版删除无后缀文件时也写过空串。
- 每一步只看目录现状，中途崩溃后重跑收敛到同一结果，不写回执、不改 `.migration/receipt.json`。规整失败不挡启动和打开作品，没规整成的文件由加载器报成「已损坏」，生成绑定遇到非空白的无后缀文件抛 `GenerationPromptInvalidError`，不会悄悄回落成内置版。
- 作者需要找回旧文件时，到 `prompts/.legacy/`（全局在应用数据目录下，项目在作品的 `.ai-novel/prompts/.legacy/`）里取。

### `src/services/prompt-language.ts`

- `CORE_LOCALIZED_BUILTIN_PROMPT_KEYS`：现行规则：前向写作生命周期用到的内置模板，列表里每个键都必须提供英文覆盖，命令不能让英文项目悄悄退回历史中文模板（原文：Built-in templates used by the forward-writing lifecycle. Every key in this list must provide an English overlay; commands may not silently fall back to the historical Chinese template for an English project.）

### `src/services/prompt-templates.ts`

- `promptCatalog`：提示词生命周期唯一所有者；工作流通过 async resolve 自动完成水合。
- `promptCatalog.list`：设置页读取入口，返回 `{ prompts, globalError?, projectError? }`。每层读取失败各自报告，条目照常按项目级 > 全局级 > 内置返回，改坏的覆盖回落到下一层（#883）。
- `resolvePromptTemplate`：工作流读取入口：首次调用会自动等待全局与当前项目覆盖水合。

### `src/services/prompts/prompt-builder.ts`

- `BasePromptBuilder`：基础抽象 Prompt 建造者 用于安全地拼装 LLM 生成所需的不可变上下文片段，避免漏传变量。
- `safeValue`：使用 replaceAll 避免正则注入风险，安全替换所有匹配项
- `builtinTemplate`：自动追加 systemSuffix（始终从内置模板获取，与 renderPrompt 行为对齐）
- 空变量段落裁剪：与 renderPrompt 保持同一套规则。
- `ChapterPromptBuilder`：章节生成专用 Builder 提供全链条上下文强类型注入，拒绝 raw Record<string,string> 的 "盲打模式"

### `src/services/style-presets.ts`

- `applyPreset`：应用预设到当前配置（只注入 globalGuidance，不覆盖其他元数据）

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/settings/PromptSettings.tsx`

- 用户层只追加创作指导；内置任务与输出合同保持隐藏且不可改。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/services/generation-source-binding.ts`

- 删掉的提示词在渲染端写成空文件，与没有这个文件一样，回退到下一层。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/__tests__/context-entry-parity.test.ts`

- `candidateBlock`：块头只由各族原有的模板生成：渲染顺序就是合同顺序，没有第二条遍历。

### `src/services/workflows/chapter-materials.ts`

- `text`：该材料在本入口提示词里的文本（块头按各入口原有措辞由调用方给出）。

### `src/services/workflows/commands/__tests__/generate-draft.command.test.ts`

- `heading`：第 1 条法则引用的标题必须真实存在；运行时留空的上下文段连同标题一起裁掉。
- 与自动续写相同的作者资料块，随后才是篇幅合同、执行卡与待压缩正文。 篇幅现状块：目标 2000、待压缩 2700 单位 → 约 1780、不超过 2100、删 920（34%）。
- `zhPrecedence`：首章压缩复用合同，但不注入依赖前章的事实与时点规则。
- `enPrecedence`：首章压缩复用合同，但不注入依赖前章的事实与时点规则。

### `src/services/workflows/commands/__tests__/refine-draft.command.test.ts`

- 全文摘要与近章摘要仍逐字携带同一份拼接结果。

### `src/services/workflows/commands/base-command.ts`

- 使用 Builder 的 systemRole + prompt 一键调用 LLM 角色定位由模板自带，command 不再需要硬编码 system message

### `src/services/workflows/commands/generate-draft.command.ts`

- `toWriterChapterInfo`：首次写稿和续写的提示词都不得混入工作流元数据。（原文：Keep workflow metadata out of both initial and continuation writer prompts.）
- `chapterExecutionContractText`：固定解释规则与作者原文分开角色；规则只由写作语言、是否有前驱、有无线索任务决定，不随作者原文变化。 首稿、续写、压缩和历史恢复共用规则，但不扩大各次请求的操作范围。
- `draftAuthorMaterialBlock`：自动续写与压缩修订共用的作者资料块：本章蓝图、全局写作要求、文风、小说配置事实与章节材料。
- ---- 章节公共区（首章与后续章都必须完整注入）----
- 旧摘要、角色状态和上一章结尾槽位留空，改由一个带来源标签的材料包提供相关内容。（原文：Old summaries, currentState and previous-ending slots stay empty. One source-labelled material package is appended below.）
- `authorMaterial`：顺序：任务与硬性要求 → 作者资料块 → 篇幅合同 → 待压缩正文；固定执行规则在 system。
- `aimUnits`：篇幅现状：告知模型待压缩正文当前长度与需删量（只说“须落入区间”时，模型常原样返回而压缩不足）。 压缩仅在 originalUnits > range.maximum 时触发，故 cutUnits > 0；ceilUnits 不超过 range.maximum 且必大于 aimUnits。
