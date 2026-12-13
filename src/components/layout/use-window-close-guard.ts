import { useEffect, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { saveDirtyEditorChangesForExit, useEditorStore } from '../../stores/editor-store'
import { countUnsavedEditorItems } from '../../stores/editor-unsaved'
import { discardAllEditorChanges } from '../../stores/editor-discard'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { ipc } from '../../services/ipc-client'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { displayedErrorMessage, authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'

export interface ExitRequest {
  requestId: string
  workflowBlocked?: boolean
}

export function useWindowCloseGuard() {
  const [exitRequest, setExitRequest] = useState<ExitRequest | null>(null)
  const [exitBusy, setExitBusy] = useState(false)
  const [exitError, setExitError] = useState<string | null>(null)

  useEffect(() => ipc.on('window:close-requested', ({ requestId }) => {
    const projectPath = useProjectStore.getState().currentProject?.path
    const hasActiveWorkflow = !!projectPath && useWorkflowStore.getState().activeRuns.some(
      run => sameProjectPathKey(run.projectPath, projectPath),
    )
    if (hasActiveWorkflow) {
      setExitError(null)
      setExitRequest({ requestId, workflowBlocked: true })
      return
    }
    const editor = useEditorStore.getState()
    if (countUnsavedEditorItems(editor.tabs, editor.draftLedgers) === 0) {
      void ipc.invoke('window:resolve-close', requestId, 'proceed').then(result => {
        if (!result.success) console.error('[WindowCloseGuard] 退出请求已失效')
      }).catch(error => console.error('[WindowCloseGuard] 退出请求失败:', error))
      return
    }
    setExitError(null)
    setExitRequest({ requestId })
  }), [])

  const cancelExit = async () => {
    const request = exitRequest
    if (!request || exitBusy) return
    setExitBusy(true)
    try {
      const result = await ipc.invoke('window:resolve-close', request.requestId, 'cancel')
      if (!result.success) throw authorError(currentInterfaceLocale(), { note: note('退出请求已失效，请重试', 'The exit request expired. Try again.', '終了の要求が無効になりました。もう一度お試しください。') })
      setExitRequest(null)
      setExitError(null)
    } catch (error) {
      setExitError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setExitBusy(false)
    }
  }

  const discardAndExit = async () => {
    const request = exitRequest
    if (!request || request.workflowBlocked || exitBusy) return
    setExitBusy(true)
    setExitError(null)
    try {
      const result = await ipc.invoke('window:resolve-close', request.requestId, 'proceed')
      if (!result.success) throw authorError(currentInterfaceLocale(), { note: note('退出请求已失效，请重试', 'The exit request expired. Try again.', '終了の要求が無効になりました。もう一度お試しください。') })
      discardAllEditorChanges()
      setExitRequest(null)
    } catch (error) {
      setExitError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setExitBusy(false)
    }
  }

  const saveAndExit = async () => {
    const request = exitRequest
    if (!request || request.workflowBlocked || exitBusy) return
    setExitBusy(true)
    setExitError(null)
    try {
      await saveDirtyEditorChangesForExit(useProjectStore.getState().currentProject?.path)
      const result = await ipc.invoke('window:resolve-close', request.requestId, 'proceed')
      if (!result.success) throw authorError(currentInterfaceLocale(), { note: note('退出请求已失效，请重试', 'The exit request expired. Try again.', '終了の要求が無効になりました。もう一度お試しください。') })
    } catch (error) {
      setExitError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setExitBusy(false)
    }
  }

  return { exitRequest, exitBusy, exitError, cancelExit, discardAndExit, saveAndExit }
}

export type WindowCloseGuard = ReturnType<typeof useWindowCloseGuard>
