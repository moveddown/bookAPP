# 上下文窗口的取值只写在一处，选中模型时自动拉取

2026-11-08，#279。本 ADR 补充 ADR-0026，不改它的原文。

## 背景

维护者要求配置模型时自动得到窗口数字，用拉取而不是本地穷举，不明模型设小一点；大部分作者对报错和调整没有耐心。

现状有两个问题：

- 服务商明明声明了窗口（Gemini 的 `inputTokenLimit`、Anthropic 的 `max_input_tokens`），解析时被丢掉。本机的 Ollama 和 LM Studio 从不询问。
- 优先级写了多份，表单、额度各算各的。

## 决定

1. **优先级只写在 `resolveContextWindow`：手填 > 拉取 > 预设 > 默认。** 设置页和可选材料额度都读它。默认一般 32,768，本机服务（Ollama 和本机地址上的 LM Studio）4,096。旧档案没有来源记录时，与预设相同的数算内置资料，不同的算作者填的。
2. **只在作者动手时请求：拉取列表、选中模型、改本机配置的端点或手打模型名（停止输入后）、清空手填的窗口。** 读取结果按「配置 + 端点 + 凭据 + 模型名」归属，这份身份一变，还没回来的结果作废。 启动时和后台不请求，旧档案不回填，下次选中时更新。
3. **本机服务不采用模型上限。**
   - Ollama 先读 `/api/ps` 的 `context_length`，这是运行值。`/api/ps` 有应答但没有该模型的有效运行值时读 `/api/show` 的 `parameters` 里的 `num_ctx`（`/api/ps` 超时或 JSON 解析失败时不再读，按读不到处理），这是 Modelfile 的配置值，不是观测值，实际运行可能被别的设置改掉。`model_info` 的 `<架构>.context_length` 是模型上限，未加载时实际窗口往往小得多，不采用。
   - LM Studio 只读 `/api/v1/models` 已加载实例的 `config.context_length`，`max_context_length` 同理不采用。
   - 地址由档案自己的 baseUrl 换路径得到，不跟随重定向，凭据不会发往别处。
4. **读不到不打扰作者。** 超时、401、格式不对都静默落到预设或默认，模型照常保存和写作，不加必填项、弹窗或新报错。
5. **设置页在窗口旁标来源：来自服务商、内置资料、默认值、你填的。** 默认值不写进档案，只作占位显示。作者填数变「你填的」，清空回到自动。下面一行的其余能力用同一套词，没读到的算「默认值」。

## 未决

租约证据（`resolveModelExecutionCapabilityEvidence`）仍是预设压过手填，本 ADR 没有改它。ADR-0026 决定 3 记录了原因：它进收据、恢复时深比较，改了会让升级时的在途运行报错。主进程发送时，可选材料额度按决定 1 取值，发给服务商的输出上限不读窗口（ADR-0023 决定 2）。租约证据的 `maxOutputTokens` 会被档案上的窗口压低，自动填入的窗口同样如此，这个数只进收据。

## 后果

- 窗口小的本机模型配大的最大输出时，可用输入可能为 0，可选材料全不放，见 ADR-0026「后果」。本软件不因此拦截写作；服务商仍可能以超长报错，按超长错误处理。
- Ollama 超长时截断还是报错，官方文档没有写明，本机也没有实测。4,096 的默认值不依赖这个结论。
- LM Studio 原生接口与 `/v1` 同地址，依据是官方文档示例，没有实测。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/generation-owner-contract.ts`

- `contextWindowRetryOf`：被服务商以超长拒绝、回执标了 retryWithLearnedWindow 的运行；额度按它学到的窗口收紧。

### `src/shared/ipc-channels.ts`

- `learnedContextWindow`：服务商超长报错里读到的真实窗口，只由主进程写，不进 modelRevision。模型身份变了就不算数。

### `src/shared/model-profile-draft.ts`

- `contextWindowOutputCap`：服务商把输入和 max_tokens 合计算进窗口，输出占满窗口就一定超长；留一半给提示词。默认值是猜测，不收紧。
- `withLearnedContextWindow`：默认值是猜测，服务商报什么都比它可信；其余来源只收紧，手填的不动。

### `src/shared/provider-context-length.ts`

- OpenAI 兼容协议（DeepSeek 实测）
- 硅基流动（实测）：提示词超长，或最大输出本身超过上下文
- Gemini；没有 key，未实测。
- Anthropic：提示词超长，或输入加 max_tokens 超过上下文

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/llm/generation-parameter-policy.ts`

- `resolveGenerationCapabilityConstraints`：用户上限可收窄已验证容量，但不能作为服务端容量证据。（原文：Separates verified provider capability from user operational limits. The S07 planner may narrow a verified limit with the latter, but never treats a large user-entered number as proof that an endpoint can serve it.）

### `electron/services/model-discovery-service.ts`

- `ollamaConfiguredWindow`：只认 Modelfile 设过的 num_ctx。model_info 里的 context_length 是模型架构上限，不是实际运行值。
- `lmStudioLoadedWindow`：只认已加载实例的运行值。max_context_length 是模型上限，未加载时实际窗口未知。
- 读失败有意不外抛、不弹错，由 resolveContextWindow 兜底。
