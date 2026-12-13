import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { useDialogFocusReturn } from '../ui/focus-return'
import { useInkOverlayHost } from '../ui/ink-overlay'
import { keepToastStackClickable } from '../ui/ToastStack'
import type { WindowCloseGuard } from '../layout/use-window-close-guard'

export default function ExitGuardDialog({ guard }: { guard: WindowCloseGuard }) {
  const text = useLocaleStore(s => s.text)
  const { exitRequest, exitBusy, exitError, cancelExit, discardAndExit, saveAndExit } = guard
  const blocked = Boolean(exitRequest?.workflowBlocked)
  const focusReturn = useDialogFocusReturn()
  const host = useInkOverlayHost()
  if (!host) return null
  return (
    <DialogPrimitive.Root open={exitRequest !== null} onOpenChange={open => { if (!open) void cancelExit() }}>
      <DialogPrimitive.Portal container={host}>
        <div className="pi-prompt-layer">
          <DialogPrimitive.Overlay className="pi-scrim stage-exit-scrim" />
          <DialogPrimitive.Content className="pi-dialog stage-dialog stage-exit-dialog" onPointerDownOutside={keepToastStackClickable}
            onOpenAutoFocus={focusReturn.remember} onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
            <div className="pi-dialog-head">
              <DialogPrimitive.Title className="pi-dialog-title">
                {blocked ? text('创作任务仍在运行', 'A writing task is still running', '執筆タスクが実行中です') : text('退出前处理未保存的内容', 'Handle unsaved changes before exiting', '終了前に未保存の変更を確認')}
              </DialogPrimitive.Title>
            </div>
            <div className="pi-dialog-body">
              <DialogPrimitive.Description className="pi-dialog-text">
                {blocked
                  ? text('请等当前任务完成，或在运行侧页里取消任务后再退出。', 'Wait for the current task to finish, or cancel it in the run sheet before exiting.', '現在のタスクが完了するのを待つか、「実行パネル」でタスクをキャンセルしてから終了してください。')
                  : text('保存会用各编辑器当前的项目会话写入；有内容无法安全保存，或保存期间又有输入时，应用不会退出。', 'Each editor saves through its current project session. The app stays open if something cannot be saved safely or new input arrives while saving.', '各エディターの現在のプロジェクトセッションに保存します。安全に保存できない内容がある場合や、保存中に新たな入力があった場合、アプリは終了しません。')}
              </DialogPrimitive.Description>
              {exitError && <p className="stage-dialog-error" role="alert">{exitError}</p>}
            </div>
            <div className="pi-dialog-foot">
              <Button variant="secondary" disabled={exitBusy} onClick={() => void cancelExit()}>
                {blocked ? text('知道了', 'OK', '了解') : text('取消', 'Cancel', 'キャンセル')}
              </Button>
              {!blocked && (
                <>
                  <Button variant="danger" disabled={exitBusy} onClick={() => void discardAndExit()}>{text('放弃并退出', 'Discard and exit', '変更を破棄して終了')}</Button>
                  <Button variant="primary" disabled={exitBusy} aria-busy={exitBusy || undefined} onClick={() => void saveAndExit()}>
                    {exitBusy ? text('正在处理…', 'Working…', '処理中…') : text('保存并退出', 'Save and exit', '保存して終了')}
                  </Button>
                </>
              )}
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
