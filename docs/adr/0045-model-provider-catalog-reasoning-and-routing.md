# 服务商目录、推理策略与分工路由的共享规则

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`provider-presets.ts`、`reasoning-policy.ts`、`reasoning-types.ts`、`model-profile-draft.ts`、`model-stage-routing.ts`、`rerank-config.ts` 等文件决定每个服务商与模型能声明什么、请求怎么映射、阶段用哪个模型。注释里有大量文档出处、实测结论与取舍理由。

## 决定

服务商能力只信应用维护的内置目录与精确端点、协议、模型 slug 的匹配；用户填的能力标志与输出上限只是运行策略，不是协议证据。预算规划用的容量证据与请求特性相互独立。推理策略集中在一个接缝里，调用方只给产品意图。阶段路由只存模型 id，不复制含明文 Key 的档案，也不退到第一个模型，以免把正文发给作者没选过的端点。下面按文件列出各条口径与文档出处。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/__tests__/model-stage-registry.test.ts`

- `SOURCES`：源码在模块加载时只读一遍，各条用例只做内存匹配：并行套件里同一批读取会从约 200ms 拉长到 9 秒，放在用例里会撞 5 秒超时。
- `notGeneration`：不是生成 operation：source-draft-changed.ts 用它们区分提示文案。
- 接缝在工作流首次开跑时钉住模型，同一工作流后面的步骤沿用它。 所以一个工作流定义里只能有一个环节的 operation，否则后面的环节会悄悄用前一个环节的模型。

### `src/shared/__tests__/provider-presets.test.ts`

- `levels`：思考等级取自 https://ai.google.dev/gemini-api/docs/generate-content/thinking 。

### `src/shared/__tests__/rerank-config.test.ts`

- 默认关闭自动复用的原因见 src/shared/rerank-config.ts 的 AUTO_REUSE_EMBEDDING（#632）。

### `src/shared/embedding-options.ts`

- `EmbeddingModel`：知识库调用检索模型所需的字段。provider 和 baseUrl 一起决定是否需要 Key，见 hasRequiredApiKey。
- `LOW_VRAM_EMBEDDING_OPTIONS`：适合低显存本地 OpenAI 兼容 Embedding 服务的保守起点。
- `normalizeEmbeddingOptions`：将历史配置和手动编辑收敛为 API 可安全执行的范围。

### `src/shared/ipc-channels.ts`

- `model-provider-resource:open`：只接受受信任资源 ID，由主进程映射为固定 HTTPS URL。
- `defaultRerankModelId`：显式选定的重排档案；缺省时按检索档案自动复用。
- `id`：服务商自有的模型标识，原样取自列表 API（原文：Provider-owned model identifier exactly as returned by the list API.）
- `name`：服务商自有的显示名，缺省回落到标识（原文：Provider-owned display name, falling back to the identifier.）
- `value`：可保存到 ModelProfile.modelName 的值（原文：Value that can be saved in ModelProfile.modelName.）
- `capabilities`：仅端点响应里明确无歧义的声明（原文：Only explicit, unambiguous declarations from the endpoint response.）
- `ModelDiscoveryRequest`：请求服务商模型列表所需的未保存端点字段，用途决定哪些模型适合（原文：Unsaved endpoint fields required to request a provider's model list; purposes decide which models fit.）
- `args`：发现用当前设置表单，不先持久化（原文：Discovery uses the current settings form without persisting it first.）
- `creativeStrategy`：项目级写作意图，与所选模型无关（原文：Project-scoped writing intent; independent from the selected model.）
- `modelExecutionLeaseId`：可选的冻结主进程模型快照，存在时具有权威（原文：Optional frozen main-process model snapshot; when present it is authoritative.）
- `purpose`：按项目调用历史的稳定归因（原文：Stable attribution for per-project call history.）
- `creativeStrategy`：渲染端为这次请求捕获的项目级产品意图（原文：Project-scoped product intent captured by the renderer for this request.）
- `reasoningStage`：受控的语义阶段，绝不从诊断用的 purpose 标签推断（原文：Controlled semantic stage; never inferred from the diagnostic purpose label.）
- `projectSession`：冻结的项目租约，缺失或过期的租约绝不写入项目统计（原文：Frozen project lease. Missing/stale leases are never written to project statistics.）
- `ModelExecutionLeaseReceipt`：完整 ModelProfile 快照的非密钥证据，只保留在主进程（原文：Non-secret evidence for a complete ModelProfile snapshot retained only in the main process.）
- `LLMResponse`：每个非流式响应都带明确的终止证据（原文：Every non-stream response carries explicit terminal evidence.）
- `LLMFinishReason`：与服务商无关的生成文本终态，只有 stop 才可被下游工作流与 Agent 当作完整响应（原文：Provider-neutral end state for generated text. `stop` is the only state that downstream workflows and the Agent may treat as a complete response.）
- `capabilities`：新配置使用的端点能力；旧配置缺失时继续使用 maxTokens。
- `capabilitySources`：配置来源记录，绝不授予已验证的服务商上限（原文：Configuration provenance only; never grants verified provider bounds.）
- `maxTokens`：旧配置和当前执行路径使用的输出 token 上限，保持兼容。
- `reasoningOverride`：档案级高级请求，auto 交给项目策略与用途（原文：Profile-scoped advanced request; `auto` defers to project strategy and purpose.）
- `reasoningMapping`：显式高级线上映射，省略时用端点元数据（原文：Explicit advanced wire mapping; omitted profiles use endpoint metadata.）
- `embeddingOptions`：仅用于 Embedding 模型；旧配置省略时沿用原有默认行为。
- `kb:get-vector-rebuild-status`：本地状态读取：绝不向嵌入服务商发文本，渲染端据此决定能否提供重建（原文：This is a local status read only. It never sends text to an embedding provider; the renderer uses it to decide whether it may offer a rebuild.）

### `src/shared/knowledge-ranking.ts`

- `RERANK_CANDIDATE_COUNT`：产品判断第 9 条：召回 40 段，写稿取 5 段，固定不做配置项。
- `KnowledgeRanking`：一次检索的排序方式。不记端点和 Key。

### `src/shared/model-profile-draft.ts`

- `applyModelProfileSelection`：唯一的显式模型选择接缝，刷新列表从不调用它（原文：One explicit model selection seam; refreshing a list never calls it.）
- `preset`：运行限制与目录的服务商最大值分开持久化，新模型不能覆盖作者设的更小输出上限（原文：Persist operational limits separately from the catalog's provider maxima. In particular, a new model cannot overwrite a smaller author output limit.）
- `CreateModelProfileDraftOptions`：创建新模型配置时的输入；不会读取或修改已保存的配置。
- `createModelProfileDraft`：为设置界面创建完整的新模型草稿。 生成模型从 OpenAI 端点起步，模型名留空，等作者从端点拉到的列表里选； 向量模型默认使用 SiliconFlow 的免费 BAAI/bge-m3，检索模型页的引导文案按「填上密钥就能用」写；重排模型同样从 SiliconFlow 起步。

### `src/shared/model-provider-resources.ts`

- `MODEL_PROVIDER_RESOURCE_URLS`：模型服务商设置里展示的固定外部目的地（原文：Fixed external destinations shown in model-provider settings.）
- `isModelProviderResourceId`：拒绝渲染端提供的任意 URL，只接受固定资源 ID（原文：Reject arbitrary renderer-supplied URLs; only fixed resource IDs are accepted.）

### `src/shared/model-stage-routing.ts`

- `StageModelIds`：只存 id，不复制模型档案：档案含明文 API Key（#518）。
- `routeStageModel`：不退到「第一个模型」：那会把正文发给作者从没选过的端点。

### `src/shared/provider-presets.ts`

- 服务商预设配置 — 共享类型定义 渲染进程与主进程共同使用，持久化在 ~/.vela/provider-presets.json
- `capabilities`：单个模型的能力元数据，maxTokens 保持旧的输出上限（原文：Model-specific capability metadata. `maxTokens` remains the legacy output limit.）
- `structuredOutput`：独立验证过的 JSON 模式支持，不蕴含其他特性或容量事实（原文：Independently verified JSON-mode support; does not imply other feature or capacity facts.）
- `budgetCapabilities`：已验证的容量事实，只用于预算规划，独立于特性标志（原文：Verified capacity facts used only for budget planning, independent of feature flags.）
- `reasoningMapping`：对照官方模型文档验证过的服务商请求映射（原文：Provider request mapping verified against the official model documentation.）
- `ModelBudgetCapabilities`：服务商文档给出的容量事实，不蕴含请求特性支持（原文：Provider-documented capacity facts that do not imply request-feature support.）
- `calibration`：目录有意记录不高于服务商取整声明的安全值（原文：The catalog deliberately records a safe value at or below the rounded provider claim.）
- `contextWindowTokens`：null 表示端点没有声明上下文窗口（原文：`null` means the endpoint has not declared a context window.）
- `ModelCapabilityProfile`：解析有效内置能力所需的持久档案字段（原文：Persisted profile fields needed to resolve effective built-in capabilities.）
- `provider`：服务商唯一标识（内置值如 openai/deepseek，用户可自定义如 my-proxy）
- `displayName`：界面显示名称，缺省时使用 provider ID
- `budgetCapabilityBaseUrls`：额外允许提供预算能力证据的精确官方端点（原文：Additional exact official endpoints allowed to supply budget capability evidence.）
- `budgetProviderAliases`：仅对这条预算证据的精确匹配接受的持久服务商标签（原文：Persisted provider labels accepted only for this exact budget evidence match.）
- `protocol`：默认调用协议：openai 兼容 或 gemini 原生
- `embeddingModels`：支持的向量模型列表（embedding 模型不需要 maxTokens）
- `embeddingModelCapabilities`：向量模型的能力元数据，按模型 ID 索引以保持旧的 string[] 配置兼容。
- `rerankModels`：重排模型，第一个是默认值。
- `createProviderCatalog`：创建内置服务商目录。 每次调用均返回新的对象，方便调用方安全地派生 UI 状态而不污染全局预设。
- `budgetCapabilityBaseUrls`：档案持久化带版本的端点，两种写法是同一官方主机，所以只允许预算证据经它匹配（原文：Profiles persist the versioned endpoint; both spellings are the same official host, so only budget evidence may match through it.）
- `maxTokens`：保留旧运行默认；预算证据独立，不当作请求特性支持宣传（原文：Preserve the legacy operational default; budget evidence is separate and never advertised as request-feature support.）
- `maxTokens`：保留 maxTokens 给现有执行路径，同时暴露新设置表单使用的精确能力名（原文：Retain `maxTokens` for existing execution paths while exposing the precise capability names used by new settings forms.）
- `reasoningMapping`：xAI 推理映射的官方文档出处（原文：https://docs.x.ai/developers/model-capabilities/text/reasoning）
- `structuredOutput`：硅基流动 JSON 模式的官方文档出处（原文：JSON mode: https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `reasoningMapping`：硅基流动推理映射的官方文档出处（原文：https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `maxTokens`：保留现有运行默认，单独验证的容量只是规划证据，不扩大用户设置（原文：Preserve the existing operational default. The separately verified capacity is evidence for planning and does not enlarge user settings.）
- `contextWindowTokens`：服务商页面发布取整的 1049K 与 393K，用保守十进制上界而不自造二进制上限（原文：The provider page publishes rounded 1049K / 393K values. Use conservative decimal bounds rather than inventing binary limits.）
- `reasoningMapping`：只登记推理参数；JSON 模式与容量未核实，不登记。
- `structuredOutput`：硅基流动 JSON 模式指南出处（原文：JSON mode: https://docs.siliconflow.cn/docs/userguide/guides/json-mode）
- `reasoningMapping`：硅基流动推理映射文档出处（原文：https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `structuredOutput`：硅基流动 JSON 模式指南出处（原文：JSON mode: https://docs.siliconflow.cn/docs/userguide/guides/json-mode）
- `reasoningMapping`：应用选定的预算，不是服务商定义的 medium 档，附推理文档出处（原文：Application-selected budget, not a provider-defined medium effort. https://docs.siliconflow.cn/docs/userguide/capabilities/reasoning）
- `maxOutputTokens`：保守的受支持输出，不声称模型最大值（原文：Conservative supported output, not a claim of the model's maximum.）
- `rerankModels`：硅基流动重排接口文档出处（原文：https://docs.siliconflow.com/en/api-reference/rerank/create-rerank）
- `reasoningMapping`：DeepSeek 思考模式文档出处（原文：https://api-docs.deepseek.com/guides/thinking_mode/）
- `reasoningMapping`：DeepSeek 思考模式文档出处（原文：https://api-docs.deepseek.com/guides/thinking_mode/）
- `provider`：智谱 BigModel — OpenAI 兼容协议，API 路径为 /v4
- `rerankModels`：https://docs.bigmodel.cn/api-reference/模型-api/文本重排序
- `provider`：智谱 BigModel — Anthropic Messages 兼容协议，API 前缀为 /api/anthropic。 模型 ID 与 OpenAI 兼容端点一致；该协议没有嵌入接口，也不声明 JSON 模式与推理映射。
- `models`：容量见各模型页 https://ai.google.dev/gemini-api/docs/models/<模型 ID>（输入 1,048,576、输出 65,536， 均支持 Thinking 与 Structured outputs）；思考等级见 https://ai.google.dev/gemini-api/docs/generate-content/thinking 。
- `retiredModels`：2.5 Flash-Lite 已不对新用户开放（调用返回 404），老用户已保存的配置仍按原映射调用。
- `reasoningMapping`：Gemini 思考文档出处（原文：https://ai.google.dev/gemini-api/docs/generate-content/thinking）
- `embeddingModels`：text-embedding-004 已不在 models 列表里；gemini-embedding-001 默认返回 3072 维。
- `BUILTIN_PRESETS`：内置默认预设（首次启动时写入持久化文件）
- `isLocalModelEndpoint`：Ollama 和本机地址上的模型服务：不需要 API Key，连接测试也按本机放宽超时。
- `hasRequiredApiKey`：设置页保存、拉取列表和知识库嵌入共用的 Key 规则：填了 Key，或者是不需要 Key 的 Ollama 与本机地址。
- `resolveModelProfileBudgetCapabilities`：解析预算规划用的容量证据，不对推理、结构化输出、用量上报等请求特性作任何声明（原文：Resolve capacity evidence for budget planning without making claims about reasoning, structured output, usage reporting, or other request features.）
- Qwen 证据只限定在发布的国内端点，不适用于 V4 别名（原文：Qwen evidence is scoped to the published CN endpoint, not the V4 alias.）
- `resolveModelProfileCapabilities`：解析已验证的内置服务商事实而不改持久数据；用户存的能力与输出上限是运行策略，不是服务商支持什么的证明，从不覆盖结果（原文：Resolve verified built-in provider facts without mutating persisted data. User-stored capabilities and output limits are operational policy, not proof of what a provider endpoint supports, so they never override this result.）
- `resolveModelProfileStructuredOutput`：在精确的目录端点、协议与模型上解析一个声明的特性（原文：Resolve one declared feature on the exact catalog endpoint, protocol and model.）
- `resolveModelProfileReasoningMapping`：只解析端点与精确模型 slug 匹配应用维护的内置预设的服务商请求映射；用户填的能力标志只是运行提示，从不成为协议证据（原文：Resolve only provider request mappings whose endpoint and exact model slug match an app-maintained built-in preset. User-entered capability flags are operational hints and never become protocol evidence.）
- `preset`：显示标签不定义端点能力；预算别名没有精确端点映射也不授予请求特性（原文：Display labels do not define endpoint capabilities. Budget aliases still do not grant request features without an exact endpoint mapping.）

### `src/shared/reasoning-policy.ts`

- `STAGE_REQUESTS`：extraction 是定稿后从正文整理要点和角色状态。思考 token 占这两步九成以上的耗时，作者要等它们完成才能写下一章。
- Gemini 3 关不掉思考，也有型号拒收 minimal；不发参数会落到服务商的默认档（常是 medium 或 high），所以取最低档。
- `resolveReasoningPolicy`：唯一的推理策略接缝：调用方给产品意图，本模块拥有档案优先级、已验证能力查找、服务商级封顶与用户可见的解析收据（原文：The single reasoning-policy seam. Callers provide product intent; this module owns profile precedence, verified capability lookup, provider-level capping and the user-visible resolution receipt.）
- 提取阶段对关不掉思考的服务商（不支持，或像 Gemini 3 那样被抬到最低一档）沿用审稿档位。
- 对这个 Qwen 集成只定义显式选定的应用预算（原文：Only explicitly selected application budgets are defined for this Qwen integration.）
- 只支持显式、有文档的硅基流动选择，保留自动请求，绝不把 off、low、medium 抬到 high（原文：Only explicit, documented SiliconFlow choices are supported. Preserve automatic requests and never force off/low/medium up to high.）
- 只有提取阶段关思考（enable_thinking:false 实测可用）；其余阶段交给服务商默认。

### `src/shared/reasoning-types.ts`

- `REASONING_STAGES`：受控语义阶段，产品调用方使用，绝不从诊断名推断（原文：Controlled semantic stage used by product callers; never inferred from a diagnostic name.）
- `GEMINI_THINKING_LEVELS`：generateContent 的 thinkingConfig.thinkingLevel 取值。minimal 是官方给的「不思考」档，但不保证完全不思考， 所以只用来承接产品里的「关闭」。https://ai.google.dev/gemini-api/docs/generate-content/thinking
- 没写协议的旧配置由 `electron/utils/model-profiles.ts` 的 `normalizeModelProfiles` 在读取 models.json 时补成 openai；anthropic 协议暂无经验证的推理参数映射。
- `adapter`：Gemini 3 起用 thinkingLevel 代替 thinkingBudget。
- `thinkingBudget`：0 关闭思考，正数与回答分开预算思考（原文：Zero disables thinking; positive values budget thinking separately from the answer.）
- `requestAliases`：文档记载的从请求产品强度到服务商实际强度的兼容别名（原文：Documented compatibility aliases from a requested product effort to the provider's actual effort.）
- `isReasoningMapping`：校验既有的有限适配器形状，含手动提供的映射（原文：Validate the existing finite adapter shape, including manually supplied mappings.）

### `src/shared/rerank-config.ts`

- `AUTO_REUSE_EMBEDDING`：参考评估没证明重排能提升写作质量（#632），暂不自动借检索档案重排；正式评估通过后再改为 true。
- `isSiliconflowEndpoint`：只看 provider 不够：作者可能把硅基流动档案的地址改成了代理、http 或别的端口，Key 不能跟着去那里。 URL 会把 https 的 :443 规范成空端口。
- `resolveRerankConfig`：显式选了重排档案就只用它；否则只有硅基流动检索档案可以把同一端点和 Key 借给重排。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/stores/llm-store.ts`

- `discoverModels`：以当前表单中的端点和凭据主动发现 provider 模型。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- `useDefaultGenerationModel`：#520: 没显式配置检索模型时，只有声明了 embedding 用途的模型才允许被回退选中。 纯生成模型（例如只配了 DeepSeek 官方）没有嵌入接口，回退只会让每次写作前多一次注定失败的请求。

### `electron/controllers/__tests__/llm-controller-proxy.test.ts`

- 代理端口确实没人听：说明只能来自这次失败本身，不能来自代理此刻通不通。

### `electron/controllers/kb-controller.ts`

- `getEmbeddingConfig`：解析知识库要用的检索（embedding）模型配置。 优先使用设置里显式配置的检索模型；没有显式配置时，只有 `purposes` 声明了 `embedding` 的默认模型才可以顶替（#520）——纯生成模型没有嵌入接口，顶替只会 让每次写作前多发一次注定失败的请求。
- #520：没显式配置检索模型时，只有声明了 embedding 用途的模型才可以被回退选中。 纯生成模型（例如 DeepSeek 官方）没有嵌入接口，回退只会让每次写作前多一次注定失败的请求。

### `electron/controllers/llm-controller.ts`

- `connectionTestTimeoutMs`：本机模型冷启动要先把权重载入显存，常常超过 30 秒；云端卡住多是网络或代理问题，早点报出来。
- 先清除引用，再删除被引用对象。若第二个文件写入失败，回滚配置； 即使回滚也失败，配置中只会缺少默认值，不会悬空指向已删除模型。
- `timeoutMs`：网络卡住时 undici 默认要等 300 秒才报 fetch failed；连接测试自己的截止时间会真正取消请求。
- `maxTokens`：推理模型可能先消耗 reasoning tokens；预算过小会把可用连接误判为截断失败。

### `electron/embedding.ts`

- 用户指定的 /api 路径不能推断为标准 OpenAI 根。（原文：A user-provided /api path is not an inferred OpenAI-compatible root.）

### `electron/llm/__tests__/anthropic-provider.test.ts`

- `full`：第一个事件用 CRLF 行终止符，正文里带多字节 UTF-8 字符，专门打解析边界。
- `cutCr`：切点一：第一处 \r 与 \n 之间。
- `cutText`：切点二：「正」的 UTF-8 字节中间（E6 AD A3 的第二个字节后）。
- `cutLine`：切点三：其后 message_delta 的 data 行 JSON 中间。
- `oversized`：一条不换行、超过上限的 data 行：解析器必须按无效流终止，而不是继续累积。
- `lines`：合并后的事件 = 各 data 行 + 行间换行；空 data 行不占字符，却同样让事件变大、数组变长。

### `electron/llm/__tests__/gemini-provider.test.ts`

- Gemini 流式要和 OpenAI 一样经 onDiagnostics 上报 HTTP 状态、阶段与结束原因（#484）。
- 作者取消后读流可能以非 AbortError 结束；取消要按调用方的 signal 判断，不能报成可重试的网络失败（PR #493 审计）。
- 实测 gemini-3.8-flash 流式：总量 910 = 输入 20 + 正文 60 + 思考 830（#484）。
- 预算按这份证据结算：思考单独计费，实际用量就是 Google 报的总量。
- usageMetadata 是未校验的 JSON；网关改写出的非数字不能拼成字符串或 NaN 流进调用记录（PR #493 审计）。

### `electron/llm/__tests__/openai-provider.test.ts`

- 读流被传输层拒绝交出网络失败码，主进程据此按网络失败重试与提示（#484）。

### `electron/llm/__tests__/owner-visible-stream.test.ts`

- 交给调用记录的输出含思考 7；预算证据仍按正文 20、思考 7 分开报（#484）。

### `electron/llm/anthropic-provider.ts`

- `MAX_STREAM_EVENT_CHARS`：单个 SSE 事件允许保留的最大字符数（半行缓冲与 data 行合计共用此上限）。 正常事件远小于该值；超过即视为异常或恶意端点，按无效流终止，避免内存被无限占住。
- `anthropicInputTokens`：input_tokens 不含提示缓存的写入与命中，三者之和才是本次输入；缓存栏缺省按 0 计。
- `anthropicTokenUsage`：输出栏已含思考块，总量按输入与输出之和回填。
- `toAnthropicTurns`：Anthropic Messages 要求 user/assistant 交替出现；相邻同角色的消息按段落合并， system 消息抽出来走顶层 system 字段。空消息一律丢弃，端点不接受空 content。
- 剥离网关在正文里内联输出的 <think> 段，与 OpenAI 兼容协议保持一致。
- x-api-key 是 Anthropic Messages 的标准鉴权头；同时带 Bearer 以兼容 只认 Authorization 的 Anthropic 兼容网关，两者都取同一把 Key。 跨源重定向只剥掉 Authorization、不剥 x-api-key，所以两处请求都带 redirect: 'error'。
- `max_tokens`：Anthropic 要求 max_tokens 必填，且不接受 0。
- Anthropic Messages 没有 response_format 等价参数；JSON 输出依赖提示词约束。
- `reasoningTokens`：Anthropic 不单列思考 token；output_tokens 已含思考块。
- 与 OpenAI 兼容协议一致：坏事件在两种模式下都终止流，不能丢掉中间的正文后仍报完成。
- 每行多计一个字符：合并时的换行符，也让空 data 行同样计入上限。

### `electron/llm/gemini-provider.ts`

- `geminiTokenUsage`：交给调用记录的用量与 OpenAI 一致：输出含思考消耗（OpenAI 的 completion_tokens 本就含 reasoning_tokens）。 Gemini 的 candidatesTokenCount 只算正文，思考在 thoughtsTokenCount 里另报。
- `count`：usageMetadata 是未校验的 JSON，只认非负整数；没报的分项按 0 计，报了却不是数字就整项不记。
- 非 data 行与异常保活可忽略，要求有效流的所有者须按更严格口径处理。（原文：Ignore non-data SSE lines and malformed keepalives unless the owner needs a valid stream.）
- 预算结算按 Gemini 的计费方式：正文与思考分开报，总量含思考。

### `electron/llm/generation-parameter-policy.ts`

- `temperature`：temperature 为 undefined 时服务商请求须省略该字段。（原文：`undefined` means the provider must omit this request field.）
- `CLAUDE_NO_SAMPLING_MODEL_PREFIXES`：这些模型对非默认 temperature/top_p/top_k 回 400（官方 Thinking 文档「Sampling parameters」一节）。
- `resolveGenerationParameters`：只有模型档案能提供采样温度，工作流调用方只选功能和输出预算。（原文：Resolves the effective provider request parameters from one model profile. Model-profile temperature is the only user-visible sampling input; callers may select workflow features and output budget but cannot override it.）
- Anthropic Messages 的 temperature 文档范围是 0–1，设置页允许到 2。

### `electron/llm/openai-provider.ts`

- `OutputTokenField`：opencode Go 用会话标识做路由及缓存，缺失时每次请求独立，避免与创作运行共用。（原文：opencode Go requires a stable per-conversation session id for routing and prompt caching. The caller supplies that conversation scope; a missing scope degrades to a per-request id so one-off operations never share session affinity with creative runs.）
- `namesSentField`：拒收文案常把两个字段都写上（Use 'x' instead），排在前面的才是被拒的那个。
- 采样策略已解析温度，undefined 表示刻意省略，服务商层不得回填模型默认值。（原文：Temperature has already been resolved by generation-parameter-policy. Never fall back to model.temperature here: undefined is an intentional instruction to omit the field for provider/model combinations that own it.）
- 禁用思考时省略数值字段，服务商可能拒绝零预算。（原文：A disabled request omits the numeric field: zero need not be a legal provider budget.）
- OpenAI 流需显式请求尾部用量，NovelAI 沿用自身较窄的载荷。（原文：The OpenAI streaming API only sends the final usage chunk when this is explicitly requested. Keep NovelAI's narrower compatibility payload.）
- `cancellation`：本地取消应立即释放任务，无须等待远端流收尾。（原文：Do not wait for a remote stream to settle before releasing the local task.）

### `electron/llm/provider.interface.ts`

- `LLMResponse`：服务商只有拿到明确的语义停止证据才能报告成功。（原文：A provider may report success only with explicit semantic stop evidence.）
- `temperature`：temperature 缺省要求服务商从载荷中省略温度。（原文：`undefined` means the provider must omit temperature from its payload.）
- `outputTokenParameter`：经主进程核验的 OpenAI 输出总上限包括推理消耗。（原文：Main-owner verified OpenAI total output cap, including reasoning.）
- `conversationId`：网关按调用方会话保持亲和性，缺少标识时只绑定单次请求。（原文：Caller-scoped logical session identity, forwarded verbatim to gateways that require per-conversation routing affinity (opencode Go). Providers must treat a missing value as a single-request scope, never a shared process default.）
- `InBandReasoningStream`：内联推理解析须与可见流使用相同标签边界，以免跨块泄露。（原文：Mirrors the visible filter's tag boundary so split in-band thoughts remain private.）

### `electron/llm/transport-diagnostics.ts`

- `StreamTransportDiagnostics`：一次流式请求的传输诊断：各 provider 共用同一份形状与上报节奏。 只记阶段、计时、HTTP 状态和稳定码，不记任何报错原文。
- 请求或读流被传输层拒绝；provider 据此交出 LLM_STREAM_NETWORK_FAILED，而不是笼统的失败。
- undici 把连接、DNS、TLS 失败统一报成「fetch failed」；请求头或地址不合法另有报错，那是请求本身的问题。
- 记下稳定码，随后由 interrupted 一并上报。
- 不经异常就结束的失败，例如 HTTP 错误或没有响应体。

### `electron/llm/visible-stream.ts`

- `VisibleStreamFilter`：可见流只处理内联标签，保留待判定的半截标签以免暴露推理前缀。（原文：Incremental filtering for the main owner's visible-only stream. Protocol reasoning fields never enter this filter. A partial tag is held until it can be classified, so a split opening tag cannot leak a reasoning prefix.）
- 未完成的标签和思考段不得进入已公开正文。（原文：Pending partial markup and an unfinished thought stay undisclosed.）

### `electron/network-proxy.ts`

- `applyNetworkProxy`：主进程的 fetch 不读 HTTP(S)_PROXY 环境变量，要装成全局代理才生效。新地址非法时装回原来的再抛；返回的函数撤销这次更换。
- `failedAtProxy`：fetch 失败时，连不上的端点在 cause 里（主机名解析出多个地址时在 cause.errors）；只有它正是当前代理，才是代理连不上。

### `electron/services/__tests__/finalization-generation.test.ts`

- `byId`：「synthetic-b」是作者换上的第二个分工模型，其余 id 都按原夹具模型处理。

### `electron/services/__tests__/main-generation-model-change.test.ts`

- `model`：与用户现场一致：硅基流动的同一个模型条目，途中只改了模型名。

### `electron/services/__tests__/main-generation-owner.test.ts`

- 断网时真实 OpenAI provider 也要让回执记成网络失败；ENETUNREACH 不在诊断的安全码表里，不能靠诊断兜底（#484）。
- 实测 gemini-3.8-flash：输入 20、正文 60、思考 830、总量 910。调用记录的「输出」要和 OpenAI 一样含思考（#484）。
- 预算证据是供应商原样报的字段；不是整数时「输出」记为未知，不能拼成 60830（PR #493 复验）。
- llama-server 不加 --alias 时模型列表里的 id 就是 -m 给的模型文件路径（#594）。

### `electron/services/__tests__/model-discovery-service.test.ts`

- `geminiCatalog`：节选自 2026-10-24 真实 Gemini models 接口：TTS、图像、转写、音乐与实时模型同样声明 generateContent。

### `electron/services/__tests__/provider-stream-failure.test.ts`

- `classify`：用真实 provider 跑一次流式请求，把它交出的报错按主进程生成的分类判一次。
- `connectFailure`：undici 的真实报错形状：连接、DNS、TLS 失败是带 cause 的「fetch failed」，读流中途断开是带 cause 的「terminated」（#484）。

### `electron/services/generation-run-service.ts`

- `trusted`：trusted 只能由已知协议的可信服务商适配器设置。（原文：Set only by the trusted provider adapter for a known protocol.）
- `reasoning`：这次请求实际发给服务商的推理参数；null 表示没发，用服务商默认。
- 只信服务商报告且算术一致的总量，协议名称不足以证明未知供应商的计费口径。（原文：Trust only a reported, arithmetically consistent total. The adapter's protocol label cannot establish an unknown supplier's billing rules.）

### `electron/services/generation-source-binding.ts`

- `recordedModelName`：llama-server 不加 --alias 时，模型 id 就是模型文件路径。

### `electron/services/main-generation-owner.ts`

- `providerStreamFailureCode`：Provider 流式失败的分类：上下文超长单列；请求或读流被传输层拒绝、拿不到响应流、流在完成标记前断开与原生网络错误都算网络失败，其余算供应商失败。
- `count`：调用记录的「输出」与 OpenAI 一致含思考消耗；思考分开计费的协议（Gemini）在这里加回来。 证据字段是供应商原样报的，不是非负整数就记为未知。

### `electron/services/model-discovery-service.ts`

- `resolveAnthropicModelsUrl`：Anthropic Models API：GET {base}/v1/models，默认每页 20 条，显式放宽到接口上限。
- `GEMINI_NON_WRITING_MODEL`：TTS、图像（Nano Banana）、转写、音乐（Lyria）、音频模型，以及电脑操作、深度研究、Antigravity 与机器人这类代理模型， 在 models 接口里同样声明 generateContent，只能按 Google 的命名区分；它们不是用来写正文的。
- 自建网关可能不返回方法字段，这时无法判断用途，保留给作者自己选。
- `parseGeminiModels`：listed 是端点列出的模型数，用来区分「端点没有模型」和「没有适合当前用途的模型」。
- `parseAnthropicModels`：Anthropic Models 的返回形如 {data: [{id, display_name}]}；只认声明过的文本字段。
- `ModelDiscoveryService`：主进程可用未保存的表单做模型发现，服务商细节归约为固定结果再返回。（原文：Main-process model discovery boundary. The current form reaches this trusted boundary without being saved, and provider details are reduced to a fixed result.）
- `x-api-key`：与 AnthropicProvider 的生成请求同一套鉴权，只认 Bearer 的网关也能拉到列表。
- Anthropic Messages 协议没有嵌入端点；列出的都是对话模型。
- `fitsPurpose`：OpenAI 兼容接口不说明模型用途，只能按名字把合用途的模型排前面。

### `electron/services/model-execution-lease.ts`

- `featureFlags`：单独声明支持 JSON 不能证明整组功能均已经验证。（原文：A separately declared JSON feature does not verify the whole feature group.）
- `createModelExecutionLeaseReceipt`：注册表与验证适配器共用同一不可变档案工厂，生成无密钥执行收据以保持容量规划一致。（原文：Build the authoritative, secret-free execution receipt from one immutable profile snapshot. The registry and in-process qualification adapter both use this factory so capability planning cannot drift between execution seams.）
- `ModelExecutionLeaseRegistry`：不可变模型执行快照只由主进程持有。（原文：Main-process-only store for immutable model execution snapshots.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/settings/ModelForm.tsx`

- `AUTO_DISCOVERY_DELAY_MS`：停止输入 base_url 或 API Key 这么久之后自动获取模型列表。
- `presets`：服务商预设（来自 BUILTIN_PRESETS 常量）
- `invalidateDiscovery`：端点配置一改，旧列表作废；停止输入后用新配置自动再取一次。
- `handleProviderChange`：切换服务商：从预设填 baseUrl 与协议；模型名与 Key 清空，旧服务商的 Key 不会被自动拉取发给新端点。
- `requestConfig`：自动获取从定时器里调用，这次渲染的 model 可能已经落后于表单，请求参数只读 ref。

### `src/components/settings/use-model-section.ts`

- `confirmSaveWhileGenerating`：每次请求前主进程都拿当前模型设置比对运行开跑时冻结的那份，不一致就停下（GENERATION_SOURCE_CHANGED）， 所以有生成正在用这个模型时先问作者：等它结束再保存，或者仍然保存。没选模型的运行用的是默认模型。
- `useModelSection`：一类模型（生成、向量或重排）的列表与编辑：按用途过滤、新增草稿、保存（该类第一个自动设为默认）、删除、设为默认。 设置页的「AI 模型」「检索模型」及其「重排模型」分区用它。
- `startEditing`：向量和重排模型由工厂选择完整的 SiliconFlow 默认值。

### `src/services/workflows/batch-chapter-workflow.ts`

- `generationModelId`：由批量创作入口选择并冻结；批量任务禁止回退到运行时默认模型。
- `generationModelId`：批量任务必须携带启动时冻结的非空生成模型。

### `src/services/workflows/chapter-workflow.ts`

- `generationModelId`：渲染端选择的模型冻结在工作流定义上，不混进提示词输入。（原文：Renderer-owned selection, frozen onto this workflow rather than LLM input.）

### `src/services/chapter-write-launch.ts`

- `generationModelId`：作者选的本次模型；为空时取默认生成模型。

### `src/services/workflows/commands/finalize-chapter.command.ts`

- 冻结在 data 而不是 generationModelId：同一运行后面的规划阶段（作者原稿反推）要按规划环节选模型。

### `src/services/workflows/commands/review-revision-command.ts`

- 新确认的修稿可另选模型，恢复则必须复用该阶段冻结的模型。（原文：A new confirmed revision may select its own model; recovery keeps the stage's frozen model.）
