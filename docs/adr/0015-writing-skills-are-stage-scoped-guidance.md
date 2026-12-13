# 写作 Skill 是按阶段冻结的补充指导

写作 Skill 只能补充设定与规划、章节正文、AI 审稿、修稿与定稿前润色四个阶段的创作方法。每个项目每阶段最多绑定一个 Skill；工作流启动时按项目写作语言冻结当次内容，运行中的配置变化不影响已启动任务。

作者事实、项目写作语言、结构化输出格式和工具协议始终高于 Skill。第一版只接受自包含的提示词型 Skill；带脚本、hook、子代理、相对引用或任意工具执行要求的包不得作为写作指导安装执行。Skill 内容计入提示词预算，预算不足时明确失败，不静默截断。

内置 Skill 可停用但不可删除；用户 Skill 可以在确认后安装、解除绑定或卸载。运行日志记录实际使用的冻结 Skill，使生成结果可以追溯到本次工作流输入。

## 测试口径

`test/helpers/installed-writing-skill-fixture.ts`（注释清理 M30 第 2 个 PR 迁入）：

- 对拍基准：`MASTER_*` 与 `master*` 函数是 origin/master（d21207c8）上 `inspectWritingSkillMarkdown` 的逐字副本。没有安装清单的已安装 Skill（本地导入出现之前装的全部，以及 GitHub 导入）必须与它逐字节一致。不要随实现一起修改这份副本。
- `masterVisibleFields` 只取 master 检查结果里的字段：`metadata`、`content`、`compatible`、`reasons`、`suggestedStage`、`utf8Bytes`。比对的是用户能看到的判定与提示词，不比新增的附带文件字段。
- `LegacyInstalledSkillCase.name` 既是 Skill 目录名，也是 frontmatter 里的 `name`。
- `LegacyInstalledSkillCase.plant(directory, outside)` 在 Skill 目录里放进被引用的文件；`outside` 是 Skill 目录之外的临时目录。
- `LEGACY_INSTALLED_SKILL_CASES` 是复审员列出的写法：Skill 目录里真有被引用的文件（旧版 `~/.vela` 迁移会原样复制，用户也可能手动放），但目录里没有安装清单。按 master，这些文件一概不读。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/builtin-writing-skills.ts`

- `whenToUse`：使用场景（用于 Agent 自动匹配）
- `getBuiltinWritingSkills`：每次返回新数据，使对注册表的改动碰不到主进程的来源权威（原文：Fresh data keeps registry mutations out of the main-process source authority.）
- `readBuiltinWritingSkill`：所选语言的正文恰是渲染端 Skill 绑定使用的正文（原文：The selected language body is exactly the body used by renderer skill bindings.）

### `src/shared/ipc-channels.ts`

- `return`：bundle：按安装清单读到的附带文本；没有清单的 Skill 为 none，只看 SKILL.md。
- `skills:pick-local`：主进程弹出系统对话框选择本机 SKILL.md 或 Skill 文件夹，只读检查后返回候选。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/agent/skill-registry.ts`

- Skill 注册中心 管理所有可用的 Skill（基于 SKILL.md 的模块化知识包）。 支持： - 内置 Skill（随 Vela 发布的预设 Skill） - 用户 Skill（用户放在 ~/.vela/skills/ 下的自定义 Skill） - 项目 Skill（放在项目的 .ai-novel/skills/ 下的项目级 Skill） Skill 格式兼容 Cursor 的 SKILL.md 生态。
- `whenToUse`：使用场景（用于 Agent 自动匹配）
- `skillId`：字段用途：skillId 是稳定的项目绑定键，按它查找，不同于可重名的 metadata name（原文：Stable project-binding key.）
- `writingSkill`：现行规则：只含提示词的工作流兼容检查，不兼容的包仍然可见但从不注入（原文：Prompt-only workflow compatibility; incompatible packages remain visible but are never injected.）
- 从主进程管理的用户 Skill 目录加载，渲染进程不接触 VELA_HOME 路径。
- `userCount`：用户 Skill 路径只能由主进程的固定应用数据服务访问。

### `src/stores/workflow-store.ts`

- `writingSkills`：字段用途：启动时冻结的写作 Skill 的安全展示元数据（原文：Safe display metadata for workflow-start-frozen writing skills.）
- `writingSkills`：现行规则：完整不可变内容在第一步开始前冻结一次（原文：Full immutable content frozen once before the first workflow step starts.）

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/writing-skill-app-data.test.ts`

- 设置页经由 Skill 注册中心读取 skills:list-user；这里把渲染层的 IPC 直接接到主进程处理器上。
- `settingsView`：设置页看到的已安装 Skill：经注册中心解析 skills:list-user 的结果。

### `electron/controllers/app-data-controller.ts`

- `installUserWritingSkill`：把已确认的候选写入全局用户 Skill 库。GitHub 导入只写 SKILL.md（bundle 为 undefined，与旧版一致）； 本机导入另写并入的附带文件和安装清单，清单为空也写，列表与生成据此只读清单里的文件。
- 清单先写：安装中途崩溃时目录被判为「已损坏」而不是按旧规则「兼容」却缺了附带内容。
- `withoutContent`：回给渲染层的检查结果不带提示词正文，安装时以主进程重新读取的内容为准。
- `registerAppDataController`：已准入全局 generation 的提示词和用户 Skill 只能由此固定根目录控制器访问；渲染层不接收 任意 app-data 路径，也不借用外部文件授权。
- `localCandidates`：每个渲染进程最多保留一个待安装的本机候选，新的选择会替换旧的。
- 确认后须重新获取 GitHub 内容，不信任渲染端提交的检查结果。（原文：Refetch after confirmation. Renderer-provided inspection data is never trusted as install input.）
- `loaded`：确认后重新读盘，只安装与检查时逐字节相同的内容。

### `electron/services/generation-source-binding.ts`

- 内置 Skill 由可信纯读取器选择，外部导入继续走更严格的准入。（原文：Bundled skills are an existing product capability, selected through the trusted pure getter. External imports retain their stricter gate.）

### `electron/services/writing-skill-package.ts`

- `bundledFiles`：并入提示词的附带文件原文，顺序与 inspection.bundledFiles 相同；安装时原样写盘并记入清单。
- `readTextFile`：读取一个普通 UTF-8 文本文件；链接、非普通文件、超限或非 UTF-8 一律拒绝。
- `skillDirectoryFileReader`：按刚选中的 Skill 文件夹读取附带文本。逐段 lstat，路径上任何一段是链接或不是目录都视为不存在。
- `listFolderFiles`：列出文件夹内的文件（POSIX 相对路径），遇到链接整体拒绝；以点开头的条目（如 .git）不计入。
- `loadLocalWritingSkill`：读取并检查一个本机 SKILL.md 文件或 Skill 文件夹；只读，不写任何位置。
- `bundledLower`：引用写法与磁盘上的大小写可以不同（`](Forms.md)` 读到 forms.md），比对时不分大小写。
- `WRITING_SKILL_BUNDLE_MANIFEST`：本机导入写进 Skill 目录的安装清单。以点开头，再次从这个目录导入时会被忽略。
- `writingSkillBundleManifest`：清单记录并入文件的相对路径（按引用顺序）与安装时写下的 UTF-8 字节的 SHA-256。
- `parseBundleManifest`：清单来自磁盘，按不可信输入解析；任何一项不合规都返回 null。
- `readInstalledWritingSkillBundle`：读取已安装 Skill 的附带文件：只读清单列出的文件，逐个比对哈希。 read 返回 null 表示文件不存在，抛错表示不安全或读不到。设置页的列表与生成来源绑定共用这一条判定。
- `readInstalledSkillFile`：按已安装 Skill 目录读取一个文件，规则与生成来源绑定的读取相同： 路径上任何一段是链接、中间段不是目录、末段不是只有一个硬链接的普通文件，都抛错；不存在返回 null。
- 不依赖调用方先校验：`.`/`..` 片段一律拒绝，读取不会越出 Skill 目录。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/services/workflows/commands/base-command.ts`

- `writingSkillStage`：写作 Skill 由显式写作阶段选择，不能从推理策略推断。（原文：Explicit workflow-writing stage. Reasoning strategy never selects a writing skill.）

## 余下文件口径（注释清理 #852 第 8 个 PR，.cs、.m、.sql 与 #971、#1038 动过的文件）

### `src/components/settings/SkillSettings.tsx`

- `SkillCandidate`：待确认安装的候选：GitHub 候选按地址重新下载，本机候选由主进程按 candidateId 重新读盘。
- 安装失败：主进程在安装前就丢弃了候选，失败后卡片已无法再安装；GitHub 地址保留，作者可直接重新检查。
- `skillError`：IPC_HANDLER_FAILED 只是笼统失败，让给调用处的兜底句。
