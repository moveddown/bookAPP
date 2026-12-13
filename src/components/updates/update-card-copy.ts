import type { LocalizedText } from '../../i18n/core'
import { catalogNote, failureText } from '../../i18n/app-errors'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { stateProblem, type UpdatePresentation, type UpdateProblem, type UpdateState } from '../../services/update-presentation'

export type UpdateText = LocalizedText

export function getUpdateCardCopy(
  presentation: UpdatePresentation,
  state: UpdateState,
  text: UpdateText,
  locale: ErrorDisplayLocale,
  manualActionError?: UpdateProblem,
) {
  const version = state.availableVersion ? `v${state.availableVersion}` : text('新版本', 'A new version', '新バージョン')

  switch (presentation.kind) {
    case 'checking':
      return { title: text('正在检查更新', 'Checking for updates', '更新を確認中'), description: text('正在检查 GitHub Release 中的新正式版。', 'Checking GitHub Releases for a new stable version.', 'GitHub Releaseで新しい正式版を確認しています。') }
    case 'not-available':
      return { title: text('已是最新版本', 'You are up to date', '最新バージョンです'), description: text('当前安装的版本已经是最新正式版。', 'The installed version is already the latest stable release.', '現在インストールされているのは最新の正式版です。') }
    case 'available':
      return state.updateAction === 'open-release'
        ? { title: text('发现新版本', 'New version found', '新バージョンが見つかりました'), description: text(`${version} 已可获取。打开下载页可获取适用于 macOS 的安装包。`, `${version} is available. Open the download page to get the macOS installer.`, `${version}を利用できます。ダウンロードページからmacOS用のインストーラーを入手できます。`) }
        : { title: text('发现新版本', 'New version found', '新バージョンが見つかりました'), description: text(`${version} 已可获取。点击“下载更新”后将在后台准备安装包。`, `${version} is available. Select “Download update” to prepare the installer in the background.`, `${version}を利用できます。「更新をダウンロード」を押すと、バックグラウンドでインストーラーを準備します。`) }
    case 'downloading':
      return { title: text('正在下载更新', 'Downloading update', '更新をダウンロード中'), description: text(`${version} 正在后台下载，您可以继续创作。`, `${version} is downloading in the background. You can keep writing.`, `${version}をバックグラウンドでダウンロードしています。そのまま執筆を続けられます。`) }
    case 'downloaded':
      return { title: text('更新已准备就绪', 'Update ready to install', '更新の準備ができました'), description: text(`${version} 已下载完成。重启后将开始安装。`, `${version} has finished downloading. Restart to begin installation.`, `${version}のダウンロードが完了しました。再起動するとインストールが始まります。`) }
    case 'manual-error':
      return { title: text('无法完成更新操作', 'Could not complete update action', '更新操作を完了できませんでした'), description: failureText(locale, (manualActionError ?? stateProblem(state.error))?.failure, { fallback: catalogNote('error.updateOperationFailed') }) }
    default:
      return { title: '', description: '' }
  }
}
