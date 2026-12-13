<div align="center">

[English](README_en.md) | **中文** | [日本語](README_ja.md)

<img src="docs/assets/brand/pagekin-icon-256.png" width="96" height="96" alt="书童 Pagekin Logo：一张卷起页角的纸，两只圆眼睛" />

# 书童 Pagekin

**作者主导的开源 AI 长篇写作软件：你主笔，书童打下手。**

免费 · Windows / macOS · 作品存在本机 · 接你自己的模型（DeepSeek、OpenAI、Gemini，或 Ollama 本地模型）

<a href="https://github.com/EthanYoQ/Pagekin/releases/latest"><img src="https://img.shields.io/badge/%E5%85%8D%E8%B4%B9%E4%B8%8B%E8%BD%BD-Windows%20%7C%20macOS-2b4c8c?style=for-the-badge" alt="免费下载 Windows 与 macOS 安装包" /></a>
<a href="https://github.com/EthanYoQ/Pagekin"><img src="https://img.shields.io/github/stars/EthanYoQ/Pagekin?style=for-the-badge&logo=github&label=Star&color=e3a008" alt="在 GitHub 上 Star 书童 Pagekin" /></a>

<sub>原名「AI 小说作家 / AI Novel Writer」</sub>

</div>

<p align="center">
  <img src="docs/assets/readme/pagekin-1.5.3-timeline-zh.gif" alt="书童 Pagekin 1.5.3 实录：查看人物状态时间线" width="100%" />
</p>

> [!TIP]
> **先点右上角的 ⭐ Star 收藏书童，下次找得到。** 你的 Star 也会让更多写长篇的作者在 GitHub 上看到它。想收到新版本通知，再点 Watch → Custom → Releases。

## 为什么用书童

**写小说的人：**

- **每一步由你拍板。** AI 起草，改稿逐段和原稿对比，你决定留哪一版，AI 不会直接覆盖你的文字。
- **写到第 100 章，还记得第 3 章。** 人物状态按章取值，伏笔到期会提醒，章节蓝图先把每章想清楚。
- **装好就能写。** 下载安装包，添加一个模型（云端 API Key 或本机 Ollama 地址），新建作品。旧稿可以导入接着写。

**做 AI 工具的人：**

- **一个产品观点：** 写长篇的 AI 不该一键生成，作者应该主导每一步。
- **开源的长篇状态管理：** 章节蓝图、按章回溯的人物状态和关系、带到期章节的伏笔线索，每章按需组装上下文，不靠一段越来越长的对话。
- **本地优先，模型自选：** 作品存在本机的作品文件夹和 SQLite 数据库，支持 OpenAI 兼容、OpenAI Responses、Gemini、Anthropic 协议，可以用 Ollama 全本地运行。GPL-3.0。

## 三步开始

1. 从 [Releases](https://github.com/EthanYoQ/Pagekin/releases/latest) 下载对应系统的安装包（Windows 也可以 `winget install --id EthanYoQ.Pagekin --exact --source winget`）。
2. 在设置里添加一个模型：填服务商、模型名和 API Key，或填本机 Ollama 地址。
3. 新建作品，按「设定 → 架构 → 蓝图 → 正文」往下写。

<details>
<summary><b>安装包与系统提示</b></summary>

| 系统 | 安装包 |
| --- | --- |
| Windows x64 | `ai-novel-writer-setup-<版本号>.exe` |
| macOS Apple Silicon（M1 到 M4 等） | `ai-novel-writer-mac-arm64-<版本号>-installer.dmg` |
| macOS Intel | `ai-novel-writer-mac-x64-<版本号>-installer.dmg` |

Windows 安装程序未进行代码签名，可能提示未知发布者。Mac 安装包为 ad-hoc 签名，未使用 Developer ID 签名或公证，Gatekeeper 可能阻止打开。请确认安装包来自本项目的官方 GitHub Release 后再允许打开，步骤见[下载与安装](docs/guide/install.zh.md)。

</details>

不想先配模型？[用两章样稿先试分章](https://www.orz.md/ai-novel-writer/#manuscript-import)，或[看 32 秒实录](https://www.orz.md/ai-novel-writer/watch/selection-tools/)。

## 文档

| 想了解 | 去这里 |
| --- | --- |
| 每个功能怎么用（书房、拆书仿写、蓝图、人物时间线、伏笔、审稿修稿、批注、回收站、知识库、写作 Skill） | [功能指南](docs/guide/features.zh.md) |
| 支持哪些模型、怎么接 Ollama 本地模型 | [模型与服务](docs/guide/models.zh.md) |
| 安装、升级、未签名提示怎么处理 | [下载与安装](docs/guide/install.zh.md) |
| 数据存在哪、发给谁、能不能离线 | [数据、隐私与常见问题](docs/guide/faq.zh.md) |
| 网文实战：检查人物、伏笔和跨章矛盾 | [长篇写作实战](docs/long-form-fiction-workflow.zh.md) |
| 带自己的正文练习 | [长篇小说作者练习室](docs/examples/fiction-workbench/README.md) |
| 视频教程和官网 | [orz.md 官网](https://www.orz.md/ai-novel-writer/) |

<details>
<summary><b>常见问题</b></summary>

**书童免费吗？** 免费，GPL-3.0 开源。调用云端模型的费用由你和服务商结算；用 Ollama 本地模型不需要付费。

**作品会上传吗？** 作品存在你自己的电脑上。写作、审稿等需要模型的操作，会把相关正文和设定发给你配置的模型服务。要离线写，默认模型、「分工模型」、检索和重排模型都要在本机或局域网；不配检索和重排模型时，检索用本地全文检索，不需要网络。中文界面会先说明匿名使用统计，点「知道了」或自己在设置里打开后才开始：每周发送一次，新用户另发几次进度，都不含作品内容，随时可以在设置里关闭。详见[数据与隐私](docs/guide/faq.zh.md)。

**能写多长？前后会矛盾吗？** 总章数由你定，没有固定上限。每章只给 AI 这一章需要的蓝图、人物、世界观、前文摘要、上一章全文和要处理的伏笔，人物状态按章取值。有了人物时间线后，「AI 检查」会对照时间线检查已保存、未定稿的蓝图。

**能导入写好的小说接着写吗？** 能。书房里「小说拆解与仿写」导入 .txt、.md 或 .epub，用途选「我的原稿」，从下一章接着写。

</details>

## 交流

QQ 群 1108137403 · [GitHub 讨论区](https://github.com/EthanYoQ/Pagekin/discussions) · [提 Bug 或建议](https://github.com/EthanYoQ/Pagekin/issues) · [更新记录](https://github.com/EthanYoQ/Pagekin/releases)

想参与开发，请先读 [CONTRIBUTING.md](CONTRIBUTING.md)（含从源码构建）。

## Star 增长

如果书童对你有用，点一下右上角的 ⭐ Star，这条曲线就会多一个点。

<a href="https://star-history.com/#EthanYoQ/Pagekin&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date&theme=dark" />
    <img alt="书童 Pagekin 的 Star 增长曲线" src="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date" />
  </picture>
</a>

## 许可证

桌面应用以 [GPL-3.0](LICENSE) 协议开源，由 EthanYoQ 维护。DeepSeek Harness 插件（冻结维护，MIT）见[插件说明](plugins/dsh-ai-novel-writer/README.md)。
