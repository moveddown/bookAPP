# 编辑器文字与写作界面的行为约定

2026-11-27，注释清理（#852）第 5 个 PR（src/components）。

## 背景

`src/components/editor/**` 提供正文与设定文档的 CodeMirror 编辑、续写插入、段落缩进、Tab 行为、修稿合并与蓝图草稿账本。注释写着缩进为什么只是显示、Tab 为什么插入 em 空格、键盘用户怎么走出编辑区、合并怎么对齐段落，这些决定只靠函数体读不出来。

## 决定

正文内容与显示分离：首行缩进由样式完成，不改正文；分节线与标题行不是段落。Tab 在正文里插入两个 em 空格，键盘用户先按 Esc 进入 tab-focus 模式才能移出，中间按别的键或失焦就恢复插空格。续写作为独立段落接在选区末尾，缩进与换行照抄选区附近的正文；设定文档是 Markdown，缩进与空行是结构，只去首尾空行。修稿合并按段落相似度对齐，合并结果就是各段文字按顺序以换行连接。下面按文件列出各条口径。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/editor/continuation-insert.ts`

- `continuationInsert`：续写接在选区末尾，作为独立的段落：段间换行与段首缩进照抄选区附近的正文。 返回要替换的范围（选区末尾两侧的换行）和替换成的文字。
- `midParagraph`：选区停在段中：段里剩下的文字另起一段，去掉它开头的空格，下面补上段首缩进。
- `body`：设定文档是 Markdown，缩进和空行是结构，只去掉首尾空行。

### `src/components/editor/live-preview.ts`

- 限制：只有开头 16 KiB 参与页面首字下沉的判定（原文：ponytail: only the opening 16 KiB participates in the page drop cap.）

### `src/components/editor/merge-segments.ts`

- `simFromFreqs`：从预计算的频率 map 计算相似度（避免重复创建 Map）
- `alignParagraphs`：基于相似度的 DP 段落对齐（性能优化版） 预计算所有频率 map，避免 DP 循环中重复创建

### `src/components/editor/paragraph-indent.ts`

- `NOT_PARAGRAPH`：分节线与 # 标题行不是段落：整行只有分节符号与空白、符号至少 3 个（---、* * *、＊＊＊、※※※、◇◆◇、———、·····、～～～ 一类）。 「——他说」这样以符号开头的正文仍是段落。
- `paragraphIndent`：段落首行缩进两字只是显示：给以文字开头的行加 cm-indent，由样式缩进，正文内容不变。 已经以空格开头的行（作者用 Tab 插入了 em 空格，F-188）不再叠加一次；分节线与标题行不缩进。

### `src/components/editor/prose-tab.ts`

- `proseTab`：正文里 Tab 插入两个 em 空格（U+2003，2em 正好是中文首行缩进两字，不依赖 CJK 字体），键盘用户因此出不去编辑区： 先按 Esc 打开 CodeMirror 的 tab-focus 模式，下一次 Tab 或 Shift+Tab 就按正常焦点顺序移出、不插空格； 中间按了别的键或编辑区失焦就关掉，Tab 恢复插空格。CodeMirror 自带的 Esc 只开 2 秒，这里不限时。 Esc 本身不拦，搜索框、沉浸写作等对 Esc 的处理照旧。
- 排在按键绑定之前：方向键等被绑定处理掉的键也要关掉 tab-focus 模式

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/services/editor-inline-generation.ts`

- `textAfter`：选区后最前 maxChars 字，截到其中最后一个句末；截过就标明后面还有，免得模型把摘录末尾当成章末。
- `occurrence`：同一段原文在章里出现不止一次时，批注针对的是第几处。
- `followingOpening`：有后文的续写插在中间，后文第一句就是停止点；选区在末尾时没有。

### `electron/services/generation-source-binding.ts`

- `editorInlineContext`：重建时从清单带回，沿用开跑时冻结的材料。
- `editorInlineOriginEpoch`：主进程冻结选区操作初始身份，以便丢失响应后跨恢复定位。（原文：Main freezes the initial identity for lost-response navigation across resume.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/editor/ArchFileViewer.tsx`

- `ArchFileViewer`：架构文件编辑器（Markdown 文件 WYSIWYG 编辑） - 使用 CodeMirrorEditor（document 模式）+ hideStatusBar，底部栏信息整合到本组件工具栏 - 脏状态通过比较内容字符串判断，不依赖 onChange 时机
- `currentContentRef`：编辑器当前内容（用 ref 而非 state，避免每次键入都重渲染导致光标跳末尾）
- 传给 CodeMirrorEditor 的初始内容（只有『外部重载』时才更新，不随用户键入变化）
- `handleChange`：内容变化回调：更新 ref，不触发重渲染，避免 content prop 回传导致光标跳末尾
- `handleReload`：从 DB 重新加载（AI 生成后刷新用）
- CodeMirrorEditor document 模式，隐藏底部栏（信息已整合到上方工具栏）

### `src/components/editor/CodeMirrorEditor.tsx`

- `chapterNumber`：章内正文才有；有它时选区生成带上本章材料。
- `recoveryNonce`：同一运行再次请求恢复时换一个值，让读取失败后的再一次请求重新读取。
- `fitContent`：编辑器随内容长高、不自己滚动，由外层页面一起滚动（单章视图的纸面）。
- `stickyTopInset`：外层滚动容器顶部被吸顶内容挡住的高度，滚动定位时让开。
- `paragraphIndent`：段落首行缩进两字（只是显示，见 paragraph-indent）。
- `annotationSlot`：批注面板的停靠位置；不给时停在编辑器右侧，给 null 时不显示。
- `onAnnotationAdded`：first：这是第一条，批注面板刚出现。
- `onAnnotationsCleared`：批注从有到无。卸载不算。
- `onAnnotationRevisionChange`：preview：生成中或停在预览；review：审阅盖住正文；null：没在进行。预览气泡看不见时才有 reveal，调用后滚回原处。
- `selectionBubbleTop`：圈选一大段并向下滚动、选区顶部滚出视区时，气泡悬浮在视区顶部边缘，直到选区底部也滚出视区。
- `lastEmittedContentRef`：避免状态回路
- 内容经由外部变动（例如打开新文件）
- `observer`：同步重排，内容长高的这一帧绘制前就夹紧到位，不先画在视口外。
- inView 由随后的 updatePosition 测出，测出前不发回执。
- `settingsOpen`：看得见才回执；卸载不回执，运行留在侧页。
- `batchPending`：空串加报错是生成失败、没有可处理的结果，不再算进行中。
- 交由下方的 useEffect 进行精准防越界座标计算与位置同步。
- `scrollDOM`：随内容长高时滚动的是外层页面，选区是否还在可见范围要按那个滚动容器算。
- `bottom`：选区末尾不在渲染范围内时一定在起点之下，按延伸到无穷远处理。
- 初始化计算需要等待 CM 渲染映射完成，确保获取到正确的 DOM Range
- `fontSize`：prose/document 都是写作场景，使用写作字体 其他模式（如代码等）继承父元素 UI 字体
- 汉化 Search / UI 文本（涵盖官方大小写所有变种）
- 备料期间换了章、作品或又点了一次：这次的材料作废，什么都不发。
- `cmBasicSetup`：固定 basicSetup 内存引用，防止 React 每次渲染生成新对象导致内部扩展被重载（搜索框消失的罪魁祸首） 正文不要补全：打字后补全请求还没结束时，它的键位表会先把 Esc 吞掉，「先 Esc 再 Tab」就移不出编辑区。
- 全局捕获 Ctrl+F 实现搜索框 Toggle（解决搜索框内焦点时快捷键失效的问题）
- `scrollParentOf`：最近的会纵向滚动的祖先；随内容长高的编辑器靠它判断选区是否滚出了可见范围。

### `src/components/editor/InlineAnnotationReview.tsx`

- diff 按 UTF-16 切分，会把扩展区汉字的代理对拆在相同与修改两边。
- <button> 是原子行内盒，整段修改无法在中间断行，所以用可聚焦的 span
- 对勾与操作区是原子盒，浏览器会在其前后断行；末字不放进可断区，才能与它们和句读一起换行

### `src/components/editor/review-checklist.ts`

- `quote`：引用的原文片段（有问题时提供）
- `reviewSession`：审稿报告的确认快照与会话键：会话键只在底层不可变报告变了时变，挂载方拿它作 key，可编辑清单随之重置。
- `draftPath`：审稿报告关联的草稿路径（用于触发修稿）

### `src/components/editor/use-draft-actions.ts`

- `mergeReads`：打开修稿合并要先读修订与源稿；读的过程中作者关掉了合并或已合并完，晚到的结果不再摆出来。

### `src/components/run/use-run-recovery.ts`

- `editorReceives`：正文被修稿合并或批注审阅盖住时编辑器接不住；后台标签按切过去会不会自动摆出合并判断。
- `continueEditor`：选区是发起时正文里的偏移：原稿还开着、正文一字不差、编辑器接得住，才回到原选区气泡续跑；否则在侧页续跑。

### `src/components/stage/chapter/ChapterActions.tsx`

- `annotation`：批注统一修改进行中：此时打开修稿合并会卸载正文，批注修改会丢。
- 有待合并的修稿时直接摆出合并视图；作者选了稍后再合并就留在正文，直到再点「打开修稿合并」。 每份修稿只自动打开一次：正文有未保存修改时打开会被拒绝并提示，不能每次渲染都再提示。
- 批注修改中到的修稿记作已打开过：打开会卸载正文，结束后也不再自动打开，由作者自己点。

### `src/components/stage/chapter/ProseDocument.tsx`

- `ProseDocument`：恢复候选可以编辑，保存只写回这份候选，不会写进正式草稿（F-072）；作者确认没问题后，再从章节里另起一稿。 修稿只读：它已经合并或放弃，这里只供对照。助手按作品目录路径打开的章节、大纲文件也只读显示。

### `src/components/stage/chapter/chapter-tab-routing.ts`

- `isProjectFileTab`：助手 open_editor 或产物卡按作品目录里的路径打开的章节、大纲：不是数据库资源，没有对应的纸墨页面，只读显示。

### `src/services/workflows/commands/generate-draft.command.ts`

- `visibleDraftStreamText`：流式写作面须暂扣可能组成思考标签的末尾字符，避免分片标签在下一块到达前闪现。（原文：Convert the cumulative raw stream into safe provisional prose. A suffix that could still become a thinking tag is withheld so split tags never flash in the writing panel before the next chunk arrives.）
- `mainCallbacks`：对账输出不是正文：对账请求进行期间不把它的快照显示到写作面板。
