# 情节大纲分批、叙事线索排期与规划恢复稿的共享规则

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`plot-outline-contract.ts`、`plot-outline-checkpoint.ts`、`planning-recovery.ts`、`narrative-thread.ts` 等纯函数同时被主进程与渲染端使用，注释里写着分批续写、覆盖说明、恢复稿去留与线索排期的判定规则。

## 决定

情节大纲按章标题分批生成，正式大纲决定下一批从哪里续、会替换哪几章；检查点只用来认出被打断或正在生成的一批，不用它的覆盖章号判断进度。大纲被手动编辑后续批必须 fail-closed 并引导重新生成。规划恢复稿是否还要给作者，由一条共用判定回答。叙事线索的任务在开写时冻结，恢复与审稿读冻结值。下面按文件列出各条口径。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/architecture-recovery-navigation.ts`

- `architectureRecoveryHandle`：架构恢复检查点只存导航，实际运行与来源由主进程校验（原文：This checkpoint stores navigation only; main validates the actual run and sources.）

### `src/shared/generation-owner-contract.ts`

- `PlanningDraftStanding`：一份情节大纲或章节蓝图恢复稿还算不算可恢复：superseded 是它还缺的章后来都有了正式内容（开跑之后写的）， dismissed 是作者放弃了它。生成还在进行的那份总是 open。

### `src/shared/ipc-channels.ts`

- `narrativeThreadDormantChapterThreshold`：项目级章数阈值：活跃叙事线索多少章后标为休眠（原文：Project-scoped chapter count before an active narrative thread is marked dormant.）

### `src/shared/narrative-thread-generation-pure.ts`

- 只用于证明已存的图谱效果与其原始过滤下标（原文：Only for proving already stored graph effects with their original filtered indices.）
- 只用于证明已存的图谱效果与其原始过滤下标（原文：Only for proving already stored graph effects with their original filtered indices.）

### `src/shared/narrative-thread.ts`

- `NarrativeThreadAssignment`：resolve：写前延后到第 N 章的历史，延后时回收章已直接改成 N，排期不读它。advance：作者指定第 N 章推进，不动回收章。
- `NarrativeThreadSchedule`：线索相对某一章的排期。注入正文时按正在写的章算，线索页按最大定稿章算。 区间数据不可用（导入或手改写坏）时返回 null，调用方只跳过这一条。
- `ChapterThreadTask`：写第 N 章时到期、逾期或作者指定的线索，开写时冻结进章节信息，作为本章硬任务。 恢复和审稿都读冻结值，开写后作者改计划不影响本轮。
- `chapterThreadPanel`：movedHere 是写这一章时本次会话里延后过的线索（线索 id → 延到哪章）。延后前的回收章只有会话知道， 所以只有它们能撤销；作者在别处改过回收章的不再算。
- `parseChapterThreadTasks`：读回冻结的任务，键序与开写时一致，恢复时逐字比对才能对上。格式不对返回 null。
- `writtenChapterThreadTasks`：写稿运行绑定（RunBinding 的 JSON）在作者输入「draft:chapter-info」里冻结的线索任务。没有记录是空列表，记录写坏返回 null。

### `src/shared/planning-recovery.ts`

- `planningRecoverable`：运行侧页、蓝图页横幅与架构页的大纲提示共用的一条判定：这份规划恢复稿还要不要给作者。 续写已完成、本批已原样在正式大纲里、还缺的章后来都有了正式内容、作者放弃了，都不再给。

### `src/shared/plot-outline-checkpoint.ts`

- `SynopsisCheckpoint`：partial_arch.json 里情节大纲的分批检查点字段。
- `synopsis_result`：情节大纲：已确认覆盖至 synopsis_covered_to 的纯正文（不含批次进度行）。
- `synopsis_incomplete`：上一次生成在本批范围内被中断；synopsis_result 为已完成部分。
- `synopsis_covered_to`：最近一次成功批次的结束章（== totalChapters 时全书大纲完成）。
- `synopsis_range`：当前/上次生成批次的范围；断点续写恢复时沿用。
- `synopsis_db_hash`：上次写入 DB 的大纲全文指纹；用于检测大纲是否被手动编辑（防续批覆盖用户修改）。
- `synopsis_body_hash`：与 synopsis_result 精确绑定；旧检查点缺失时由 DB 逐字等价校验兼容。
- `MIN_SYNOPSIS_PARTIAL_PERSIST_CHARS`：少于该字符数视为无保存价值的零碎输出，不落盘、不提供续写。
- `SYNOPSIS_INCOMPLETE_MARKER_ZH`：落库时追加在未完成大纲末尾的可见标记（帮助用户识别与编辑器提示）。
- `synopsisFactsFingerprint`：轻量确定性指纹：绑定大纲赖以生成的源事实，防止旧检查点被续到新上下文。
- `assertCheckpointDbMirrorCurrent`：续批/恢复前校验 DB 中的大纲是否仍是上次生成写入的内容。用户可能直接在 编辑器手动修改大纲（保存只更新 DB）：此时若按检查点前缀拼接会覆盖用户的 修改，必须 fail-closed 并引导显式重新生成。
- `OutlineProgress`：情节大纲写到了哪里：流程脊、架构页的徽标、页头计数与主按钮、生成对话框的默认勾选共用这一个判定。 写到第几章按主进程开跑时的同一判定（plotOutlineNextChapter 内部即 plotOutlineConfirmedPrefix）：正式大纲能紧接第 k 章续写才算只写到第 k 章。 不用检查点的 synopsis_covered_to：重写中间几章后它记的是本批终章，与正式大纲对不上。检查点只用来认出被打断或正在生成的一批。 不能续写时，章节从第 0 或第 1 章起连续写到全书章数（或更多）、每章标题下都有正文就算写完，不看文中留着的分批说明（#1152、#1154）；只有最后一章段内带未完成标记时例外。 可续写的大纲一路续写到全书即算写完，例外：其中有章被作者删了正文时，续写到全书后显示无法续写，补上该章内容即显示已完成。
- `kind: 'interrupted'`：有一批被打断或正在生成；正式大纲还是开跑前的样子。
- `kind: 'partial'`：正式大纲写到第 coveredTo 章，全书 total 章。
- `kind: 'unresumable'`：正文带着分批说明，却既不能从它接着写、章节也没写满全书：检查点没了，或说明与正文对不上（比如末尾多了换行、手动改过）。章节已写满全书、但最后一章段内带未完成标记时也是这一类：最后一章可能被截断。
- 只有第 0 章序章：正文再长也还没开始生成。

### `src/shared/plot-outline-contract.ts`

- `rejectedReply`：停下那一章最后一次的回复（自动生成没写成的那份），不在正文里，只在「原始候选」里给作者看和复制；没有回复时为 null。
- `inFormalOutline`：本批生成完的整段内容现在原样在正式大纲里。来源变了以后，正常保存过的一批与正式保存被拒的一批在游标和写回状态上一模一样， 只有看正式大纲才知道作者要不要从本批起始章重新生成；只比章号不够，重写已有的章时旧大纲早就写到了那里。
- `kind: 'stopped'`：source-invalid：开跑时冻结的大纲按现行规则无效（升级前开跑、章节乱序或重复），只能读出与复制，不能续写或写回。
- `confirmedPrefix`：冻结大纲按现行规则无效（cursor 为 stopped/source-invalid）时为 null：没有可续写的前缀。
- `plotOutlineCoverageNote`：分批生成没写满全书时，应用写在大纲末尾的覆盖说明。写入、续批校验与清理旧说明都从这一句出发。
- `COVERAGE_NOTE_LINE`：任意章数的一行覆盖说明，由 COVERAGE_NOTE 生成，改措辞时识别随之更新。
- `PlotOutlineRangeSource`：正式大纲里决定一批范围能否开跑、会替换哪几章的三项事实；主进程 begin 时取自 project_core。
- `PlotOutlineOrderIssue`：章节条目要按章号严格递增：同一章出现两次，或作者调乱了顺序，按位置截取的前缀与尾部会丢章或重复。
- `entry`：第 0 章（序章）也是合法章号
- `plotOutlineSourceInvalidText`：开跑时冻结的大纲来源无效、任务不能续写时给作者的说明；恢复稿入口与「断点续写」共用同一份措辞。
- `next`：开头的第 0 章（序章）是合法前缀；chapterOrderIssue 已保证它只出现一次且在最前。
- `PlotOutlineRangeEffect`：这一批交给主进程会怎样：invalid 为 begin 时 plotOutlineConfirmedPrefix 会拒绝；overwrite 为替换已有的第 from–to 章 （没有按章标题时 whole 为整份替换），其余章节由 renderPlotOutlineRange 原样保留，prologue 为开头有第 0 章序章（同样保留）； continue 为紧接已有章节往后写，after 为 0 即接在序章之后。
- `plotOutlineLastChapter`：已有大纲按章标题写到的最后一章；没有按章标题时为 null。只有第 0 章序章时为 0。
- `plotOutlineNextChapter`：下一批的默认起始章：已有大纲能紧接着往后写时取最后一章的下一章，否则从第 1 章起。
- 续写判定与写回的作者前文（#1159）：第一个章标题之前的内容都算作者前文，不要求是标准标题「# 情节大纲」「# Plot Outline」，作者改标题、删标题、在标题前加字或删掉标题后的空行都不影响续写。续写判定只看章节结构和文末的分批说明：从首章到文末须逐字是「章节 + 空一行 + 写到上一章的说明」。续写写回（含 withAuthorAppendedChapters 的规范形态）把文末旧说明换成新章和新说明，作者前文逐字保留，不再补标准标题。已确认前缀在全文以标准标题开头时不含标准标题，否则含作者前文。仍写标准标题的只有三处：新建大纲、没有按章标题时整份替换、只有序章时从第 1 章写。
- `withAuthorAppendedChapters`（#1140）：只在原判定拒绝时才试：整份大纲能拆成「原判定认可的分批大纲」加「紧接其后、逐章合格的手写章」（分批说明在手写章之前或仍留在文末），就按规范形态重排后再走原判定，续写写回时换成新说明。原判定放行的大纲一律不经这一步，拆不出来就保持原判定的拒绝。这一步先把整份大纲的 CRLF 统一成 LF 再拆，重排结果和续写写回的大纲都是 LF；分批大纲部分不能有章号超过说明所写的章。 「逐章合格」只看章节结构（章号连续、接在说明所写的章之后、过 validPlotOutlineEntry），不在手写章正文里认说明行：正文出现分批说明字样（引用、抄录或改过的说明）都按正文原样保留（#1157，#1146 两次判定「程序认不全作者大纲里的说明行」）。文末那一行若逐字等于程序为更早一章写的说明，先不动它、按原位置找分批边界，它就算末章正文原样保留；只有这样拆不出来时，才按上面「分批说明仍留在文末」把它当作程序的尾标去掉，从它写的那一章之后拆。唯一的字样例外是未完成标记：它表示该章可能被截断，手写章含它时保持原判定的拒绝。
- `withPlotOutlineCoverageNote`（保存恢复稿的兜底，#1167）：只去掉程序在恢复稿文末写的那一条说明，再补写到第 to 章的那一条；全书已写完时不补。「程序写的那一条」只认结构：程序按打开恢复稿时的 progress 重新渲染恢复稿，渲染写到第 n 章（停在章组内时 n 是组末章），程序在文末空一行写的就是「写到第 n 章」那条说明。作者稿文末与它逐字相同、各自隔着空行的连续段不少于恢复稿时才删一条；作者删过或改过它、或把同样一行紧贴在正文下面（不空行）时都不删。其余行不论像不像说明都逐字保留，不按字样清理。基准用打开时的 progress，是因为编辑器里的文字是按它渲染的；打开后生成又往前写了，刷新得到的 progress 只用于校验。恢复稿文末是源稿带过来的更早章说明时不删只补：它与作者在末章末尾抄的同样一行逐字相同、位置也相同，分不开；代价是这种大纲保存后旧说明留在末章正文里，不丢字。
- `stripStandardTitle`：去掉第一个章节标题之前的那一行标准标题（可能写在作者前言之后、可能是 CRLF 换行）；其余前置文字原样保留。
- `renderPlotOutlineRange`：只替换显式提交的章节范围，保留周围来源文本（原文：Replace only the explicitly committed chapter range; keep the surrounding source text.） 例外（#1151）：withAuthorAppendedChapters 放行的大纲，按原样写回后若不再能续写（比如重写分批说明前一章时把夹在中间的说明一起换掉），改在它的规范形态上写回，旧说明移走，文末换成末章的说明。 原文经「说明夹在手写章之前」一支认可、且本次重写范围含说明所在的分界章时，不看写回结果，直接在规范形态上写回（#1161）：重写分界章就是换掉说明的位置，原位写回后续写只能靠新文本里剩下的说明行重新划分界，末章末尾逐字抄录的更早章说明、新正文末尾逐字写的同章号说明都会被当作程序说明去掉；规范形态里它们是章正文，逐字保留。只看重写范围这一结构事实，不比较写回前后的认可结果，空白、换行与缩进的差异不影响判断。其余 #1151 情形是否改用规范形态由本次真实写回的结果决定，同一范围换一份正文可能得出另一种形态，所以作者保存恢复稿时（validPlotOutlineAuthorPrefix）两种程序写回形态都接受；只有 withAuthorAppendedChapters 放行的大纲才有第二种形态，其余大纲的保存校验不变。#1161 规则是无条件例外：重写范围含分界章时写回只有规范形态一种，保存恢复稿也只接受这一种；保存终点不是大纲里现有的最后一章时，作者删掉恢复稿文末的新说明（即原位换章的形态）会被拒绝，提示写明文末的分批说明要保留，补回那一行即可保存；保存终点是大纲里现有的最后一章时，保存兜底补回终点的说明，末章末尾的抄录逐字保留（#1167）；作者删掉的若是源稿带来的文末旧说明，兜底同样补回终点说明，保存结果与没删时相同。「范围含分界章」按开跑时定的生成范围（progress.range）判断，恢复稿渲染与保存校验同一口径，不看恢复稿渲染到哪一章，也不看作者选的保存终点：只生成到分界章之前就停下时，恢复稿一开始就是规范形态，说明显示在文末，文中没有可删的中间说明；与原位形态相比只是说明从中间移到文末、只动空白，不改字符。作者把终点改到分界章、改写分界章后保存，续写仍保留末章抄录。 已知后果：规范形态写回只动空白，不改字符。大纲里有 CRLF 时（整份 CRLF，或章正文含 CRLF 而标题与说明是 LF），重写分界章后范围外各章的换行变成 LF；大纲已写满全书时重写分界章，末章标题前的缩进和章与章之间多出的空行也会去掉。编辑器与程序写的标题、说明只有 LF（#1153）。 已知限制：作者自己把说明句逐字抄在章末、抄的章号又让这一行能当作分界说明或文末尾标时，续写仍把它当程序说明去掉。例如中间说明后的手写第 4 章末尾抄第 4 章的说明；文末尾标之前的第 4 章末尾抄第 4 章的说明；大纲里没有程序说明、共 5 章、第 5 章末尾抄第 3 章或第 5 章的说明（抄第 5 章时与程序写的尾标逐字相同）。文本里没有来源信息，靠字样区分程序说明与作者抄录已两次判为同一前提（#1146、#1156），不在此修。模型在新正文里逐字写出说明行是同一形态，在接受模型产物时处理（#1164）：derivePlotOutlineCursor 不接受有任一整行（去掉行尾空白后）等于说明模板的章，章号与全书章数不限，中英两种都算，改走 compact 重试；两次都这样就停在重试用尽，第二次的回复留在「原始候选」。只拦整行：行内引用、行首缩进、改过字的说明照常接受，实测这些续写不丢。这条只用于模型产物，作者手写章的判定（validPlotOutlineEntry）不变。
- 已有章节都在第 1 章之前，只能是第 0 章序章：作者原文逐字留在前面、新章接在后面，按续批要求的形式重建标准标题与覆盖说明。 自定义顶层标题与其他前置文字一样算作者原文保留；原有的标准标题行不再带入。序章末尾的说明句按作者原文保留（#1167）：只有序章的大纲里，程序从未在那个位置写过说明，那一行只能是作者写的或作者删章后留下的；留下的旧说明也不删，留在序章正文里。
- `mergedEntryCutAt`：旧大纲里被第 chapter 章从中间切开的合并条目（如「第4–5章」）。
- `plotOutlineRecoveryDraft`：恢复稿正文只放连续写好的章节；停下那章的回复不进正文，见 rejectedReply。
- 来源无效时拼不回正式大纲，只留已生成的章节供复制。
- `plotOutlinePrologue`：开头的第 0 章序章条目（到下一章标题为止，末尾的说明句按原文带上，与写回保留的序章一致）；没有序章时为空串。
- `accepted`：从第 1 章起的一批没有已确认前缀，但序章原样保留在最前（renderPlotOutlineRange），模型写第 1 章时要看到它。
- `modelConfirmedPrefix`（#1171）：发给模型的已接受前缀（首次与 compact 重试同一份）。只看本次范围之前的那部分（切到第 from 章标题前，统一成 LF）：它本身能原样续写，说明就是文末那条；它是 withAuthorAppendedChapters「说明夹在手写章之前」形态，说明就是分界章后那条。按原文偏移只去掉这一段说明和它后面的分隔，只去一段，其余逐字照发（CRLF、缩进不变）。范围之后的章不影响判断：它们是否合格（只有标题、未闭合围栏、超出全书章数），以及文末是否已有当前说明，都不看。程序重写过分界之后的章，文末会换成新说明，整份大纲就能原样续写，但中间那条仍是程序写的。只改提示，progress.confirmedPrefix、写回、续写与保存校验都不变。不去掉时模型常把这一行抄进新章，被 derivePlotOutlineCursor 拒收，两次都抄就停在重试用尽。作者在说明前又抄一条时留下作者那条；作者把说明紧贴在正文下一行（不空行）时照发。已知限制：作者在分界处只抄了一条、章号相同、隔空行的说明（包括大纲文末另有当前说明的情形），与程序那条逐字同位，也和程序写回的结果逐字相同，分不开，同样不发给模型；作者原文不受影响。

### `src/shared/recovery-actions.ts`

- `editorCanContinue`：主进程决定列不列、运行侧页决定按钮能不能点，都按这里判断，两边不会对不上。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/__tests__/architecture-service-status.test.ts`

- executeChapterOutline 提交后 saveNavigation(outline, true) 写下的检查点。

### `src/services/architecture-service.ts`

- `readArchCheckpointWithOutline`：读架构生成的分批检查点 partial_arch.json；没有、读不到或读失败都按没有检查点（undefined）。 大纲恢复稿已不再给作者时，去掉检查点里 synopsis_ 开头的部分，免得各处仍把它当成被打断的一批。 把判定用的那次读取一并交回（未读或读失败为 null），调用方不要再读一次，否则两次读到的判定可能不同。
- `archOutlineSource`：作品核心里情节大纲的范围来源：章数与写作语言以作品核心为准，作品核心读不到时用作品设置。
- 长度 > 50 才算真正已生成，前端可以直接用长度判断
- `checkArchConfirmed`：流程脊的架构四节是否已确认：与架构页徽标同一判定（judgeArchCore），角色名单要结构化名单就绪。

### `src/services/architecture-step-selection.ts`

- `archSectionHasContent`：一节有没有内容：去掉空白后不为空，作者写的短内容也算（要显示出来，生成时会被覆盖）。
- `judgeArchCore`：前提、世界观、情节大纲三节「有内容」与「已确认」的唯一判定，架构页、架构文档页的生成对话框与流程脊共用；角色名单由调用方按名单是否就绪补上。 有内容见 archSectionHasContent。 已确认：有内容，且前提、世界观超过 50 字，情节大纲按分批进度写满全书。
- `ARCH_STEP_NAMES`：架构四节的名字（中、英）。架构页、生成对话框、提交提示与单节文档标签共用这一张；名单页的图形视图叫「关系图谱」，不与名单混名。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/run/__tests__/outline-recovery-guide.test.ts`

- `cells`：已保存 × 写状态 × 续写状态 中主进程真会给出的组合；各格写明作者该做什么。
- 提示叫作者点「继续生成」时它就是主按钮；说不能继续时没有主按钮。

### `src/components/run/run-recovery.ts`

- `OutlineRecoveryGuide`：大纲恢复稿在（已保存 × 写状态 × 续写状态）表里的哪一格，以及这一格给作者的说明和主操作。
- `planningRemainingText`：恢复稿编辑器顶部的待完成范围；只剩一章时与标题一样写「第 6 章」。
- `outlineSourceInvalidNote`：升级前以现行规则判无效的大纲开跑、不能继续的大纲恢复稿：说明是重复章号、乱序还是章号与范围对不上；不是来源无效时为 null，由调用方用通用说明。
- `outlineSourceChangedBlocked`：大纲恢复稿因来源（模型设置、作品设定、提示词模板或写作 Skill）已变而被封锁写回。
- `outlineSourceChangedNote`：来源已变的大纲恢复稿：只能查看或复制；正式大纲还没有这一批时（含最后一章生成完、正式保存被来源检查拒绝） 要从本批起始章重新生成。其余情况为 null。

### `src/components/stage/PlanningRecoveryFrame.tsx`

- `PlanningRecoveryFrame`：大纲与蓝图恢复稿共用的骨架；样式沿用蓝图页的 `.stage-bp*`。

### `src/components/stage/architecture/ArchitectureSection.tsx`

- `CandidateNotice`：候选与续写的提示条：世界观或大纲生成到一半停下时，未完成的候选不写入正式内容，作者可以看、复制或接着写。
- `restart`：来源已变的恢复稿不能写回：主动作是从本批起始章重新生成，打开恢复稿只作查看。
- `OutlineNotice`：大纲的状态提示：被打断、分批生成还有没写到的章，或正文带分批标记而检查点已对不上。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/db-controller.ts`

- `blueprints`：============================================================ 2. blueprints — 章节蓝图 ============================================================ 失败时已有的蓝图都还在：upsert、delete 各是一条语句，批量写、按范围提交、清空各在一个事务里。

### `electron/repositories/blueprint-repository.ts`

- BlueprintRepository — 章节蓝图 (blueprints 表) 取代旧的 chapter-repository.ts，管理章节的规划元数据。
- `newCharacterCandidates`：候选角色指本蓝图首次引入、之后还将反复出现的重要角色。（原文：Important recurring characters first introduced by this blueprint.）
- `relationshipHints`：新生成的关系不入可编辑蓝图表，范围提交须将它保存到不可变回执以重放角色同步。（原文：Relationship payload from the just-generated blueprint. It is not part of the editable blueprints table; an atomic range commit retains it in the immutable operation receipt so character sync can be replayed.）
- `retainedByFillEmpty`：只出现在回执里：fill-empty 没有改动这一章，提示要往前找真正写入它的回执。
- `characterSyncInput`：重放角色候选同步使用提交时已冻结的生成事实。（原文：Frozen generation facts required to replay character-candidate sync.）
- `characterSyncOperation`：提交后的角色同步工作项须能跨渲染层或应用重启继续执行。（原文：Durable post-commit work item; it survives renderer/app restarts.）
- `committedOperationReceipt`：提交之后作者可以改、可以删这些章的蓝图，所以快照取当前还在的行，不要求范围完整。
- `planningContent`：这两列由定稿写入，不是规划内容。
- 返回判定函数：这一章现在的规划内容是否就是 afterMs 之后某次正式提交写进去的那份。committed_at 只到秒，同一秒不算。
- 被检查的内容和回执不同的章不返回：提示不再代表作者的安排。比的是传入的内容，写章前它可能是未保存的表单。 按 rowid 而不是 committed_at 排序：后者只到秒，且排在回执正文之后的列，排序要读穿整份回执。
- 回读已提交范围只查询操作账本和当前绑定的范围、同步证据，不产生新效果。（原文：Pure read-back of the operation ledger and its currently bound range/sync evidence.）
- 完整逻辑范围只提交一次，并在同一事务内回读验证后返回收据。 fill-empty 在提交事务里重读：此刻已有蓝图的章保持原样，只写还没有蓝图的章。
- 已确认操作重放只读，新增效果必须在写事务内复验冻结来源。（原文：An acknowledged operation is read-only on replay. New effects must revalidate frozen sources inside this same write transaction.）
- 只补当前没有蓝图的章，已有的章不动。补的是提交时记下的那份，角色同步的证据才对得上。
- 待办的角色同步工作须持久化，以便应用重启后续办。（原文：Lists durable post-commit work that can be resumed after an app restart.）

### `electron/repositories/blueprint-suggestion-repository.ts`

- `BlueprintSuggestionRepository`：建议表没有运行号列：suggestion_id 取「运行号:章号」，同一次检查重放时只补缺的行，作者处理过的行不会被改回。

### `electron/repositories/narrative-thread-repository.ts`

- `moveTargetEnd`：延后和撤销改回收章都走这里。onlyFrom 不为 null 时，回收章已不是它（作者改过）就不动。
- 撤销延后时还原 restoreEndChapter；回收章已被作者改成别的章就只删记录。
- 写第 N 章参考的线索：逾期、到期、区间内的必选，区间未到的只在名字命中时选；逾期最久的排最前。状态和事件只算第 N 章之前定稿的章。

### `electron/services/__tests__/main-generation-model-change.test.ts`

- 已接受的第 1 章仍在恢复稿里，不会因为拒绝而丢失。

### `electron/services/__tests__/main-generation-owner.test.ts`

- `saved`：旧版本照当时的规则存下了作者对第 3 章的编辑：回执与正式大纲一起落库，渲染端的快照还停在待确认。

### `electron/services/main-generation-owner.ts`

- `planningSuperseded`：拿不准就列出：多列的一份作者能自己放弃，误藏的一份作者根本不知道还在。 导入原稿的 fill-empty 提交会把原有行原样记账，所以还要求这一章开跑以后确实变过。 大纲只认这次运行的正式写入；升级前写入的没有这一笔，退而看这一批原文是否还在正式大纲里。
- `writeState`：source-invalid 只出现在情节大纲任务上
- `findBlueprintRecovery`：蓝图页挂载时要的那份：最新一个还没写完的章节蓝图恢复稿；只读章节蓝图运行，读不出的跳过，不挡更早的恢复稿。 判定同 planningRecoverable，不可恢复的跳过，找更早的。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/dialogs/use-architecture-confirm-form.ts`

- `ArchStepMark`：每节在本次生成里的结果：已有内容且勾选为覆盖，未勾选为保留，还没有内容为新生成。 情节大纲按主进程的判定（plotOutlineRangeEffect）：替换已有的章为覆盖，紧接已有章节往后写为续写，后台会拒绝的范围为无效。
- `synopsisSource`：数据库里的正式大纲，主进程开跑时拿它判定范围；未保存的编辑不算。
- `resetChecked`：每次弹窗打开时重置选中状态；续批入口只勾情节大纲并预填起止章：同批再生成别的节会改变大纲的源事实，续批会被后台拒绝。 其余入口的大纲范围默认接着已有大纲往后写，接不上时从第 1 章起
- `outOfBounds`：超过单批上限或全书章数的范围，主进程开跑前就会拒绝，对话框里直接判无效。
- `synopsisEffect`：这一批交给主进程会怎样；范围本身不完整或越界时为 null，由提交时的范围校验报错。

### `src/components/editor/ArchFileViewer.tsx`

- 分批检查点只用来认出被打断的一批；读不到时与架构页一样按没有检查点判定。 名单视图的 hook 只在角色页启用，其他文档页要直接读库，否则就绪的名单会被当成新生成并默认勾选重写。

### `src/components/editor/use-architecture-overview.ts`

- `kind`：规则：可见合成读不到时不能遮住已从检查点读出的候选，每类候选单独吞错读取（原文：A failed main read must not hide the independently readable legacy candidate.）
- `handleResumeSynopsis`：从上次输出长度中断的检查点继续生成情节大纲（断点续写当前批）
- `handleContinueOutlineBatch`：续批入口：打开生成弹窗并预填下一批范围（从 coveredTo+1 起，默认带本批上限， 上限可在弹窗内调整）。避免一次请求剩余全部章节再次触发超长输出。
- `recoveryFailed`：正文带分批说明、主进程却已不能紧接续写，章节也没写满（多半手改过）：续写按钮用不了，在对话框里从最后一章起选范围即可接着写，不用先删说明行；有章只有标题时要先补上内容。

### `src/components/editor/use-chapter-blueprints.ts`

- `openPlanningRecovery`：打开蓝图恢复稿，以点击时主进程的最新判定为准。

### `src/components/run/run-failure.ts`

- `canResumeOutline`：情节大纲生成被截断且已完成部分已保存：可以从断点续写。
- `canRestartOutline`：情节大纲途中来源被改：同一运行不能恢复，只能到架构页从本批起始章重新生成。
- `useResumePlotOutline`：从断点续写情节大纲：已完成部分已存为不完整大纲，这次让模型接着末尾写。

### `src/components/run/use-run-recovery.ts`

- `setRecoveryAbandoned`：规划恢复稿还挂在蓝图页横幅和架构页提示上，三处一起重读。

### `src/components/stage/blueprint/use-blueprint-recovery.ts`

- `useBlueprintRecovery`：蓝图恢复稿标签的数据与两项操作：保存恢复蓝图（只写本地，按冻结的提交快照重试）与继续生成缺少的章节。 会话在标签挂载时冻结：作品换了或重新打开后，保存与继续都拒绝，提示作者重新打开恢复稿。

### `src/services/workflows/__tests__/plot-outline-source-changed.test.ts`

- `arrangeOutlineRejectedAtChapter7`：与用户现场一致：第 6–10 章一批，第 6 章已接受，正要请求第 7 章时主进程拒绝。
- 运行侧页直接显示这段原因，口径与架构页的恢复稿提示一致：恢复稿不能覆盖正式内容。

### `src/services/workflows/architecture-workflow.ts`

- `resumeSynopsis`：从上次输出长度中断的检查点续写情节大纲（工作流只包含 synopsis 一步）。
- `resumeWorldBuilding`：从上次输出长度中断的候选续写世界观（工作流只包含 worldbuilding 一步）。
- `expectedRecoveryHandle`：恢复句柄必须对应作者在界面选中并确认候选的那一次运行。（原文：The exact run whose confirmed candidate the author selected in the UI.）

### `src/services/workflows/commands/__tests__/plot-outline-batch.command.test.ts`

- `projectAPath`：情节大纲批次状态机： - 完成必须有本批完整正文覆盖；可选进度行不得与本批冲突； - 断点续写 fail-closed（无有效检查点 / 指纹不符绝不退化为覆盖生成）； - 分批连续续写（from = coveredTo+1），已确认前缀永不覆盖； - 检查点绑定源事实指纹。
- `truncated`：模拟网关在输出上限把截断报成 stop：内容只写了两章，没有批次完成进度行。
- `checkpointWrite`：部分内容已自动保存（检查点 incomplete=true + 范围 + 指纹；DB 带未完成标记）
- 前缀保留、新段追加、最终覆盖到全书
- `shortBody`：请求 1–100 章，模型正文只写了一小段却谎报 80–100：严格校验 from/to 后必须拒绝。
- `firstBody`：第一轮返回了超过阈值的有效正文且 finishReason=length；第二轮（自动续写） 请求抛网络错误。此前会丢掉首轮内容，现在应保存并可断点续写。

### `src/services/workflows/commands/architecture.command.ts`

- `world_building_partial_result`：世界观输出达到长度上限时保存的未完成候选；不写入正式 worldbuilding。
- `world_building_facts_fingerprint`：候选赖以生成的输入指纹；项目事实变化后禁止自动续写。
- `world_building_db_hash`：候选创建时正式世界观的指纹；避免恢复时覆盖后来编辑的完整成果。
- `world_building_step_guidance`：候选实际使用的作者步骤指导；恢复时沿用，不读取新输入。
- `synopsis_facts_fingerprint`：大纲赖以生成的源事实指纹；源事实变化后禁止续写旧检查点。
- `synopsis_step_guidance`：本批实际使用的作者步骤指导；恢复必须沿用，不读取新输入。
- `PlotOutlineResumeAvailableError`：情节大纲生成被输出长度等原因中断、且已完成部分已自动保存时抛出的错误。 运行侧页凭 recovery 给出「继续生成情节大纲」；码是中断的原因。
- `PlotOutlineSourceChangedError`：情节大纲生成途中，冻结的来源（模型设置、作品设定、提示词模板、写作 Skill）被改动，主进程拒绝了下一章或正式保存。 同一运行无法恢复，运行侧页凭 recovery 给出「去架构页重新生成」入口；码仍是主进程给的原因。
- `recoverableWorldBuildingCandidate`：返回可供查看、复制或续写的世界观候选；候选不是正式世界观。
- `plotOutlineProgressLine`：批次进度行的双语模板，仅辅助定位本批范围。完整覆盖本批后可附上该行； 缺少进度行不代表截断，附带时范围必须准确，完成判断仍以正文覆盖为准。
- `stripPlotOutlineProgressLine`：从已确认正文中移除批次进度行（成功批次落盘前剔除）。
- `sourceChangedMidBatch`：口径与架构页的恢复稿提示（run-recovery.ts outlineSourceChangedNote）一致。
- `synopsisBatchInstruction`：「本批生成范围」指令：批次可任意处于第 from–to 章。当 from > 1 时模型 必须从已有前缀（seed）末尾自然衔接继续写；to < total 时剩余章节只允许 一行占位概览，等待后续批次补齐。
- `assertPlotOutlineBatchComplete`：正常结束后以正文覆盖为准；可选自报进度不能与本批冲突。
- `resumeSynopsis`：从上次中断点续写当前批次（需要有效检查点：incomplete=true 且指纹匹配）。
- `synopsisRange`：本次生成范围 [from..to]；缺省 = 第 1 章到全书（显式覆盖重写）。
- ---- 断点续写：无有效检查点必须 fail-closed，绝不退化为覆盖生成 ----
- 覆盖重写（显式发起）或首次生成。若只覆盖到一半会静默丢弃 第 to+1–coveredTo 章的已确认大纲 → 拒绝，要求续批或全量重写。
- 连续续批：不得跳跃、不得重写已确认前缀、源事实不得变化
- `interruptedContent`：===== 有界生成：seed 续写 + 自动续写；任何失败先交出已合并文本 =====
- `persistAndRaiseResume`：中断/机械校验失败时：落盘已完成部分并抛出可续写错误
- `confirmedBody`：===== 完成校验：正文必须完整覆盖本批；附带进度行时也必须与范围一致 =====
- `previousPartial`：===== 落盘：先写检查点（权威进度 + DB 镜像指纹），再镜像到 DB 正文 =====
- 全书完成的「全流程」运行（前提+角色+世界观+大纲一次做完）才清理检查点文件； 分块/续批运行保留检查点供后续批次与断点续写使用。
- 来源无效时没有可写进检查点的前缀，先给与恢复入口相同的说明；其余停止原因照常先写检查点。
- `code`：最后一章生成完、正式保存前来源变了：主进程在保存这一步只报通用码，不分模型还是其他来源。
- 主进程拥有的中断候选不改正式大纲正文。（原文：Main owns interrupted candidate text; formal synopsis remains unchanged.）

### `src/services/workflows/commands/directory.command.ts`

- `DirectoryPartialCommitError`：蓝图运行即便最终失败，已原子采用且通过完整校验的前缀仍可有效。（原文：A failed run may still have one atomically adopted, fully validated prefix.）

### `src/services/workflows/commands/generate-draft.command.ts`

- 无 Markdown 标记的大纲章标题也必须使用正式大纲的显式标题分隔符。（原文：Bare headings must use the production outline's explicit title separator.）
- `synopsisForDraftChapter`：明确分章的大纲只取当前章并保全整节，结构歧义或无法定位时保留原文，以免猜测丢失事实。（原文：Project an explicitly chapter-structured synopsis onto one chapter without cutting any selected section. Ambiguous or unlocatable structures stay verbatim so author facts are never discarded on a guess.）
- 引用示例中的类章标题不应被当成正式分章边界。（原文：Quoted examples can contain chapter-like headings; do not interpret them.）

### `src/services/workflows/creative-workflow-launcher.ts`

- `resumeSynopsis`：从输出长度中断的检查点续写情节大纲。
- `resumeWorldBuilding`：从输出长度中断的候选续写世界观。

### `src/services/workflows/directory-character-sync-recovery.ts`

- `retryDirectoryCharacterSync`：仅重放选中的已提交操作，冻结输入从 SQLite 读取，保证重启后不会丢失或悄然改变。（原文：Replays one durable post-commit operation. The frozen input always comes from SQLite, so a renderer/app restart cannot lose or silently alter it.）

### `src/services/workflows/directory-workflow.ts`

- `continueDirectoryOperationId`：续写必须用作者选中的已提交进度标识，不得推断最近运行。（原文：Exact committed progress selected by the author; no inferred latest run.）
- `terminalDirectoryProgress`：只追踪显式运行链，包括在新会话代数下重新准入的运行。（原文：Follow only the explicit run chain, including a run re-admitted under a new epoch.）

### `src/services/workflows/workflow-main-generation.ts`

- `restartHandle`：作者明确继续时主进程关闭原运行，只为尚缺范围重新准入。（原文：Explicit author continuation; main closes the original and admits only its missing range.）
- 主进程按设计拒绝续写来源无效的大纲任务，只给错误码；换成与恢复稿入口相同的说明。
