[English](install.en.md) | **中文**

[← 回到 README](../../README.md)

# 下载与安装

请只从 [GitHub Releases](https://github.com/EthanYoQ/Pagekin/releases/latest) 下载正式安装包。

系统要求：Windows x64，或 macOS（Apple Silicon 与 Intel 各有安装包）。另需一个模型服务：云端 API Key，或本机的 Ollama 等推理服务。

### Windows x64

```text
ai-novel-writer-setup-<版本号>.exe
```

1. 运行安装程序。升级时安装程序只更新应用本身，不会删除作品、角色卡或设置。重要作品仍建议先备份。
2. 安装后，应用可以在「设置 → 关于与更新」里检查更新。发现新版本时先提示你，你点「下载更新」后才开始下载，下载完再选择立即重启更新或稍后。
3. 旧版便携 ZIP 不能自动获得更新器，需要手动安装一次正式安装包。

也可通过 Windows 程序包管理器（WinGet）安装。WinGet 从 Pagekin 的 GitHub Releases 下载正式的 Windows x64 安装包。

```powershell
winget install --id EthanYoQ.Pagekin --exact --source winget
```

当前安装程序未进行代码签名。Windows 可能提示未知发布者。请确认下载页面是本项目的官方 GitHub Release 后再继续。

### macOS（Apple Silicon 与 Intel）

```text
ai-novel-writer-mac-arm64-<版本号>-installer.dmg
ai-novel-writer-mac-x64-<版本号>-installer.dmg
```

1. `arm64` 适用于 Apple Silicon Mac（M1、M2、M3、M4 等）。`x64` 适用于 Intel Mac。
2. 把 DMG 里的应用拖进「应用程序」文件夹后启动。应用会提示新版本，但不会在 macOS 上自动下载或替换程序。更新时打开官方 Release 页面，手动下载对应架构的安装包。
3. 两个安装包均为 ad-hoc 签名，且均未使用 Developer ID 签名或公证。Gatekeeper 阻止打开时，先确认来源是本项目的官方 GitHub Release，再在 Finder 里按住 Control 点按应用并选择「打开」，或在「系统设置 → 隐私与安全性」里允许打开。

## 常见问题

### 怎么升级到 1.5.x？

已经装了 1.1.0 或更新版本的用户，会在应用内收到更新提示（macOS 需要手动下载新安装包）。1.1.0 及更早版本的项目，在书房点「导入」，选择「导入旧项目副本」，导入会生成一份新副本，原项目保持不动。有些太旧的项目导入不了，请继续用原来的版本打开。

**升级到 1.5.6 前，先备份重要的作品。** 从 1.2.x 或更新版本升级时，在现在的版本里打开作品，到「设置」的「项目备份」点「导出本地存档」。1.5.6 打开作品时会升级作品数据，之后 1.5.5 及更早版本打不开它，也恢复不了 1.5.6 导出的存档。如果你在几台电脑上写同一部作品，把每台都升级到 1.5.6。

1.5.0 和 1.5.3 也升级过作品数据。用 1.5.0 打开过的作品，1.4.x 及更早版本打不开，也恢复不了 1.5.0 导出的存档。用 1.5.3 打开过的作品，1.5.0 及更早版本打不开，也恢复不了 1.5.3 导出的存档。

### Windows 或 macOS 提示安装包不安全怎么办？

Windows 安装包未签名，Mac 安装包只有 ad-hoc 签名、没有经过 Apple 公证，所以系统会提示。确认安装包来自本项目的官方 GitHub Release 后，按上面「下载与安装」的步骤允许打开。

书童对你有用的话，去[仓库首页](https://github.com/EthanYoQ/Pagekin)点右上角的 ⭐ Star。
