import type { CSSProperties } from 'react'
import { CircleAlert, CircleCheck, Download, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { stateProblem, type UpdatePresentation } from '../../services/update-presentation'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { getUpdateCardCopy } from '../updates/update-card-copy'
import { getUpdateRetryAction } from '../updates/update-retry-action'
import { useUpdateInstallGuard } from '../updates/use-update-install-guard'
import { useUpdateState } from '../updates/use-update-state'
import { Button } from '../ui/Button'
import { DangerConfirm } from '../ui/DangerConfirm'
import { Menu } from '../ui/Menu'
import { InkDialog } from './InkDialog'

type UpdateModel = ReturnType<typeof useUpdateState>
type InstallGuard = ReturnType<typeof useUpdateInstallGuard>

function StatusIcon({ kind }: { kind: UpdatePresentation['kind'] }) {
  if (kind === 'manual-error') return <CircleAlert aria-hidden="true" />
  if (kind === 'not-available' || kind === 'downloaded') return <CircleCheck aria-hidden="true" />
  if (kind === 'checking' || kind === 'downloading') return <LoaderCircle className="stage-update-spin" aria-hidden="true" />
  return <Download aria-hidden="true" />
}

function InstallBlockedDialogs({ guard }: { guard: InstallGuard }) {
  const text = useLocaleStore(s => s.text)
  const { block, dismiss, discardAndInstall, unsavedItemCount, activeRunCount } = guard
  return (
    <>
      <InkDialog
        open={block === 'workflow'}
        onOpenChange={open => { if (!open) dismiss('workflow') }}
        title={text('创作任务尚未结束，暂不能更新', 'Creative tasks are not finished yet', '執筆タスクが未完了のため更新できません')}
        description={text(
          `还有 ${activeRunCount} 个创作任务没结束，结果可能还没写完整。请先完成或取消它们，再重启更新。`,
          `${activeRunCount} creative task${activeRunCount === 1 ? ' is' : 's are'} still running, paused, waiting, or being finalized. Finish or cancel them before restarting to update.`,
          `${activeRunCount}件の執筆タスクが未完了で、結果がすべて書き込まれていない可能性があります。完了またはキャンセルしてから再起動して更新してください。`,
        )}
        footer={<Button variant="primary" onClick={() => dismiss('workflow')}>{text('知道了，返回处理任务', 'Got it, return to tasks', 'タスクに戻る')}</Button>}
      />
      <DangerConfirm
        open={block === 'unsaved'}
        onOpenChange={open => { if (!open) dismiss('unsaved') }}
        title={text('请先处理未保存的修改', 'Handle unsaved changes first', '先に未保存の変更を確認してください')}
        consequence={text(
          `当前有 ${unsavedItemCount} 项未保存的修改。重启更新会关闭应用。`,
          `You have ${unsavedItemCount} unsaved edit${unsavedItemCount === 1 ? '' : 's'}. Restarting to update closes the app.`,
          `未保存の変更が${unsavedItemCount}件あります。再起動して更新するとアプリが閉じます。`,
        )}
        recoverability={text('放弃的修改无法恢复。想保留就选「返回保存」。', 'Discarded edits cannot be recovered. Choose “Go back and save” to keep them.', '破棄した変更は復元できません。残すには「戻って保存」を選んでください。')}
        cancelLabel={text('返回保存', 'Go back and save', '戻って保存')}
        confirmLabel={text('放弃修改并重启更新', 'Discard changes and restart', '変更を破棄して再起動・更新')}
        onConfirm={discardAndInstall}
      />
    </>
  )
}

function UpdateActions({ model, guard, compact }: { model: UpdateModel; guard: InstallGuard; compact: boolean }) {
  const text = useLocaleStore(s => s.text)
  const { presentation, manualActionError, state, isDeferring, lastReminderDays } = model
  if (presentation.kind === 'manual-error') {
    const problem = manualActionError ?? stateProblem(state.error)
    if (problem && !problem.retryable) return null
    const retry = {
      install: { label: text('再次尝试重启更新', 'Try restarting the update again', '再起動と更新を再試行'), run: guard.install },
      defer: { label: text('重试保存提醒时间', 'Retry saving the reminder', '通知日時の保存を再試行'), run: () => void model.deferReminder(lastReminderDays) },
      download: { label: text('重试下载更新', 'Retry download', '更新のダウンロードを再試行'), run: () => void model.downloadUpdate() },
      'open-release': { label: text('重试打开下载页', 'Retry opening download page', 'ダウンロードページを開く操作を再試行'), run: () => void model.openRelease() },
      check: { label: text('重试检查', 'Retry check', '更新の確認を再試行'), run: () => void model.checkForUpdates() },
    }[getUpdateRetryAction(problem?.failure.code)]
    return <div className="stage-update-actions"><Button variant="secondary" size="sm" onClick={retry.run}>{retry.label}</Button></div>
  }
  const defer = presentation.canDefer && (compact
    ? (
      <Menu
        label={text('稍后提醒', 'Remind me later', '後で通知')}
        trigger={{ content: text('稍后提醒', 'Remind me later', '後で通知'), size: 'sm' }}
        groups={[{ id: 'later', items: [
          { id: '7', label: text('7 天后提醒', 'In 7 days', '7日後に通知'), disabled: isDeferring, onSelect: () => void model.deferReminder(7) },
          { id: '30', label: text('30 天后提醒', 'In 30 days', '30日後に通知'), disabled: isDeferring, onSelect: () => void model.deferReminder(30) },
        ] }]}
      />
    )
    : (
      <>
        <Button variant="text" size="sm" disabled={isDeferring} onClick={() => void model.deferReminder(7)}>{text('7 天后提醒', 'Remind me in 7 days', '7日後に通知')}</Button>
        <Button variant="text" size="sm" disabled={isDeferring} onClick={() => void model.deferReminder(30)}>{text('30 天后提醒', 'Remind me in 30 days', '30日後に通知')}</Button>
      </>
    ))
  return (
    <div className="stage-update-actions">
      {presentation.canDownload && <Button variant="secondary" size="sm" onClick={() => void model.downloadUpdate()}>{text('下载更新', 'Download update', '更新をダウンロード')}</Button>}
      {presentation.canOpenRelease && (
        <Button variant="secondary" size="sm" onClick={() => void model.openRelease()}>
          <ExternalLink size={13} aria-hidden="true" />{text('打开下载页', 'Open download page', 'ダウンロードページを開く')}
        </Button>
      )}
      {presentation.canInstall && <Button variant="secondary" size="sm" onClick={guard.install}>{text('立即重启更新', 'Restart and update now', '今すぐ再起動して更新')}</Button>}
      {defer}
    </div>
  )
}

function UpdateStatus({ model, guard, compact }: { model: UpdateModel; guard: InstallGuard; compact: boolean }) {
  const text = useLocaleStore(s => s.text)
  const { presentation, state, manualActionError } = model
  const copy = getUpdateCardCopy(presentation, state, text, currentInterfaceLocale(), manualActionError)
  const progress = Math.min(100, Math.max(0, Math.round(state.downloadProgress?.percent ?? 0)))
  return (
    <section
      className="stage-update"
      data-kind={presentation.kind}
      role={presentation.kind === 'manual-error' ? 'alert' : 'status'}
      aria-live="polite"
      aria-label={text('应用更新', 'App updates', 'アプリの更新')}
    >
      <span className="stage-update-icon"><StatusIcon kind={presentation.kind} /></span>
      <div className="stage-update-body">
        <p className="stage-update-title">{copy.title}</p>
        <p className="stage-update-text">{copy.description}</p>
        {presentation.showProgress && (
          <div className="stage-update-progress" role="progressbar" aria-label={text('下载进度', 'Download progress', 'ダウンロードの進捗')} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ '--w': `${progress}%` } as CSSProperties} />
            <b className="pi-num">{progress}%</b>
          </div>
        )}
        <UpdateActions model={model} guard={guard} compact={compact} />
      </div>
    </section>
  )
}

export function LibraryUpdateCard() {
  const model = useUpdateState()
  const guard = useUpdateInstallGuard(model.requestInstall)
  const show = model.presentation.visible && model.presentation.kind !== 'checking' && model.presentation.kind !== 'not-available'
  return (
    <>
      {show && <UpdateStatus model={model} guard={guard} compact />}
      <InstallBlockedDialogs guard={guard} />
    </>
  )
}

export function UpdateSettings() {
  const text = useLocaleStore(s => s.text)
  const model = useUpdateState()
  const guard = useUpdateInstallGuard(model.requestInstall)
  const { presentation } = model

  return (
    <div className="stage-update-settings">
      <div className="stage-set-row">
        <div>
          <p className="stage-set-row-title">{text('检查更新', 'Check for updates', '更新を確認')}</p>
          <p className="stage-set-row-desc">{presentation.kind === 'disabled'
            ? text('更新检查只在已安装的 Windows 或 macOS 应用中可用。', 'Update checks are available in the installed Windows or macOS app only.', '更新を確認できるのは、インストール済みのWindows版またはmacOS版アプリです。')
            : text('从 GitHub Release 检查新的正式版。', 'Check GitHub Releases for new stable versions.', 'GitHub Releaseで新しい正式版を確認します。')}</p>
        </div>
        <div className="stage-set-row-ctl">
          <Button variant="secondary" size="sm" disabled={!presentation.canCheck} onClick={() => void model.checkForUpdates()}>
            <RefreshCw size={13} className={presentation.kind === 'checking' ? 'stage-update-spin' : undefined} aria-hidden="true" />
            {presentation.kind === 'checking' ? text('正在检查', 'Checking', '確認中') : text('检查更新', 'Check for updates', '更新を確認')}
          </Button>
        </div>
      </div>
      {presentation.visible && <UpdateStatus model={model} guard={guard} compact={false} />}
      <InstallBlockedDialogs guard={guard} />
    </div>
  )
}
