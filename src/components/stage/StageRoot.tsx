import type { ReactNode } from 'react'
import { useLocaleStore } from '../../stores/locale-store'
import type { Theme } from '../../stores/theme-store'
import { ErrorBoundary } from '../ErrorBoundary'
import type { WindowCloseGuard } from '../layout/use-window-close-guard'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import ExitGuardDialog from './ExitGuardDialog'

function StageFallback({ retry }: { retry: () => void }) {
  const text = useLocaleStore(s => s.text)
  return (
    <main className="stage-fallback">
      <EmptyState
        heading={text('创作流程界面出错了', 'The creative flow layout ran into a problem', '執筆工程の画面でエラーが発生しました')}
        description={text(
          '已打开的页面和没保存的内容都还在。点重试重新显示界面；仍然出错就关闭窗口，关闭前会问你是否保存。',
          'Your open pages and unsaved changes are kept. Retry to show the layout again. If it keeps failing, close the window; you will be asked whether to save first.',
          '開いていたページと未保存の内容は残っています。「再試行」で画面を開き直し、それでもエラーが出る場合はウィンドウを閉じてください（閉じる前に保存を確認します）。',
        )}
        action={<Button variant="primary" onClick={retry}>{text('重试', 'Retry', '再試行')}</Button>}
      />
    </main>
  )
}

export default function StageRoot({ theme, exitGuard, children }: { theme: Theme; exitGuard: WindowCloseGuard; children: ReactNode }) {
  return (
    <div className="paper-ink stage-root" data-theme={theme}>
      <ErrorBoundary fallback={retry => <StageFallback retry={retry} />}>{children}</ErrorBoundary>
      <ExitGuardDialog guard={exitGuard} />
    </div>
  )
}
