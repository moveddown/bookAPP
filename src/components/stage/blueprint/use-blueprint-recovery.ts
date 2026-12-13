import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../../services/ipc-client'
import { launchCreativeWorkflow } from '../../../services/workflows/creative-workflow-launcher'
import { parseTextBlueprintsStrict } from '../../../services/workflows/directory-workflow'
import { workflowMainProcessError } from '../../../services/workflows/workflow-project-session'
import { specificWriteFailure } from '../../../services/specific-write-failure'
import { authorError, displayedErrorMessage } from '../../../i18n/app-errors'
import { note } from '../../../shared/failure'
import { copyLocale } from '../../../i18n/core'
import { structuredContractDiagnostic, structuredContractDiagnosticText } from '../../../shared/structured-contract-diagnostic'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import { registerEditorExitSaveHandler, useEditorStore, type EditorTab, type PlanningRecoverySaveSnapshot } from '../../../stores/editor-store'
import { currentInterfaceLocale } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { currentProjectSessionForPath, isCurrentProjectSession } from '../../editor/use-chapter-blueprints'
import { useDraftUnits } from '../../../hooks/useDraftUnits'
import { BLUEPRINT_BRIDGE_FIELDS, recoveryBridgeOrigins, type BlueprintBridge } from '../../../shared/blueprint-bridge-fields'
import { candidateBlueprintsByChapter } from '../../../shared/blueprint-semantic-contract'

type ChapterBridge = { chapterNumber: number } & BlueprintBridge

function keptSettledBridges(submitted: readonly ChapterBridge[], persisted: readonly ChapterBridge[], draft: string): PlanningRecoverySaveSnapshot['keptBridges'] {
  const model = candidateBlueprintsByChapter(draft)
  const saved = new Map(persisted.map(item => [item.chapterNumber, item] as const))
  return submitted.flatMap(item => {
    const origins = recoveryBridgeOrigins(item, model.get(item.chapterNumber))
    const fields = BLUEPRINT_BRIDGE_FIELDS.flatMap(({ key }) => {
      const kept = saved.get(item.chapterNumber)?.[key]?.trim() ?? '', mine = item[key]?.trim() ?? ''
      return kept && kept !== mine && (mine || origins[key] !== 'model') ? [key] : []
    })
    return fields.length ? [{ chapterNumber: item.chapterNumber, fields }] : []
  })
}

export function useBlueprintRecovery(tab: EditorTab, projectKey: string) {
  const draftUnits = useDraftUnits()
  const [session] = useState(() => currentProjectSessionForPath(projectKey))
  const currentProject = useProjectStore(state => state.currentProject)
  const sessionCurrent = sameProjectSessionContext(session, projectSessionContextFromProject(currentProject))
  const [context, setContext] = useState(tab.planningRecovery)
  const [end, setEndState] = useState(String(tab.planningSaveEnd ?? ''))
  const endRef = useRef(end)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const currentTab = useEditorStore(state => state.tabs.find(item => item.id === tab.id)) ?? tab
  const failureText = useCallback((reason: unknown) => {
    const shown = currentInterfaceLocale()
    const diagnostic = structuredContractDiagnostic(reason)
    return diagnostic ? structuredContractDiagnosticText(copyLocale(shown), diagnostic) : displayedErrorMessage(shown, reason)
  }, [])

  const refresh = useCallback(async () => {
    const expectedSession = session
    const original = tab.planningRecovery
    if (!expectedSession || !isCurrentProjectSession(expectedSession) || !original) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，请重新打开恢复稿', 'The project session changed. Reopen the recovery draft.', 'プロジェクトのセッションが切り替わりました。復元稿を開き直してください。') })
    const next = await ipc.invokeWithProjectSession(expectedSession, 'generation:read-context', { handle: original.handle })
    if (!isCurrentProjectSession(expectedSession)) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换', 'The project session changed.', 'プロジェクトのセッションが切り替わりました。') })
    setContext(next)
    return next
  }, [session, tab.planningRecovery])
  useEffect(() => { void Promise.resolve().then(refresh).catch(reason => setError(failureText(reason))) }, [failureText, refresh])

  const save = useCallback(async (propagate = false) => {
    if (busyRef.current) { if (propagate) throw authorError(currentInterfaceLocale(), { note: note('保存仍在进行', 'Saving is still in progress.', 'まだ保存中です。') }); return }
    busyRef.current = true
    setBusy(true)
    const snapshot = useEditorStore.getState().tabs.find(item => item.id === tab.id)
    try {
      if (!session) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换', 'The project session changed.', 'プロジェクトのセッションが切り替わりました。') })
      const fresh = await refresh()
      const candidate = fresh.blueprintRecovery
      if (candidate?.writeState === 'unavailable') throw authorError(currentInterfaceLocale(), { note: note('旧恢复稿不能保存或续接，可继续编辑或复制', 'This recovery draft cannot be saved or continued. You can still edit or copy it.', '古い復元稿は保存も続行もできません。編集やコピーはできます。') })
      const originalRange = tab.planningRecovery?.blueprintRecovery?.editRange
      if (!snapshot || !candidate || candidate.leaseEpoch !== session.leaseId || !originalRange || !snapshot.planningSaveOperationId
        || candidate.writeState !== 'ready' && !candidate.saved) throw authorError(currentInterfaceLocale(), { note: note('当前无法保存，请等待生成结束或检查来源变化', 'Wait for generation to finish or check changed sources before saving.', '今は保存できません。生成の終了を待つか、元の内容の変更を確認してください。') })
      const pending = useEditorStore.getState().tabs.find(item => item.id === tab.id)?.planningSaveSnapshot
      if (pending?.status === 'saved' || candidate.saved && !pending) throw authorError(currentInterfaceLocale(), { note: note('本次恢复已保存，后续修改仅供复制。', 'This recovery is saved. Further edits can only be copied.', 'この復元は保存済みです。以降の編集はコピー用です。') })
      let submission = pending
      if (!submission) {
        const authorEnd = Number(endRef.current)
        if (!Number.isSafeInteger(authorEnd) || authorEnd < originalRange.from || authorEnd > originalRange.to) throw authorError(currentInterfaceLocale(), { note: note('请选择连续完整章节的终点', 'Choose the last complete consecutive chapter.', '連続した完全な章の終点を選んでください。') })
        const blueprints = parseTextBlueprintsStrict(snapshot.content ?? '', originalRange.from, authorEnd, currentInterfaceLocale(), 'author')
        submission = {
          content: snapshot.content ?? '', contentRevision: snapshot.contentRevision ?? 0,
          status: 'pending', channel: 'db:blueprint-commit-range',
          request: { mode: 'replace-range', operationId: snapshot.planningSaveOperationId,
            startChapter: originalRange.from, endChapter: authorEnd, blueprints,
            authorRecovery: { sourceHandle: candidate.sourceHandle, leaseEpoch: candidate.leaseEpoch } },
        } satisfies PlanningRecoverySaveSnapshot
        useEditorStore.getState().setPlanningSaveSnapshot(tab.id, submission)
      }
      if (submission.channel !== 'db:blueprint-commit-range') throw new Error('INVALID_PLANNING_SAVE_CHANNEL')
      const result = await ipc.invokeWithProjectSession(session, 'db:blueprint-commit-range', {
        ...submission.request, authorRecovery: { ...submission.request.authorRecovery, leaseEpoch: candidate.leaseEpoch },
      }, projectKey)
      if (!result.success && !pending && isCurrentProjectSession(session)) useEditorStore.getState().setPlanningSaveSnapshot(tab.id, undefined)
      if (!result.success) throw workflowMainProcessError(currentInterfaceLocale(), specificWriteFailure(result), '保存恢复蓝图失败', 'Could not save the recovered blueprints.', '復元したブループリントを保存できませんでした。')
      if (!isCurrentProjectSession(session)) return
      useEditorStore.getState().setPlanningSaveSnapshot(tab.id, { ...submission, status: 'saved',
        keptBridges: keptSettledBridges(submission.request.blueprints, result.receipt?.snapshot ?? [], candidate.draft) })
      useEditorStore.getState().settleTabSave(tab.id, submission)
      setError('')
      await refresh()
    } catch (reason) { setError(failureText(reason)); if (propagate) throw reason }
    finally { busyRef.current = false; setBusy(false) }
  }, [failureText, projectKey, refresh, session, tab.id, tab.planningRecovery])
  useEffect(() => {
    registerEditorExitSaveHandler({ tabId: tab.id, type: 'chapter-card', save: () => save(true) })
  }, [save, tab.id])

  const continuePlanning = async () => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true)
    try {
      if (!session) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换', 'The project session changed.', 'プロジェクトのセッションが切り替わりました。') })
      const fresh = await refresh()
      const continuation = fresh.planningContinuation
      if (!continuation?.remainingRange || !['ready', 'continued'].includes(continuation.state)) throw authorError(currentInterfaceLocale(), { note: note('当前不能继续，请等待生成结束或检查来源变化', 'Wait for generation to finish or check changed sources before continuing.', '今は続行できません。生成の終了を待つか、元の内容の変更を確認してください。') })
      await launchCreativeWorkflow({ workflow: 'generate_blueprint', params: { mode: 'append',
        startChapter: continuation.remainingRange.from, count: continuation.remainingRange.to - continuation.remainingRange.from + 1,
        targetUnits: continuation.targetUnits, restartFrom: continuation.sourceHandle,
      } }, session)
      await refresh()
      setError('')
    } catch (reason) { setError(failureText(reason)) }
    finally { busyRef.current = false; setBusy(false) }
  }

  const setEnd = (value: string) => {
    endRef.current = value
    setEndState(value)
    useEditorStore.setState(state => ({ tabs: state.tabs.map(item => item.id === tab.id ? { ...item, planningSaveEnd: value } : item) }))
  }

  return {
    context, currentTab, sessionCurrent, busy, error, end, setEnd, save, continuePlanning,
    planningTarget: (count: number) => draftUnits.amount(count, String(count)),
  }
}
