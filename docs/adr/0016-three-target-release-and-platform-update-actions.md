# 三目标正式发布与平台更新动作

正式 GitHub Release 从同一个冻结源码 SHA 提升 Windows x64、macOS ARM64 和 macOS x64 三个资格产物。每个目标先在 GitHub Actions 独立构建和验收，正式发布只能提升已验证的同字节产物；本机不得替代云端资格构建或上传官方安装包。精确工作流、资产名称、保留期、验收回执和签名披露由 [`.release/release-profile.json`](../../.release/release-profile.json) 维护。

Windows 和 macOS 共享 GitHub 最新正式 Release 作为版本源，但执行不同更新动作。Windows 发现新版后只进入可用状态，用户明确点击下载才启动后台下载；下载完成后继续使用未保存内容、运行中任务和重启安装保护。macOS 只显示新版提醒并打开固定的官方最新 Release 页面，不在应用内下载、替换或安装程序，也不接收远端提供的任意跳转地址。

资格构建与正式发布保持分离，正式提升需要明确授权。发布说明必须按资格回执如实披露签名和公证状态；不得因为某一平台成功就发布缺少其他受支持目标的正式版本。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/ipc-channels.ts`

- `updatePreferences`：更新检查和提醒延后的本机偏好，持久化到 ~/.vela/config.json。

### `src/shared/update-types.ts`

- `UpdateReleaseInfo`：可跨主进程、预加载与渲染进程传递的应用更新数据契约。 此文件不能依赖 Electron 或任何主进程服务，避免渲染进程类型定义反向依赖主进程实现。
- `lastAutomaticCheckDate`：最近一次成功自动检查对应的本地日历日，成功检查每天最多一次。
- `availableUpdate`：已确认高于当前版本的正式更新；重启后只恢复“可继续准备”，不伪造已下载状态。
- `reminder`：仅延后当前版本的提示；不会永久忽略更新。
- `UpdateErrorPhase`：哪个面向用户的更新操作产生了错误（原文：Which safe, user-facing update operation produced the error.）
- `UpdateErrorReason`：稳定分类，原始更新器与网络错误绝不跨过 IPC 边界（原文：Stable classifications; raw updater/network errors never cross the IPC boundary.）
- `SafeUpdateTechnicalDetails`：白名单诊断，可安全保留与渲染，不含凭据或路径（原文：Allowlisted diagnostics that are safe to retain and render without credentials or paths.）
- `UpdateState`：只包含可安全发送至渲染进程的值，不携带 Error 或更新器对象。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/update-presentation.ts`

- `getUpdatePresentation`：将更新服务的状态转换成书房更新卡与设置「关于与更新」可观察的展示状态。 自动检查始终保持静默；只有用户主动检查时才展示“无更新”或错误反馈。

### `src/stores/editor-discard.ts`

- `discardAllEditorChanges`：放弃更新门禁统计到的全部未保存内容。 更新会退出整个应用，因此这里按所有项目清空，而不是只清当前项目。先通过各 领域 store 恢复当前可见项目的保存基准，再强制清空三类后台账本；损坏账本也 会被替换为空账本。最后关闭所有 dirty Tab，固定 Tab 恢复保存内容。

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/stage/StageUpdate.tsx`

- `InstallBlockedDialogs`：重启更新被拦下时的两种对话框：有任务只能返回处理；有未保存修改时返回保存，或放弃修改后重启。
- `UpdateActions`：当前状态下可做的事。主操作只有一个，延后提醒是次要的文字按钮。
- `LibraryUpdateCard`：书房里的更新提示：只在发现新版本、下载中、待重启或出错时出现。检查更新与官方主页在设置的「关于与更新」。

### `src/components/updates/UpdateNotifier.tsx`

- `UpdateNotifier`：规则：本渲染会话内发现的每个版本显示一条持久的全应用提示（原文：Shows one persistent, app-wide notice for each release discovered in this renderer session.）

### `src/components/updates/update-install-discard.ts`

- `discardChangesThenRequestInstall`：更新安装前先同步放弃编辑状态。 即使安装请求失败或应用没有退出，放弃操作也已经完成，不会重新出现伪 dirty 状态。

### `src/components/updates/use-update-install-guard.ts`

- `useUpdateInstallGuard`：重启更新前的拦截：有创作任务时只能返回处理任务；有未保存修改时返回保存，或明确放弃后再重启。 书房的更新卡与设置里的「关于与更新」共用。
- 活跃任务集合中标记为已完成或失败的任务，也可能正处在最终落盘和移入历史之间， 因此不能只检查运行中、已暂停或等待中的状态。
- 用户停留在未保存确认框期间也可能启动任务，最终安装动作前必须再次检查。
- `dismiss`：只关掉指定的拦截：确认放弃后重查到任务时已换成任务拦截，随后确认框自己的关闭不能把它也关掉。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/update-controller.ts`

- `UpdateIpcRegistrar`：可替换的 IPC 注册边界，便于独立验证，不把 Electron 对象传入服务层。
- 由主进程提供，负责向已有窗口广播状态。
- `registerUpdateController`：注册更新功能的 IPC 通道。 更新器只存在于主进程；渲染进程只能读取普通数据、请求检查、延后提示和显式安装。

### `electron/main.ts`

- 更新功能失败不能阻断作者进入应用；窗口先于更新运行时创建。

### `electron/services/electron-updater-adapter.ts`

- `ElectronUpdaterLike`：仅描述本项目实际使用的 electron-updater 表面，便于在单测中替换。
- `configureElectronUpdater`：配置 GitHub 正式版更新器。 更新源由 Electron Builder 写入 app-update.yml；下载由 UpdateService 显式驱动， 安装只允许由 `requestInstall` 调用。
- `quitAndInstall`：“立即重启更新”应当完成无人值守替换并自动拉起新版本；Electron 默认参数会打开 assisted NSIS 向导并且安装后不重启应用。
- `createElectronUpdaterBackend`：仅由已安装的 Electron 主进程调用。 electron-updater 保持为 package.json 中的真实运行时依赖；这里的 createRequire 只是让纯服务单测不加载 Electron 运行时。

### `electron/services/github-release-update-backend.ts`

- `createGitHubReleaseUpdateBackend`：macOS 更新检查只取 GitHub 元数据，打开固定下载页面是另一个主进程动作。（原文：macOS uses GitHub metadata only; opening the fixed download page is a separate main-process action.）

### `electron/services/update-preferences-store.ts`

- `GlobalConfigUpdatePreferencesStore`：更新偏好只能写入已准入的规范全局数据世代。（原文：Updates only the configuration in the admitted canonical global generation.）

### `electron/services/update-runtime.ts`

- `isWindowsUpdateRuntimeEnabled`：只有已安装的 Windows 应用才允许触达 GitHub Release 更新器。
- `hasWindowsUpdateConfiguration`：Electron Builder 将发布更新源写入 resources/app-update.yml。解压测试包没有 这个文件时，不能把本地配置缺失误导为网络故障，更不能启动更新器探测。

### `electron/services/update-service.ts`

- 主进程中的更新检查服务。 该文件只依赖一个可替换的更新后端；Electron 的 autoUpdater 适配器位于单独文件， 从而避免把更新器对象或其错误直接暴露给渲染进程。
- 返回 false 表示偏好未能被安全持久化。
- `updateConfiguration`：打包测试或解压构建可能没有 app-update.yml，配置状态须能表示缺失。（原文：A packaged test/unpacked build may lack Electron Builder's app-update.yml.）
- `UpdateService`：更新服务的最小公共行为：在已打包的应用中，成功自动检查每天最多一次； 用户手动检查始终可以绕过该频率限制。
- 订阅经过净化的更新状态；回调不会接触 autoUpdater 或原始错误对象。
- 无法读取或保存检查日期时，不自动联网，避免每次重启都绕过“每天一次”的上限。
- 串行队列内须再查下载状态，因为早先排队的检查可能已经开始或完成下载。（原文：Re-check inside the serialized queue: an earlier queued check may have started or completed the download after this operation passed its public guard.）
- Windows 下载仅由渲染端的显式请求启动。（原文：Windows only: download starts after an explicit renderer request.）
- macOS 只经注入操作打开唯一可信的固定 Releases 地址。（原文：macOS only: the injected closure opens one fixed, trusted Releases URL.）
- 只响应渲染进程明确发出的安装请求。
- 写入失败不能让后台更新或手动检查演变为未处理异常。
- 自动检查失败只留在主进程；不向渲染进程提供打扰性错误状态。

### `electron/services/update-startup.ts`

- `startUpdateRuntime`：启动更新功能，但绝不让更新器成为应用启动的前置条件。 Electron 的窗口已先创建；这里任何依赖加载、配置读取或自动检查失败都会降级为 更新功能不可用，而不是中断作者继续使用本地工作区。
- 保留 packaged 状态，以便手动检查能显示配置缺失的可行动错误；但绝不创建 electron-updater 或进行自动网络检查。

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/updates/use-update-state.ts`

- `scheduleReminderRefresh`：setTimeout 在约 24.8 天后会溢出；30 天提醒必须拆成多段，并在每段 到期后依据当前时钟重新计算。返回值用于版本切换和组件卸载时取消。
