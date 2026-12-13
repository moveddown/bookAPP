**English** | [中文](models.zh.md)

[← Back to README](../../README_en.md)

# Models and services

## Supported models and services

Pagekin does not provide models or host quotas. In settings, enter your own service address, model name, and API key. Four request protocols are supported:

- **OpenAI-compatible**: any service compatible with the Chat Completions API.
- **OpenAI Responses**: services compatible with the OpenAI Responses API, for generation models only.
- **Native Gemini**: Google Gemini.
- **Anthropic**: services compatible with the Messages API, such as Zhipu's Anthropic endpoint.

Settings include presets for these providers:

| Provider | Protocol | Notes |
| --- | --- | --- |
| DeepSeek | OpenAI-compatible | Preset address `https://api.deepseek.com` |
| SiliconFlow | OpenAI-compatible | Preset address `https://api.siliconflow.cn/v1` |
| BigModel (Zhipu) | OpenAI-compatible | Preset address `https://open.bigmodel.cn/api/paas/v4` |
| BigModel (Zhipu Anthropic) | Anthropic | Preset address `https://open.bigmodel.cn/api/anthropic` |
| OpenAI | OpenAI-compatible | Preset address `https://api.openai.com` |
| xAI (Grok) | OpenAI-compatible | Preset address `https://api.x.ai/v1` |
| Google Gemini | Native Gemini | Preset address `https://generativelanguage.googleapis.com` |
| Ollama (local) | OpenAI-compatible | The model runs on your own computer |
| NovelAI | OpenAI-compatible | Minimal compatibility, not fully verified with a real account |
| Custom | Any of the four | Any compatible service address |

"Custom" only changes the address, model name, and credentials within the four protocols above. It is not an arbitrary HTTP interface. Azure, native KoboldAI, and similar interfaces need dedicated adapters, and a URL swap does not make them work.

- **Model list**: after you enter the address and API key, Pagekin fetches the endpoint's model list. You can also type any model name, including a local model file path (for example with llama.cpp).
- **Context window**: when you select a model, the context window fills in with its source (from provider, built-in data, default, set by you, or measured). When you write a single chapter and the provider rejects it as too long, Pagekin writes it again once if it can read the real window from the error. It saves that window and trims reference material first.
- **Models by stage**: under Settings → Advanced → Models by stage, assign a model to planning, drafting, review, revision, and post-processing. Stages without one use the default model.
- **Retrieval model**: semantic search in the knowledge base needs a model that supports embeddings. You can set one under "Retrieval model" in settings. Without one, a default model that supports embeddings is used instead. A reranking model is optional.

### Run a local model with Ollama

```text
Provider:  Ollama (local) or Custom
Protocol:  OpenAI-compatible
Base URL:  http://127.0.0.1:11434/v1
API key:   may be left blank; if the UI requires one, use any placeholder
Model:     your Ollama model name, for example qwen3:14b
```

Embedding models also use the `/v1` address. Do not use `http://127.0.0.1:11434/api`, which is Ollama's native interface.

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
