[English](models.en.md) | **中文**

[← 回到 README](../../README.md)

# 模型与服务

## 支持的模型与服务

书童不提供模型，也不代管额度。你在设置里填上自己的服务地址、模型名和 API Key。软件支持四种调用协议：

- **OpenAI 兼容协议**：Chat Completions 接口兼容的服务都可以用。
- **OpenAI Responses 协议**：兼容 OpenAI Responses API 的服务，只用于生成模型。
- **Gemini 原生协议**：Google Gemini。
- **Anthropic 协议**：Messages 接口兼容的服务，例如智谱的 Anthropic 接口。

设置里内置了这些服务商的预设：

| 服务商 | 协议 | 说明 |
| --- | --- | --- |
| DeepSeek | OpenAI 兼容 | 预设地址 `https://api.deepseek.com` |
| SiliconFlow（硅基流动） | OpenAI 兼容 | 预设地址 `https://api.siliconflow.cn/v1` |
| BigModel（智谱） | OpenAI 兼容 | 预设地址 `https://open.bigmodel.cn/api/paas/v4` |
| BigModel（智谱 Anthropic） | Anthropic | 预设地址 `https://open.bigmodel.cn/api/anthropic` |
| OpenAI | OpenAI 兼容 | 预设地址 `https://api.openai.com` |
| xAI（Grok） | OpenAI 兼容 | 预设地址 `https://api.x.ai/v1` |
| Google Gemini | Gemini 原生 | 预设地址 `https://generativelanguage.googleapis.com` |
| Ollama（本地） | OpenAI 兼容 | 模型跑在你自己的电脑上 |
| NovelAI | OpenAI 兼容 | 最小兼容支持，未用真实账号完整验证 |
| 自定义 | 四种协议任选 | 填任意兼容服务的地址 |

「自定义」只是在上面四种协议里换地址、模型名和凭据，不是任意 HTTP 接口。Azure、KoboldAI 原生接口等需要单独的适配器，换个 URL 不能保证能用。

- **模型列表**：填好地址和 API Key 后，自动获取端点的模型列表，也可以直接输入任意名称。模型名填成本机模型文件路径（例如 llama.cpp）也可以。
- **上下文窗口**：选中模型后自动填上下文窗口，并标出来源（来自服务商、内置资料、默认值、你填的或实测）。写单章正文时，如果服务商以超长拒绝，且书童能从报错里读出真实窗口，就记下这个窗口，缩减参考材料后自动重写一次。
- **分工模型**：在「设置 → 高级 → 分工模型」里，给规划、写稿、审稿、修稿、定稿后处理分别指定模型，没指定的跟随默认模型。
- **检索模型**：知识库的语义检索需要一个支持向量的模型。可以在设置的「检索模型」里单独配置，没配时支持向量的默认模型会顶替。重排模型可选。

### 用 Ollama 跑本地模型

```text
服务商：   Ollama（本地）或自定义
协议：     OpenAI 兼容
Base URL： http://127.0.0.1:11434/v1
API Key：  可以留空；界面要求时填任意占位值
模型：     你的 Ollama 模型名，例如 qwen3:14b
```

向量模型也用 `/v1` 地址。不要填 `http://127.0.0.1:11434/api`，那是 Ollama 的原生接口。

书童对你有用的话，去[仓库首页](https://github.com/EthanYoQ/Pagekin)点右上角的 ⭐ Star。
