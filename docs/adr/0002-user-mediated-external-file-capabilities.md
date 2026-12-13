# 用户介导的外部文件授权

渲染进程不得持有任意外部文件系统权限。导入、导出和选择目录由主进程统一发放短期、操作受限、范围受限且绑定调用方的外部文件授权；调用方只能以授权标识执行被允许的操作。应用自身配置、日志、缓存和项目内部文件由主进程拥有的目录服务处理，不再通过泛化的 `external` 原始路径接口访问。迁移旧调用点带来的成本换取了可验证、不可绕过的最小权限边界。

## Linux 文件层（2026-12-13，#1222）

Windows 和 macOS 由随包的原生助手执行文件操作。Linux 没有原生助手，由主进程直接用 Node `fs/promises` 执行。没有它，Linux 上读写作品会报 `SECURE_FS_UNSUPPORTED_PLATFORM`。

- 能力、根目录身份和路径组成的校验三个平台共用。Linux 再从根目录起逐级检查，任何一级是符号链接就拒绝。
- 写入先在目标所在目录写临时文件并落盘，复验租约后再改名替换。临时文件在复验通过之前只有本用户能读。替换之后目录落盘失败，提交状态报 `unknown`，不报「未写入」。
- 改名先给原文件建一个目标名的硬链接，目标已存在就失败。再把原文件挪到书童自己的临时名，核对它和目标是同一个文件后才删掉。核对时发现别的程序换过任何一边，就把挪走的文件放回原名并报失败。书童不会覆盖别的程序的文件，也不会删掉它刚存的新内容。备份完成之后别的程序再去覆盖备份，书童拦不住，三个平台都一样。
- 列目录时略过名字用不了的文件，例如带冒号的文件名。名字不是 UTF-8 编码时，解码后会出现替换字符 U+FFFD，凡是带这个字符的名字都略过。一个这样的文件不能让整个目录都列不出来。
- 用户选中的文件名里有反斜杠时，授权直接拒绝。反斜杠在 Linux 和 macOS 上是普通字符，但能力里的路径用它分隔，照用会读到同名子目录里的文件。
- Linux 的文件操作不设超时：Node 的文件操作取消不了，超时后报失败，底层仍可能写成功。

已知限制：Linux 按路径打开文件，检查和打开之间有空档。能利用它的程序必须本来就能改作品目录，所以目前接受。macOS 和 Windows 从目录句柄逐级打开，没有这个空档。

exFAT 和 FAT 没有硬链接，规整旧提示词文件时改名会失败。新文件已写好，旧文件留在原处，内容不丢。

## 测试口径

`test/helpers/external-file-read-codes.ts`（注释清理 M30 第 2 个 PR 迁入）：

- `secureFileSystemCodes(files)` 的 `files` 必须取自 `repoSourceFiles('electron/security')`。函数再按 `electron/security` 目录和 `.ts`、`.m`、`.cs`、`.ps1` 扩展名筛一遍，所以传入列表是「安全文件层的全部源码」这一前提由调用方负责。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/cloud-backup.ts`

- `targetGrantId`：dialog:select-project-restore-target 签发的授权标识；渲染进程不得携带路径。

### `src/shared/ipc-channels.ts`

- `ProjectOpenTarget`：字符串标识主进程自有的最近项目，新的选择需要授权（原文：Strings identify main-owned recent projects; new selections require a grant.）
- `PortableProjectExportRequest`：目标位置只以 dialog:select-project-archive-export 签发的授权标识表达；渲染进程不得携带路径。
- `PortableProjectRestoreRequest`：归档与恢复副本位置分别来自 dialog:select-project-archive 与 dialog:select-project-restore-target 的授权。
- `fs:grant-read-file`：用户选择后签发的授权；渲染进程仅能携带 grantId 与受限相对路径。
- `ExternalFileGrant`：只携带用户可展示名称和不透明能力标识；不暴露外部绝对路径。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/services/export-service.ts`

- `grantId`：由主进程选择目录后签发的受限授权，绝不是绝对路径。
- `ExportProjectSnapshot`：导出任务冻结的项目展示数据；项目路径本身绝不作为访问凭据。
- `exportFileStem`：Windows 与 POSIX 都安全的导出相对路径段，禁止项目名改变授权目录边界。

### `src/stores/project-store.ts`

- 现行规则：打开项目会在主进程撤销旧书架预览能力，刷新可见书架句柄，但不能让一次成功的打开变成失败（原文：Opening a project revokes old shelf preview capabilities in main. Refresh the visible shelf handles without turning a successful open into a failure.）

## 界面组件口径（注释清理 #852 第 5 个 PR，src/components）

### `src/components/backups/__tests__/project-backup-panel.browser.tsx`

- `archiveCalls`：渲染进程从不持有也不回传外部路径：归档 IPC 的载荷里只有授权标识，没有路径字段。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/cloud-backup-controller.test.ts`

- `restoreTarget`：与主进程选择器签发的恢复副本位置授权同形：单次、绑定窗口、精确到用户选定的子目录。

### `electron/controllers/__tests__/external-file-grant-controller.test.ts`

- 夹具先通过授权再替换子项，检验后续写入仍受原导出目录约束。（原文：The grant is valid at this point. Replacing a child after that validation used to redirect the later Node path-based I/O outside exportDirectory.）

### `electron/controllers/cloud-backup-controller.ts`

- 把选择器签发、绑定调用窗口的恢复副本位置授权解析成主进程持有的路径。
- `targetGrantId`：目标只接受选择器授权；无授权、他窗口、过期或已消费的授权都在下载前被拒绝。

### `electron/controllers/external-file-grant-controller.ts`

- `registerExternalFileGrantController`：授权型外部文件入口。这里永远不接受渲染层提供的绝对路径；路径只来自 主进程文件选择器，并被转换为绑定 webContents 的短期授权标识。

### `electron/controllers/import-controller.ts`

- `selectedBytes`：分配首个文件授权之前，必须完成数量、身份、状态和总大小预检。（原文：Count, identity, stat, and aggregate-size preflight all complete before the first capability is allocated.）

### `electron/controllers/model-provider-resource-controller.ts`

- `registerModelProviderResourceController`：系统浏览器只可打开预先允许的固定服务商目标。（原文：Opens only fixed, allowlisted model-provider destinations in the system browser.）

### `electron/controllers/project-archive-controller.ts`

- `ARCHIVE_GRANT_TTL_MS`：选择器签发的一次性授权；恢复需要连续选择两次，故留出足够的选择时间。
- `issueSelectedGrant`：选择结果只以不透明授权标识交给渲染进程；授权绑定该窗口，窗口销毁即撤销。
- `resolveGrantedPath`：归档服务仍以路径为入参，因此授权在服务边界前由主进程解析成路径。 无授权、他窗口授权、操作或范围不符、过期或已消费的授权一律折叠为同一个不含路径的错误码。

### `electron/controllers/project-controller.ts`

- `targetRoot`：副本位置只来自 dialog:select-project-restore-target 签发、绑定本窗口的一次性授权。

### `electron/main.ts`

- 所有新窗口都留在应用外；仅精确匹配的官方仓库可交给系统浏览器。
- 渲染进程不能把现有主窗口导航到外部内容。

### `electron/migrations/m05-character-assets.ts`

- `isWindowsReparseDirectory`：Windows 联接可能未被 lstat 识别为符号链接，规范路径的差异仍须检查。（原文：Windows exposes junctions as reparse points; realpath differs even when lstat is not a symlink.）

### `electron/rerank.ts`

- `redirect`：跳转后的主机作者没有确认过，Key 不能跟过去。

### `electron/security/__tests__/windows-safe-file-system.test.ts`

- 回归夹具检验路径通过初检后对象仍可能变化，后续 I/O 必须受原授权身份约束。（原文：This mirrors the old controller flow: it validates a string path, then performs a separate path-based read. The validation succeeds before the attacker swaps the guarded segment.）

### `electron/security/file-capability.ts`

- `childFileCapability`：派生子项能力只组合授权内的相对路径，不通过环境文件系统重新解析。（原文：Derive a child without resolving through the ambient filesystem.）

### `electron/security/windows-safe-file-system.ts`

- `SecureRootIdentity`：Windows 根目录句柄的卷序号和 64 位文件索引在授权时捕获，执行 I/O 时不能重新采样。（原文：Windows exposes these as the volume serial number and 64-bit file index of the root directory handle. The values are captured when authority is issued, never re-sampled when the helper performs I/O.）
- `SecureFileCapability`：能力保持根相对，平台助手逐级从目录句柄打开，调用方不得还原为宿主路径自行读写。Linux 的打开方式见上文「Linux 文件层」。（原文：A path capability is intentionally root-relative. Callers must never turn it back into a host path for I/O: the platform helper opens every component from a root directory handle without following symlinks or reparse points.）
- `captureSecureRootIdentity`：授权时冻结 Windows 根句柄身份，同路径后来解析到其他目录也不能继承原授权。（原文：Snapshot the resolved root directory's Windows identity at the authorization boundary. A later junction substitution can resolve the same rootPath to a different directory, but cannot forge this handle identity.）
- `normalizeSecureRelativePath`：助手的 JSON 输入也是权限边界，因此须再次校验路径组成。（原文：Keeps the lexical component of the capability deliberately boring. The helper repeats this validation because its JSON input is a security boundary.）
- `sourcePath`：开发及测试环境允许从源码树定位平台助手。（原文：Development and tests may execute directly from the source tree.）
- 生产以 Electron 的 app.isPackaged 为准，Vitest 与 Node 环境可能没有 app 导出。（原文：Vitest/Node do not expose Electron's main-process `app` export. The production Electron namespace does, and app.isPackaged is authoritative.）
- 助手 stderr 可能带宿主路径或服务商诊断，不得交给渲染端。（原文：stderr is intentionally not surfaced: it may contain host paths or provider-specific diagnostics that must not travel back to the renderer.）
- 整段收完再解码，跨块的多字节字符才不会被拆坏。
- `invokeBundledAtomicWrite`：替换前回调期间助手保持临时文件及两个目录句柄打开，允许复验租约而不按路径重开。（原文：The helper keeps the temporary file and both directory handles open while this callback runs. That preserves the project-lease revalidation point immediately before replacement without reopening a path by name.）
- `windowsSafeFileSystem`：生产文件 I/O 只走平台助手，Windows 和 macOS 禁止退回 Node 路径操作，Linux 见上文「Linux 文件层」。（原文：The only production implementation. There is intentionally no Node fs fallback.）

### `electron/services/__tests__/external-file-grant-service.test.ts`

- 单次授权：消费后即删除，不能重放。

### `electron/services/external-file-grant-service.ts`

- `ExternalFileGrantOperation`：短期外部文件授权由主进程签发并保存在内存中。渲染进程只能携带授权标识， 不能借此传入任意绝对路径。
- `ResolvedExternalFileGrant`：控制器取得的是不透明能力，须交根句柄文件助手执行，不能当作 Node 路径。（原文：This is an opaque main-process capability, not a path approved for Node fs. Controllers must hand it to windowsSafeFileSystem, which opens it from the root handle without following reparse points.）
- 为用户在保存对话框或“新建文件夹”选择器中选定、可能尚不存在的单一子项签发精确授权。 授权固定父目录与子项名称，渲染进程既不能改名也不能追加子路径。
- 仅供主进程在同一次已授权业务操作的临界点复核边界；不会新增一次使用。 渲染进程从未得到该服务实例，不能借此绕过有限次数约束。
- 仅供主进程内仍以路径为入参、并自行做无跟随/防覆盖校验的服务（便携归档导出与恢复）使用： 把一次精确文件授权解析成路径。目录范围授权不能冒充精确授权（且不会被消费）， 并在交出路径前复核授权时的父目录仍是同一个目录。渲染进程拿不到本服务实例。
- 项目服务自己持有内部路径，此边界只传作者选择的根。（原文：Project services own their internal paths; only the selected root crosses this boundary.）
- `externalFileGrants`：主进程进程内唯一授权登记处；授权绝不落盘。

### `electron/services/official-homepage-navigation.ts`

- `isOfficialHomepageUrl`：官网只认可精确的官方仓库 URL，不能把相似主机及附加路径或查询视作同一授权。（原文：Matches only the one official repository URL; paths, queries, and lookalike hosts are not trusted.）
- `createOfficialHomepageWindowOpenHandler`：弹窗不在 Electron 渲染层打开，精确匹配的官网交给系统默认浏览器。（原文：Keeps popup requests out of the Electron renderer. The one exact official homepage is delegated to the operating system's default browser instead.）
- `preventRendererNavigation`：渲染端发起的导航不得替换应用主框架。（原文：The app never lets renderer-initiated navigation replace its own main frame.）

### `electron/services/writing-skill-package.ts`

- `path`：主进程对话框返回的绝对路径；不接受渲染层传入。

### `electron/utils/remembered-dialog.ts`

- `lastDirectory`：Electron 43 起不给 defaultPath 时对话框固定打开「下载」，系统不再记住上次目录： https://github.com/electron/electron/blob/main/docs/breaking-changes.md#behavior-changed-dialog-methods-default-to-downloads-directory

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/settings/model-provider-resource.ts`

- `openModelProviderResource`：服务商资源只允许从白名单选择，经可信的主进程 IPC 打开。（原文：Open only an allowlisted provider resource through the trusted main-process IPC boundary.）

## 余下文件口径（注释清理 #852 第 8 个 PR，.cs、.m、.sql 与 #971、#1038 动过的文件）

### `electron/security/windows-safe-file-system.cs`

- 文件头：助手作为 extraResource 随包发布，不依赖 Node 的路径 API；根目录句柄以下每一级都用 OBJ_DONT_REPARSE 打开，junction 或符号链接替换不能把之后的读、mkdir、列目录或原子替换引到根外。（原文：This helper is deliberately shipped as an extraResource instead of relying on Node's path APIs. It opens every component below the supplied root directory handle with OBJ_DONT_REPARSE, so a junction/symlink replacement cannot redirect a later read, mkdir, list, or atomic replacement outside that root.）
- `OpenRoot`：作者授权的根只绑定一次目录句柄。根可能合法地位于父级 junction 之下，所以只有这次绝对路径打开允许解析重解析点；所有子项经 OpenRelative 打开，保持 OBJ_DONT_REPARSE 与 FILE_OPEN_REPARSE_POINT。（原文：The user-authorized root is bound to a directory handle once. It may legitimately sit below a parent junction, so only this initial, absolute open is allowed to resolve reparse points. All child opens keep OBJ_DONT_REPARSE and FILE_OPEN_REPARSE_POINT via OpenRelative.）
- `TargetIsOpenElsewhere`：替换被其他程序打开的目标返回 ACCESS_DENIED，只读目标也返回它；只有被打开的目标会以 SHARING_VIOLATION 拒绝独占打开。只读目标在其他程序关闭后仍不可写，所以保持通用失败。（原文：Replacing a target that another program holds open fails with ACCESS_DENIED, which a read-only target also returns. Only an open target refuses an exclusive open with SHARING_VIOLATION. A read-only target stays unwritable after the other program closes it, so it keeps the generic failure.）
- `AtomicWriteSession`：见上文 `windows-safe-file-system.ts` 一节的 `invokeBundledAtomicWrite`。（原文：Holds the temporary file and directory handles until main-process lease validation decides commit/cancel.）
- 列目录：目录里可能合法地含有系统兼容 junction（例如 C:\Documents and Settings）。略过它们，递归枚举仍可用，又不让该项可穿越：任何显式访问仍经 OpenRelative 的 OBJ_DONT_REPARSE 失败关闭。（原文：A directory may legitimately contain system compatibility junctions (for example C:\Documents and Settings). Omitting them keeps recursive enumeration usable without making the entry traversable: any explicit access still goes through OBJ_DONT_REPARSE in OpenRelative and fails closed.）
- `Program`：每个进程只处理一个请求，经 stdin/stdout 与 TypeScript 侧通信。字段名按大小写不敏感匹配，仅大小写不同的重复键会被拒绝（AsObject）。

### `electron/security/darwin-safe-file-system.m`

- 文件头：助手刻意原生实现，不退回 Node fs；每一级路径都从可信目录描述符以 openat(2) 加 O_NOFOLLOW 打开，符号链接替换不能把之后的操作引出能力根。（原文：This helper is deliberately native instead of a Node fs fallback. Every path component is opened from a trusted directory descriptor with openat(2) and O_NOFOLLOW, so a symlink replacement cannot redirect a later operation out of the capability root.）
- 原子写：主进程检查项目租约期间描述符保持打开，与 Windows 助手的 ready/commit 边界一致。（原文：The descriptors remain open while the main process checks the project lease. This mirrors the ready/commit boundary used by the Windows helper.）
