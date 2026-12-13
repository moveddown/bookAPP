# 失败、错误码与作者可读说明的共享契约

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`src/shared/failure.ts`、`connection-failure.ts`、`structured-contract-diagnostic.ts` 与 `finalization-step-error.ts` 定义了跨进程的失败形状。它们的注释解释了「为什么异常原文没有槽位」「为什么码只拿去查目录」这类决定，代码本身只看得到类型。

## 决定

失败由稳定的大写下划线码和可选的作者可读说明组成。码只用于查目录与分流，从不直接显示；异常原文没有槽位，只有作者自己的数据（文件名、书名、章节名、模型名）才能经 `AuthorOwned` 插进说明。过 IPC 的失败是纯数据，说明只带目录键与参数。认失败发生在 catch 处，认不出的显示通用说明，原文只进控制台（#845 PR-H2 删掉了显示原文的旧字段与旧分支）。定稿后处理步骤的错误码单独成表，步骤记录里存码本身，展示时再按当前界面语言换成说明，并决定界面摆不摆重试。下面按文件列出各条口径。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/__tests__/failure-cases.typecheck.ts`

- `legalShapes`：tsc 检查（原文放不进说明）：合法写法编译通过，下面每条反例都必须报错。

### `src/shared/connection-failure.ts`

- `CONNECTION_FAILURE_BY_CODE`：fetch 的 cause.code → 连接失败码，文案在 src/i18n/app-errors.ts。
- `connectionFailureCode`：fetch 只报「fetch failed」，原因在 cause.code；认不出的返回 undefined。

### `src/shared/failure.ts`

- `FailureCode`：类型只挡小写和不带下划线的值，挡不住汉字句子，边界上一律用 failureCode() 判。
- `AuthorOwned`：作者自己的数据（文件名、书名、章节名、模型名），可以插进说明。
- `AuthorNote`：带私有字段，按名义比较，对象字面量和展开出来的对象都不是它；显示时再用 minted() 认一次，挡住 as 硬转。
- `Recovery`：run-failure.ts 凭它出按钮，不凭码。
- `Failure`：一次失败：码和说明至少有一个。码只拿去查目录和分流，从不直接显示；异常原文没有槽位。
- `WireNote`：过 IPC 的失败是纯数据：类实例过不了结构化克隆，所以说明只带目录键和参数。
- `failureOf`：catch 处认失败。认得出三种：AuthorError；整条 message 就是码；message 为空而 code 或 errorCode 上挂着码。 message 是句子又另挂码（句子可能比码的目录文案具体），或 message 与对象上的码不一致，都认不出，显示通用说明。

### `src/shared/ipc-channels.ts`

- `httpFailure`：供应商返回非 2xx 时的状态码与响应正文；error 为 LLM_REQUEST_FAILED，由连接测试按界面语言写进说明（#474）。

### `src/shared/structured-contract-diagnostic.ts`

- `StructuredContractDiagnostic`：对服务商安全的结构化输出失败：只带稳定码与 schema 路径，候选值与解析器消息绝不跨过这个边界（原文：Provider-safe structured output failure. It deliberately carries only a stable code and schema path; candidate values and parser messages never cross this boundary.）
- `structuredContractDiagnosticText`：作者手写的结构化内容（如蓝图恢复稿）不合契约时，给作者看的说明：哪个位置出了什么问题。
- `root`：根路径 `$` 对作者是暗号，说成「整体内容」。

### `test/helpers/legacy-failure-scan.ts`

- `failureTypeAssertions`：只有 src/shared/failure.ts 可以断言成这些类型。
- `REMOVED_FAILURE_NAMES`、`REMOVED_FAILURE_STRINGS`：#845 PR-H2 删掉的旧入口（englishWithReason、LegacyReason、error.unknown、直连名单等），在 src、electron、scripts、test 里再出现就红。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/i18n/__tests__/app-errors.test.ts`

- `raw`：主进程可能已经处理完，只是结果因会话失效被拒；文案只能说结果不可用。
- GENERATION_MODEL_CHANGED 由主进程续跑情节大纲时抛出，GENERATION_IMPORT_MODEL_CHANGED 由导入生成抛出；GENERATION_SOURCE_CHANGED_MODEL 由 #453 抛出。
- 这两个码在保存时的来源复核里也会抛出，那时模型已经回答过。
- 审计点名的四个码与已登记的 GENERATION_SOURCE_CHANGED 走同一条转发路径、同一种作者情境（生成途中依据变了）。
- 名单版本冲突与角色不存在既来自批准角色提议，也来自普通的角色卡保存：说明不能只指向提议（#474 审计）。
- db 读通道原样抛出：Electron 包上通道名，错误类名代替了 "Error"。
- db 写通道返回 { error: String(error) }。
- IPC 之外 reject 的普通对象：有字符串 message 就用它，没有就用兜底，不显示 [object Object]。
- project:create / project:open 的 catch 把 resolveDirectoryPath 抛出的码经 String(error) 原样放进 result.error。
- 可写 db 通道返回 { error: String(error) }。
- kb 通道的结果值：{ success: false, error: 码 }。
- 检索与读取原样抛出：Electron 包上通道名与 "Error: "。
- vector-store 的 catch 曾用 String(error) 交出 "Error: 码"。
- llm-controller 的 catch 用 String(error) 交出 "Error: 码"。
- 执行租约的码由 ModelExecutionLeaseError 抛出，带自己的类名。
- mcp 通道的结果值与工具调用的 String(error)。

### `src/i18n/__tests__/error-catalog-locale-callers.test.ts`

- `MINTS`：报错目录只收 ErrorDisplayLocale，文案语言传进去 tsc 就报错（见 error-display-locale.typecheck.ts）。 类型挡不住的只剩手写断言和借用测试辅助，这里把生产代码里造出这个类型的地方限定为下面几处来源。

### `src/i18n/__tests__/error-display-locale.typecheck.ts`

- `copyLocaleIsRejected`：tsc 检查：文案语言（日文界面下是 en-US）不能拿去查报错目录，放宽成 InterfaceLocale 也不行。

### `src/i18n/__tests__/generation-error-codes.test.ts`

- `COVERED_PREFIXES`：生成 IPC 会把任何 GENERATION_* 码原样转给渲染端，工作流失败面板对未登记的码只能显示原码。 下面这些前缀的码同样会进工作流失败面板：工作流与生成运行时直接抛出，或由工作流调用的主进程服务 （角色提议、定稿角色状态、旧版角色名单、生成记录）经 IPC 转来（#471）。 所以代码里出现的每个码都要二选一：在 app-errors.ts 登记文案，或在这里按理由列为不登记。 角色建议页（待批准的角色提议、定稿角色状态建议）的决策请求同样经生成 IPC 原样转来码，按同一约定登记（#474）。 项目会话与外部文件授权（#474 B4）的码经各控制器的 { error: String(err) } 或 IPC 异常原样到项目页、知识库与工作流： 同样要么登记、要么写明理由。 角色名单、蓝图与剧情资料（#474 B2）的码经 db 通道的 { error: String(err) } 或 IPC 异常到角色页、蓝图与剧情页； CHARACTER_ROSTER_* 还会经生成 IPC 原样转给工作流失败面板（generation-controller 放行 CHARACTER_ 前缀）。 定稿、实体稿、修订、恢复稿、摘要与章节删除（#474 B5）的码经 finalization:*、chapter:* 与 db 通道的 { error } 到定稿运行卡片、 删除提示、修订合并与恢复列表；摘要与角色状态的校验还经生成 IPC，在那里统一成 GENERATION_REQUEST_FAILED。 模型调用、模型设置与执行租约（#474 B6）的码经 llm 通道的 { error } 或 IPC 异常到模型设置与生成运行时； 连接测试的结果由主进程按界面语言写好再交给模型表单。 其余前缀（备份与迁移、安全文件系统、头像与图片、EPUB 导入、外观、编辑器等）不在这里： 它们不经生成 IPC，由各自的主进程控制器或页面按自己的映射说明，逐族审显示面随主进程批次处理。
- 角色身份提交链路（批准角色提议时同一事务内提交）：经生成 IPC 原样转给角色建议页（#474）。
- 项目会话、项目路径守卫，打开、创建、删除项目与外部文件授权（#474 B4）。
- 角色名单、蓝图、剧情树与叙事线索，以及 db-controller 里草稿与导入断点的直接拒绝（#474 B2）。
- 定稿、实体稿、修订、恢复稿、连续性摘要、一致性豁免、后处理与章节删除（#474 B5）。
- 回收站：恢复、彻底删除与列表的拒绝原因（#564）。
- 知识库、项目副本与检索索引（#474 B3）：经 kb 通道的 { error } 或 IPC 异常到知识库页、设置的检索索引检查， 以及导入创作资料、定稿收入知识库与参照导入的工作流。
- 模型调用、模型设置与执行租约（#474 B6）。
- 导入运行、导入回执、全局事实与作者原稿定稿导入、导入来源身份与文件检查（#474 B1）：经 db:import-run-*、 db:import-global-facts-commit、kb:import-reference-text 与 dialog:select-novel-files 到导入对话框、导入运行卡片 与可继续的导入列表。主进程在这些通道的边界按导入运行的语言把码写成说明（electron/controllers/import-run-failure.ts）。
- `postProcessStepRecord`：只写进后处理步骤记录，不作为错误抛出；步骤面板按 finalization-step-error.ts 的说明显示。
- `legacyImportWarning`：副本已建好，只是最近项目写失败：主进程放在 warning 字段，界面不显示。
- `contractViolation`：请求形状、句柄、事务、收据、哈希与谱系的完整性校验：只有我们自己的代码缺陷、被篡改的 IPC 或被外部改坏的作品库才会触发。界面给不出作者能照做的建议，原码留给反馈定位。
- #471 扩到的前缀：生成运行时与主进程生成记录的句柄、租约、快照和收据校验， 角色提议与定稿角色状态的事务与来源证明，旧版角色名单的身份与采用收据。
- #474 扩到的前缀：角色身份提交的请求形状、事务、批准收据与回读校验。
- #474 B4：项目路径与回滚快照的内部校验、删除目标与当前会话的一致性、只读字段写入与旧库迁移的完整性。 界面只从项目页对当前项目发起这些请求，作者照常操作碰不到；碰到说明代码缺陷或项目文件夹被外部改坏。
- #474 B2：名单与蓝图提交的请求形状、幂等回执、冻结输入、回读与库内事实的校验，草稿生成请求与目标字数的参数校验， 导入断点阶段的通道参数。界面按自己的流程构造这些请求，作者照常操作碰不到；碰到说明代码缺陷或作品库被外部改坏。
- #474 B5：删除请求与冻结删除收据、待删章节与定稿收据的一致性。界面只对列表里已定稿的这一章发起删除。
- #564 M07：drafts 删除三列与 deleted 状态不同进退时触发器拒写。只有删除事务写这三列，碰到说明代码缺陷。
- #474 B5：定稿快照的形状、会话与哈希，定稿收据与发布记录、导出快照的一致性，实体稿目标路径的边界。 界面从冻结的编辑器快照与库内收据构造这些请求；碰到说明代码缺陷或作品库、正文文件夹被外部改坏。
- #474 B5：修订稿与目标草稿的从属关系、审稿修订只能走原子合并入口。界面只合并这一稿自己的修订稿。
- #474 B5：恢复稿的请求身份、库内哈希与替代关系，一致性豁免的事实键，草稿定稿只能走原子定稿提交， 后处理运行必须绑定定稿收据。界面从运行记录与库内事实构造这些请求。
- #474 B5：连续性事实与读取请求的形状、失效章节号、定稿来源草稿号。蓝图与导入提交、读前文时由界面或主进程自己构造。
- 知识库与检索索引（#474 B3）：重建计划与执行之间的内部约定、新代际写入后的完整性复核。
- `modelOutputContract`：模型输出不合角色提议的结构契约（#471）。工作流里由结构化重试或调用处的按语言说明接住。 定稿角色状态的同类码已在 app-errors.ts 登记（#552）。
- `recoverySequencing`：恢复与续跑的顺序约束：界面只从恢复列表或当前运行发起这些请求，按记录状态给出可用操作； 只有绕过界面直接调用才会撞上。
- 后处理步骤收据只由这次定稿后处理自己的运行写入；步骤已被新的后处理运行替换时才会撞上（#474 B5）。
- #471 扩到的前缀：目录续跑只从进度列表里未完成的一项发起；旧版名单恢复面板按记录状态给出可用操作； 采用角色前必须先看过提议预览；素材裁决未就绪时不会发起写稿。
- 模型返回的叙事线索候选不合结构（#474 B2）。
- #474 B1：导入运行的请求形状、来源身份与指纹、冻结章节快照、批次与阶段检查点、执行租约以外的状态转换、 效果收据与谱系，全局事实与作者原稿定稿导入的幂等收据，导入来源身份与文件检查数据。界面从冻结的运行记录、 检查令牌与库内收据构造这些请求；碰到说明代码缺陷或作品库被外部改坏。导入通道的边界给出带码的通用说明。
- `handledElsewhere`：不经工作流失败面板：界面自己识别并给出专门提示、主进程内部捕获，或只在启动装配与关闭收尾时抛出。
- 定稿连续性摘要与角色状态候选只经定稿生成 IPC 提交（#474 B5）：generation-controller 不放行 CONTINUITY_ 前缀， 记下诊断日志后统一成 GENERATION_REQUEST_FAILED；原码只进日志。
- 主进程中止请求时用的 AbortSignal.reason，只用来给调用记录分类，不会作为报错交给界面。
- 错误本身带按界面语言写好的说明，码只供调用方分流：素材容量冲突、目录部分提交与范围过大。
- 启动时外观设置与主进程握手，失败只影响主题初始化，不进任何失败面板。
- 外部文件授权的路径、范围、窗口与签发参数校验（#474 B4）：external-file-grant-controller 按码换成按界面语言的说明， 归档、知识库、云备份与旧项目导入各自折叠成不含路径的码或说明，不原样交给界面。 新建、打开项目经 String(error) 原样转出：作者能遇到的 TARGET_CHANGED 已登记；其余只有窗口或调用参数不对才会出现。
- 剧情页对读取、清除剧情树与线索的增删改按固定的按语言说明提示，不显示主进程原文（#474 B2）； AI 生成的线索与剧情树经生成确认保存，这些码在那里统一成 GENERATION_REQUEST_FAILED。
- 模型执行租约失效或过期（#474 B6）：渲染端生成运行时把租约通道的失败统一成 LEASE_* 码， 主进程生成经生成 IPC 统一成 GENERATION_REQUEST_FAILED，这两个码只进日志。
- 模型供应商的请求与响应流失败（#474 B6）：流式失败只进调用记录，主进程生成按码分成网络失败、 上下文超长（GENERATION_CONTEXT_LENGTH_EXCEEDED）、服务商拒绝 API Key（HTTP 401、403，GENERATION_PROVIDER_AUTH_FAILED，#1197）或 GENERATION_PROVIDER_FAILED，渲染端生成运行时统一成租约请求失败； 非流式失败只有连接测试显示，由 llm-controller 带上 HTTP 状态与供应商返回按界面语言写成说明。
- MCP 连接前的配置与传输检查（#474 B6）：connect 与 mcp:connect 通道把它们统一成 MCP_CONNECT_FAILED。
- 选择导入文件时的数量、大小与章节上限，以及启动时的导入资源上限配置（#474 B1）：import-controller 的 importSelectionErrorMessage 按上限写成说明（读不出文件大小时说明为无法读取所选文件、请重新选择）； 资源上限只在注册导入通道时校验，失败只让启动失败。
- 批注审阅面板就地接住并换成自己的说明，原码不进失败面板（#653）。

### `src/services/generation/generation-harness.ts`

- `TerminalProviderFailureError`：现行规则：错误的 message 就是登记过的码，各个失败视图都能解释它，回执留下已派发调用的记录（原文：Its message is the registered code, so every failure view can explain it; the receipt keeps the dispatched call on record.）

### `src/stores/__tests__/llm-settings-errors-locale.test.ts`

- llm-controller 的 catch 用 String(error) 交出 "Error: 码"。

### `src/stores/__tests__/project-access-errors-locale.test.ts`

- `refusal`：主进程打开或创建被拒时的回包：数据库仍在原处，报错是 String(err) 形式的错误码。

### `src/stores/__tests__/project-close-lifecycle.test.ts`

- #702：打开失败、原来开着的书也没能恢复时，主进程只回首个原因的登记码。
- #702：主进程只回登记码，书名由渲染端从书架上取。
- #702：文件夹没删完但库文件还在、原来的书恢复回来了，作品仍开着，可以再删一次。

### `src/stores/draft-store.ts`

- 交出 message 而不是 String(e)：再套一层「Error: 」会盖住 Electron 的通道前缀，显示处就认不出主进程的错误码。

### `src/stores/project-store.ts`

- 主进程已按界面语言写好清理未完成的说明（带原始文件系统错误），不再套「发生错误」。

### `src/stores/workflow-store.ts`

- `failure`：运行与步骤只存 `failure`（码与说明），旧 `error`、`errorCode` 字段已删（#845 PR-H2）。认不出的失败不存说明，运行卡片显示通用说明，原文只进控制台。
- 日志里的原因：普通步骤失败按码或说明写，认不出的写通用说明；预算失败按运行语言写好说明。

## 过 IPC 的失败形状（#844 PR-B）

- 失败结果另带 `failure`：码加可选的目录键说明。旧 `error`、`errorCode` 只剩给还没迁的通道读码用，里面不是码的文字不显示。
- 目录键只有 `wireNote()` 造得出（`WireNoteKey` 是品牌类型），手写的句子放不进来。只装原文的 `error.unknown` 已删（#845 PR-H2），目录里没有可以装原文的键。
- 参数只收数字或 `AuthorOwned`：普通字符串、catch 变量和 any 都编译不过，作者数据要显式经 `authorOwned()`（见 wire-failure.typecheck.ts）。守卫只扫 `authorOwned()` 的实参，`as AuthorOwned`、`as NoteParams` 只许在 src/shared/failure.ts。
- 主进程出口 `publicIpcResult` 和渲染端入口 `receivedIpcResult` 各校验一次：码没登记换成 `IPC_HANDLER_FAILED`，说明不合格只留码。主进程只能经 `handle()` 注册 IPC（守卫「主进程只能经 handle() 注册 IPC」），直连名单已删。
- 渲染端读失败走 `resultFailure`：先 `failure`，再旧字段里的码。旧 `error` 里不是码的文字不显示，只进日志。
- 定稿后处理步骤落库的 `step.error` 列不删：新写入只存步骤表里的码、报错带的稳定码，或 `POST_PROCESS_STEP_FAILED`；旧记录里的原文照旧交给 `planFinalizationRetry` 判重试（认不出按「请重试」），显示处一律按步骤表说明，认不出的给通用说明。
- 导入运行的失败只在码已登记时带 `failure`。没登记的码由渲染端照旧读 `errorCode`，参照导入的取消判定只凭这个码。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/__tests__/main-text.typecheck.ts`

- `mainJapaneseCopyComesBeforeParams`：tsc 检查：主进程文案的日文只能写在英文之后，参数对象只能放在最后。

### `electron/controllers/__tests__/chapter-lifecycle-failure-copy.test.ts`

- `shownToAuthor`：有 failure 按 failureText 说明，没有就像侧栏删除、重试清理与重开那样把 error 交给 displayedErrorMessage，同一断言在 master 上才会红。

### `electron/controllers/__tests__/character-finalization-failure-copy.test.ts`

- `finalizationText`：定稿结果有 failure 时按定稿命令的显法（通用码让给概述），没有就像 master 那样把 error 当原因。

### `electron/controllers/__tests__/external-file-grant-controller.test.ts`

- `globalEnvironmentKeys`：项目 I/O 即使被拒，主进程仍须访问已准入的全局数据以解释错误。（原文：Main error localization reads admitted global data even for rejected project IO.）

### `electron/controllers/__tests__/fs-controller-project-boundary.test.ts`

- `expectLocalizedSecurityFailure`：项目边界用例固定安全失败结果，同时允许主进程按开发机语言解释。（原文：Project-boundary failures are deliberately localized by the main process. Keep the exact security outcome under test while allowing either supported user-facing locale, rather than accidentally coupling this safety suite to the developer machine's persisted locale.）
- `globalEnvironmentKeys`：拒绝项目访问后的错误翻译也要使用已准入的全局配置。（原文：Main error localization reads admitted global data even for rejected project IO.）

### `electron/controllers/__tests__/import-controller-persistence.test.ts`

- `globalEnvironmentKeys`：导入持久化测试须为失败解释准备已准入的全局配置。（原文：Main error localization reads admitted global data even for rejected project IO.）

### `electron/controllers/__tests__/import-controller-secure-file.test.ts`

- `globalEnvironmentKeys`：安全读被拒后的主进程错误本地化仍依赖全局数据。（原文：Main error localization reads admitted global data even for rejected project IO.）

### `electron/controllers/__tests__/kb-controller-failure-reason.test.ts`

- 知识库层可能把原始 error.message 放进失败结果；经 handle() 交出后，作者只看到通用说明。

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- 参照导入失败时运行卡片原样显示 result.error：主进程按导入运行的界面语言说明知识库错误码，码另放在 errorCode（#474 B3）。
- 说明按运行语言给出，不露码；码只放在 errorCode。

### `electron/controllers/__tests__/logged-ipc-code.ts`

- `expectLoggedCode`：handle() 把未登记的码换成 IPC_HANDLER_FAILED，原码只进主进程日志，所以测试只能从日志核对原码。

### `electron/controllers/__tests__/project-controller-context.test.ts`

- `storedLocale`：作者在设置里保存过的界面语言；没保存时主进程按系统语言选。

### `electron/controllers/__tests__/shown-selection-failure.ts`

- `shownSelectionFailure`：把选文件失败换成导入对话框显示给作者的整句，放回 error 字段。

### `electron/controllers/__tests__/update-failure-copy.test.ts`

- `withJapaneseDescription`：master 的日文目录照搬了英文，PR-H2 补了日文：日文说明要是日文，标题和中英文仍与 master 相同。

### `electron/controllers/app-data-controller.ts`

- `SkillRejected`：过 IPC 时只带目录说明，由渲染端按界面语言写成句子。
- `appDataFailure`：其余失败的原文可能带本机路径，只进日志。
- 读盘时的系统错误（EACCES 等）带本机路径，界面只给可读说明，原文留在日志里。
- 文件系统错误（EEXIST、EACCES、ENOSPC 等）带本机路径，界面只给可读说明，原文留在日志里。

### `electron/controllers/character-avatar-controller.ts`

- `FAILURES`：资产服务抛的码换成头像专用的已登记码：同名通用码在别处另有说法。

### `electron/controllers/cloud-backup-controller.ts`

- 仅记录字符串类型的 name/code/syscall，绝不输出 message、路径或服务端文本。

### `electron/controllers/finalization-controller.ts`

- `publicResult`：服务回的原因可能是 SQLite 或文件系统原文，只把已登记的码交给渲染端，原文进主进程日志。

### `electron/controllers/generation-controller.ts`

- `generationIpcErrorCode`：生成 IPC 只向渲染端返回错误码。没有错误码的异常要先留下主进程诊断，再统一成 GENERATION_REQUEST_FAILED；诊断只记通道、异常类型、截断的消息与堆栈，不记请求参数， 因为参数里可能有正文。
- `stack`：stack 开头带着完整消息，只留调用栈帧，免得绕过消息截断。

### `electron/controllers/import-run-failure.ts`

- `failure`：只在码已登记时带；没登记的码由渲染端照旧读 errorCode。
- `explainImportRunFailure`：导入对话框与导入运行卡片原样显示主进程交来的 error。 所以在 IPC 边界按导入运行的界面语言写成说明：登记过的码用 app-errors 的文案；没登记的码（导入运行、收据与来源的 完整性校验，以及效果收据提交时生成来源复核交出的 GENERATION_IMPORT_* 等）给带码的通用说明，原码放在 errorCode。 不是码的（已按语言写好的说明）返回 undefined，由调用方照旧交出。 语言可以传函数，只在认出码时才去查，免得查语言本身的失败盖住原来的报错。
- `importRunFailureOf`：导入运行只存登记码，不存原文；没登记的码存通用码（#942）。
- 全局设置还读不出来时按系统语言说明，不让查语言的失败盖住导入本身的报错。

### `electron/controllers/kb-controller.ts`

- `importFailure`：运行卡片原样显示这条通道的报错：导入运行的授权与收据校验按导入运行的语言写成说明（#474 B1）。

### `electron/controllers/llm-controller.ts`

- `connectionTestFailure`：供应商返回、结束原因与建议地址出自作者自己配置的端点，不含本机信息，作参数带过 IPC。 网络失败按 cause.code 换成连接码。

### `electron/controllers/project-archive-controller.ts`

- 不是码的报错（SqliteError、带路径的 ENOENT）是英文原文，不交给界面：原错误记进主进程日志，界面按操作说明。 读源和写目标会报同样的 errno，只有出错的路径分得开：落在作品或所选存档上的算读源失败，其余才按 errno 算目标写不进。
- `exportFailureCode`：打开作品也报 MIGRATION_VERIFICATION_FAILED，说的是别的事；导出时它指有一项数据无法安全打包。

### `electron/controllers/project-controller.ts`

- `text`：按作者保存的界面语言选文案；没保存过时按系统语言，与渲染层一致。
- `projectCreateFailure`：新建失败交给界面的码：登记过的码原样交出，其余系统报错按作者能做的事归成两类，原文只进日志。
- `projectRootSelectionFailure`：打开项目时被拒的原因都是错误码，渲染层按 app-errors.ts 登记的文案解释。 旧版项目与「选了上级目录」两种还带 errorCode：渲染层据此分流到导入旧项目，或提示改选项目根。
- `systemCode`：SQLite 的扩展码或 Node 文件系统的 errno 码（worker 里抛的也带回来了）。
- `PROJECT_FILE_FAILURES`：按前缀从上往下认，TRUNCATE 要排在别的 IOERR 前面。

### `electron/embedding.ts`

- `embeddingHttpError`：界面按码说明；服务商与 HTTP 状态留在异常上，供日志定位。

### `electron/i18n.ts`

- `getMainInterfaceLocale`：主进程界面语言优先读取保存的设置，缺省采用系统语言。（原文：Interface language of the main process: the stored setting, else the system language.）
- `mainErrorDisplayLocale`：主进程查报错目录用的界面语言；全局设置读不出时按系统语言，不让查语言的失败盖住原来的报错。
- `getMainLocale`：主进程界面语言对应的文案语言：ja-JP 读 en-US。

### `electron/ipc/handle.ts`

- `publicIpcError`：处理器抛出的错误交给渲染端的样子：已登记的码照传，其余换成通用码。 Electron 只把 message 带过 IPC，所以 code 属性上的码要放进 message。

### `electron/repositories/__tests__/recovery-candidate-repository.test.ts`

- 已处理的恢复稿再保存或再处理：稳定码，界面按语言说明（#474）。
- 重复点击或两个窗口各采用一次：第二次要说「已处理」，不能说来源变了、让作者重新生成（#484）。

### `electron/repositories/import-run-repository.ts`

- 诊断码说明旧数据为什么无法确认，只进日志；作者看到的是按码写好的说明。

### `electron/services/__tests__/finalization-generation.test.ts`

- #552：提交时坏 JSON 也报合同码，后处理面板才能给出说明，而不是露出 SyntaxError 原文。

### `electron/services/__tests__/finalization-service.test.ts`

- `error`：只带原因：「定稿已提交、实体稿待发布」由各显示处按界面语言写（#474）。

### `electron/services/__tests__/provider-stream-failure.test.ts`

- main-generation-owner 曾按「无法读取响应流」「完成标记前结束」的中文原文判断网络失败（#474 B6），provider 改交码后仍要分对。

### `electron/services/error-stack-frames.ts`

- `errorStackFrames`：只取异常的调用栈帧，用于主进程诊断日志。 V8 的 stack 以 `${name}: ${message}` 开头，消息可能多行，其中的行也可能以 `at ` 开头， 所以不能按行首筛栈帧。这里先去掉与 Error.prototype.toString 一致的头部， 剩下的才是栈帧；头部对不上（例如读过 stack 之后又改了 message）就不记栈， 宁可少一条诊断也不把正文写进日志。

### `electron/services/finalization-service.ts`

- `message`：committed: true 已表明定稿已提交、实体稿待发布，各显示处自己写这句；error 只带原因（错误码或系统报错）。

### `electron/services/finalized-character-generation-proof.ts`

- `parseCharacterArtifact`：坏 JSON 报合同码 FINALIZED_CHARACTER_UPDATES_INVALID，后处理面板据此给出说明；其他错误原样抛出。

### `electron/services/generation-run-service.ts`

- `networkCode`：只持久化稳定失败类别，服务商原文可能含凭据或提示词。（原文：Persist only stable categories, never provider text that may contain credentials or prompts.）

### `electron/services/main-generation-owner.ts`

- `RENDERER_SAFE_FAILURE_CODES`：回执里交给渲染端的失败码：供应商与网络失败、上下文超长，以及阻断根的活动时长用完、写入失败。
- `guidance`：修复指导只能按自有错误码选固定文案，不能带入模型输出或异常细节。（原文：Only our own error codes select fixed guidance; model text and error details never enter the message.）

### `electron/services/main-generation-plan.ts`

- `TaskBudgetPreflightError`：只有主进程产生的语义准入裁决允许穿过 IPC 错误过滤。（原文：Only main-created semantic decisions may cross the IPC error filter.）

### `electron/services/model-execution-lease.ts`

- `ModelExecutionLeaseError`：消息就是错误码（#474）：经 IPC 的 String(error) 后渲染层仍能按码说明。

### `electron/services/portable-export-host.ts`

- 报错原文可能含用户名或作品目录，只记类型与错误码。

### `electron/services/project-sqlite-host.ts`

- `SerializedWorkerError`：跨线程会丢掉错误的名字和 code；带回这两样，打开失败的报错与在主线程跑时一字不差。

### `electron/services/project-storage-preflight.ts`

- `isProjectStoragePreflightError`：预检错误接受本模块或其他 realm 的 Error 实例，不能把普通对象视为可信异常。（原文：Accept the local class and Errors crossing a module/realm seam, never plain objects.）

### `electron/services/update-service.ts`

- `classifyUpdateFailure`：更新器失败须映射为固定、可向渲染层公开的类别。（原文：Maps unsafe updater failures to a fixed, renderer-safe classification.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/characters/use-pending-character-proposals.ts`

- `failureText`：主进程只回错误码（经 Electron 加上通道前缀）：按界面语言说明，不把原码给作者看。

### `src/components/characters/use-pending-state-candidates.ts`

- `failureText`：主进程只回错误码（经 Electron 加上通道前缀）：按界面语言说明，不把原码给作者看。

### `src/components/run/use-run-recovery.ts`

- `failCandidate`：结果晚到时界面语言可能已切换，按显示这一刻的语言写。

### `src/components/stage/blueprint/use-blueprint-recovery.ts`

- `failureText`：作者稿不合蓝图契约时说明哪个字段出了什么问题；主进程经 IPC 拒绝时按登记的码说明。

### `src/components/stage/chapter/DeletionCleanupNotices.tsx`

- 记录里是错误码或系统原始报错（可能带着中文路径）：登记过的码按界面语言说明，其余一律用通用说明。

### `src/components/stage/chapter/__tests__/post-process-refresh.browser.tsx`

- 落库原文不显示（#845 PR-H2），用两个已登记的码区分前后两次的原因。

### `src/components/stage/knowledge/use-knowledge-base.ts`

- `knowledgeFailureMessage`：旧 error 里的说明按系统语言写，不采用。

### `src/components/stage/plot/plot-write-failure.ts`

- `plotWriteFailureText`：「没写进作品」只是笼统的写失败，各入口自己的兜底句更具体，让给它；其余码按目录说明。

### `src/components/stage/trash/trash-actions.ts`

- `settled`：IPC 调用 reject（主进程没回话）时当作一次失败，原文可能带本机路径，不给作者看。

### `src/services/workflows/__tests__/architecture-failure-copy.test.ts`

- 除了快照里登记的整句展开（restructured）和改写（reworded），其余失败说明都和 master 一字不差。

### `src/services/workflows/__tests__/cancel-window-wrappers.test.ts`

- `returnedIncomplete`：主进程把失败写进收据后照常返回结果，不抛错；取消截断的请求同样返回，只是收据里没有失败码（主进程不把取消码交给渲染端）。

### `src/services/workflows/__tests__/failure-producers.test.ts`

- `masterWorkflowMainProcessError`：旧实现原样保留，作对照。原文不是码时旧实现在中文界面接上原文，现在只给概述。

### `src/services/workflows/__tests__/import-failure-copy.test.ts`

- `shownOnRunCard`：运行卡片上作者看到的失败：步骤详情、失败提示，按运行语言与当前界面语言取显示语言。

### `src/services/workflows/__tests__/import-run-channel-failure.test.ts`

- `masterFailure`：master 上写通道失败时回的形状：句子、码，登记过的码另带 failure。

### `src/services/workflows/__tests__/planning-material-workflow.test.ts`

- 导入创作资料被主进程拒绝时，运行卡片按界面语言说明原因，不露错误码（#474 B3）。

### `src/services/workflows/bounded-completion.ts`

- `BoundedCompletionFailure`：failureCode 是模型的结束原因，供分流；给作者看的说明与码在 failure 里。
- `failureNote`：调用方按收据给的更具体说明；返回 undefined 时用按结束原因给的说明。

### `src/services/chapter-write-launch.ts`

- `ChapterWriteOutcome`：message 都是按文案语言写好、可以直接给作者看的句子。

### `src/services/workflows/commands/__tests__/architecture.command.test.ts`

- `invalidManifest`：身份清单没通过校验：作者看到的是概述，解析器的具体原因只留在 cause 上进日志。

### `src/services/workflows/commands/__tests__/finalize-postprocess-character.integration.test.ts`

- #552：作者重试另开运行，失败时记下的错误码与首跑相同。

### `src/services/workflows/commands/__tests__/generate-draft.command.test.ts`

- `failedWhileCancelling`：主进程把存储、预算这些失败写进收据后照常返回结果；取消截断的结果收据里没有失败码。

### `src/services/workflows/commands/__tests__/review-failure-reason.test.ts`

- `PROXY_UNREACHABLE`：与 electron/llm/__tests__/transport-proxy-failure.test.ts 里连不上代理时的诊断同形：errorCode 记代理，causeCode 记连接被拒。
- `BY_DIAGNOSTICS`：审稿按传输诊断给原因，与收据失败码无关。
- `NOT_FAILED`：诊断没记失败时：NETWORK_ERROR 给网络说明，其余码给通用说明。
- 取消后的失败只带收据码（failureWithoutFallbackNote），运行卡片按码说明，与 toast 相同；master 的运行卡片读旧 error 字段，给的是通用说明。

### `src/services/workflows/commands/architecture.command.ts`

- `explained`：原因能显示出来才用末尾带「原因」标签的那句，免得标签后面空着。
- detail 是只给诊断看的中文原文，和收据一起进运行日志。
- `params`：已保存的部分不少于 MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS 字，英文只用复数。

### `src/services/workflows/commands/finalize-chapter.command.ts`

- `finalizationGenerationError`：本流程认识的错误码去掉 IPC 包装后原样记入步骤，界面展示时再换成可读说明。

### `src/services/workflows/commands/generate-draft.command.ts`

- `shownReason`：拼进日志与失败说明的原因：只看 message，裸码（含 IPC 前缀）按界面语言说明。不看 error.code， 因为带码的错误（workflowMainProcessError）message 里已经写好了概述，按码替换会丢掉它。
- `failureDetail`：failureReason 原样进恢复记录供定位；给作者看的说明按界面语言解释登记过的码。

### `src/services/workflows/commands/import-novel.command.ts`

- `assertImportCompletionNotStopped`：导入的单次调用（global、style）在请求进行中用完活动时长或写入失败时，回执带 ROOT_BUDGET_EXHAUSTED 或 GENERATION_STORAGE_FAILED： 换成对应说明，码只进诊断日志。

### `src/services/workflows/commands/refinement-completeness.ts`

- `MATERIALLY_SHORT`：主进程也会走这里，取不到界面语言：消息按运行语言写给日志，作者看到的说明由显示处按 failure 重新渲染。

### `src/services/workflows/directory-workflow.ts`

- `code`：原文可能带主进程以外的内容，不转出；稳定错误码照常带上，运行记录才说得清是哪种失败。

### `src/services/workflows/import-run-orchestrator.ts`

- `interfaceLocale`：查报错目录用的界面语言，取自工作流上下文；运行记录里的语言仍是 run.locale。

### `src/services/workflows/structured-batch-executor.ts`

- `failure`：给作者看的说明与主进程的稳定错误码（预算用完、生成被阻断等）。
- `detail`：只有中文的诊断原文，不给作者看。
- `receiptStop`：主进程阻断根时回执带的码（活动时长用完、写入失败），失败沿用这个码。
- `code`：只保留稳定错误码，不转出主进程以外的原文（可能带凭据或提示词）；没登记说明的码配通用说明显示。

### `src/services/workflows/workflow-cancellation.ts`

- `WorkflowCancelledError`：执行器看到作者取消后停下时抛出。作者看到的说明按显示语言渲染，message 只写给日志，不带错误码。 带 notice 时，说明交代停在哪里、保住了什么，留在已取消的那一步上。

### `src/services/workflows/workflow-project-session.ts`

- `workflowMainProcessError`：主进程拒绝时的说明：概述在前，通道给的失败（resultFailure(result)）接在后面。

### `src/services/workflows/workflow-utils.ts`

- `finalizationStepErrorMessage`：步骤表里的码按步骤说明；其余（含落库的裸码或带 IPC 包装的原文）交给通用报错说明。
