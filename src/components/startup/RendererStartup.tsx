import { ignoreFailure, ignoreFailureSync } from '../../shared/ignore-failure'
import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { useLocaleStore } from '../../stores/locale-store'
import { ipc } from '../../services/ipc-client'
import { systemColorTheme, useAppearanceStore, type AppearanceBootstrapDependencies } from '../../stores/appearance-bootstrap'
import type { StartupMigrationNotice, StartupBlockedCode } from '../../shared/startup-contract'
import { Button } from '../ui/Button'
import { useUsageStats } from '../usage-stats/usage-stats-store'
import { usePromptLedger } from '../star-prompt/prompt-ledger'

const desktopStartup: AppearanceBootstrapDependencies = {
  waitForMainReady: () => ipc.invoke('startup:get-state'),
  acknowledgeReadback: ack => ipc.invoke('startup:appearance-ack', ack),
}
const loadApp = () => import('../../App')
const MIGRATION_NOTICE_STORAGE_KEY = 'ai-novel-writer-dismissed-migration-generation'

export default function RendererStartup({
  loadWorkspace = loadApp,
  dependencies = desktopStartup,
}: {
  loadWorkspace?: () => Promise<{ default: ComponentType }>
  dependencies?: AppearanceBootstrapDependencies
}) {
  const text = useLocaleStore(state => state.text)
  const [Workspace, setWorkspace] = useState<ComponentType | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [migrationNotice, setMigrationNotice] = useState<StartupMigrationNotice & { globalGeneration: string }>()
  const [blockedCode, setBlockedCode] = useState<StartupBlockedCode>()
  const [mainReady, setMainReady] = useState(false)
  const [noticeDismissed, setNoticeDismissed] = useState(false)
  const startupDependencies = useMemo(() => ({ ...dependencies, waitForMainReady: async () => {
    const state = await dependencies.waitForMainReady()
    if (state.launchId) usePromptLedger.setState({ launchId: state.launchId })
    const nextNotice = state.state === 'ready' && state.migrationNotice
      ? { ...state.migrationNotice, globalGeneration: state.globalGeneration } : undefined
    setMigrationNotice(nextNotice)
    const dismissed = nextNotice && ignoreFailureSync('migration notice preference unavailable', () =>
      (dependencies.storage ?? (() => window.localStorage))().getItem(MIGRATION_NOTICE_STORAGE_KEY) === nextNotice.globalGeneration)
    setNoticeDismissed(dismissed ?? false)
    setBlockedCode(state.code)
    setMainReady(state.state === 'ready')
    return state
  } }), [dependencies])
  const phase = useAppearanceStore(state => state.phase)
  const usageNoticeFirst = useUsageStats(state => state.asking)
  const notice = useAppearanceStore(state => state.notice)
  const theme = useAppearanceStore(state => state.profile?.colorTheme) ?? (dependencies.systemTheme ?? systemColorTheme)()
  useEffect(() => {
    if (Workspace || !ipc.isElectron) return
    return ipc.on('window:close-requested', ({ requestId }) => {
      void ignoreFailure('window close request reply failed', () =>
        ipc.invoke('window:resolve-close', requestId, 'proceed'))
    })
  }, [Workspace])
  useEffect(() => {
    let disposed = false
    void useAppearanceStore.getState().bootstrap(startupDependencies).then(async ready => {
      if (!ready || disposed) return
      const [module] = await Promise.all([loadWorkspace(), useUsageStats.getState().ask()])
      if (!disposed) setWorkspace(() => module.default)
    }).catch(() => { if (!disposed) setLoadFailed(true) })
    return () => { disposed = true }
  }, [attempt, startupDependencies, loadWorkspace])
  if (Workspace) return <>
    <Workspace />
    {phase === 'blocked' && <div role="alert" className="fixed inset-x-0 top-10 z-50 bg-[var(--color-panel)] px-4 py-2 text-center text-[var(--color-warning-text)]">{notice}</div>}
    {phase !== 'blocked' && !usageNoticeFirst && !noticeDismissed && migrationNotice && (migrationNotice.legacySourceIgnored || migrationNotice.preservedUnknownCount > 0) &&
      <div className="paper-ink pi-overlay-host" data-theme={theme}><div role="status" className="startup-migration-notice fixed inset-x-0 top-10 z-50 [-webkit-app-region:no-drag] flex items-center justify-center gap-4 border-b border-[var(--rule-strong)] bg-[var(--surface)] px-4 py-2 text-[var(--ink)]">
        <span>{migrationNotice.legacySourceIgnored ? text('旧来源已保留，后续修改需明确导入，当前不会自动回灌。', 'The legacy source is preserved. Later changes require an explicit import and will not sync automatically. ', '旧データは元の場所に残っています。今後の変更は自動で反映されないため、手動で取り込んでください。') : ''}{migrationNotice.preservedUnknownCount > 0 ? text('未导入的内容已保留在原处。', 'Content that was not imported remains in its original location.', '取り込まなかった内容は元の場所に残っています。') : ''}</span>
        <Button variant="secondary" size="sm" onClick={() => {
          setNoticeDismissed(true)
          ignoreFailureSync('migration notice dismissal not saved', () => {
            (dependencies.storage ?? (() => window.localStorage))().setItem(MIGRATION_NOTICE_STORAGE_KEY, migrationNotice.globalGeneration)
          })
        }}>{text('知道了', 'Dismiss', '了解')}</Button>
      </div></div>}
  </>
  const blocked = phase === 'blocked' || loadFailed
  const generalBlock = text('工作台暂时无法加载。现有配置已保留，请重新启动应用。', 'The workspace could not be loaded. Your settings are preserved. Please restart the app.', '設定は保持されていますが、ワークスペースを読み込めませんでした。アプリを再起動してください。')
  const mainBlockedMessage: Record<StartupBlockedCode, string> = {
    GLOBAL_DATA_BLOCKED: generalBlock,
    GLOBAL_DISK_FULL: text('现有配置已保留，但磁盘空间不足。请清理磁盘后重新启动应用。', 'Your settings are preserved, but the disk is full. Free up space, then restart the app.', '設定は保持されていますが、ディスクの空き容量が不足しています。空きを確保してアプリを再起動してください。'),
    GLOBAL_DATA_UNWRITABLE: text('现有配置已保留，但数据文件夹没有写入权限或正被占用。请关闭同步盘、杀毒软件后重新启动应用。', 'Your settings are preserved, but the data folder is locked or not writable. Close sync or antivirus tools, then restart the app.', '設定は保持されていますが、データフォルダーが使用中か、書き込み権限がありません。同期アプリやウイルス対策ソフトを閉じてアプリを再起動してください。'),
    GLOBAL_MODEL_CREDENTIALS_DIFFER: text('新旧配置中同一模型的凭据不同。两份配置均已保留，请处理冲突后重新启动应用。', 'The same model has different credentials in the old and new settings. Both copies are preserved. Resolve the conflict and restart the app.', '新旧の設定で同じモデルの認証情報が異なります。両方の設定を残しているので、競合を解消してアプリを再起動してください。'),
  }
  return (
    <main className="paper-ink flex h-screen flex-col items-center justify-center gap-4 px-8" data-theme={theme} aria-busy={!blocked}>
      <h1 className="text-xl font-semibold">{blocked ? text('启动尚未完成', 'Startup is incomplete', '起動が完了していません') : text('正在检查现有配置', 'Checking existing settings', '現在の設定を確認中')}</h1>
      <p role={blocked ? 'alert' : 'status'} className="max-w-xl text-center">
        {blocked ? blockedCode ? mainBlockedMessage[blockedCode] : notice ?? generalBlock : text('确认配置和外观偏好后，将打开工作台。', 'The workspace will open after settings and appearance preferences are verified.', '設定と外観の確認が済むと、ワークスペースが開きます。')}
      </p>
      {blocked && <>
        <p className="max-w-xl text-center text-sm text-[var(--ink-2)]">{text('若全局配置存在冲突，请处理后重新启动应用。此页面不会用默认值覆盖现有配置。', 'Resolve any global settings conflicts, then restart the app. This page will not replace your settings with defaults.', '全体設定の競合を解消してアプリを再起動してください。この画面で既存の設定が初期値に戻ることはありません。')}</p>
        <Button variant="secondary" onClick={() => { setLoadFailed(false); setAttempt(value => value + 1) }}>{text('重新检查', 'Check again', '再確認')}</Button>
        <Button variant="secondary" onClick={() => {
          if (!useAppearanceStore.getState().resetAppearance()) return
          setLoadFailed(false); setAttempt(value => value + 1)
        }}>{text('重置外观偏好为默认（不影响其它配置）', 'Reset appearance preferences to defaults (other settings are kept)', '外観だけを初期設定に戻す')}</Button>
        {mainReady && <Button variant="secondary" onClick={() => { void ignoreFailure('window close failed', () =>
          ipc.invoke('window:close')) }}>{text('关闭应用', 'Close app', 'アプリを閉じる')}</Button>}
      </>}
    </main>
  )
}
