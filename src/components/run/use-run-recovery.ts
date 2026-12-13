import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import { createBatchRecoveryWorkflow, createDraftRecoveryWorkflow } from '../../services/workflows/draft-recovery-workflow'
import { createReviewRevisionRecoveryWorkflow } from '../../services/workflows/review-revision-recovery-workflow'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { globalEventBus } from '../../shared/event-bus'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import { openPlanningRecoveryDraft, useEditorStore, type EditorTab } from '../../stores/editor-store'
import { useStageStore } from '../../stores/navigation/stage-store'
import { isChapterViewTab } from '../stage/chapter/chapter-tab-routing'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, type WorkflowDefinition } from '../../stores/workflow-store'
import {
  abandonHandle, buildRecoveryEntries, EMPTY_RECOVERY_SOURCES, planningTitle,
  type BatchEntry, type CandidateEntry, type DraftEntry, type EditorEntry, type PlanningEntry, type RecoveryEntry, type RecoverySources, type ReviewEntry,
} from './run-recovery'
import { displayedErrorMessage, failureText, resultFailure, titledFailure, titledFallback } from '../../i18n/app-errors'
import { note, type Failure } from '../../shared/failure'
import { leaveSettingsThen } from '../settings/unsaved-settings'
import { actionToast } from '../ui/ActionToast'
import type { MainGenerationRunHandle } from '../../services/generation/generation-runtime'
import { projectRuns } from './run-output'
import type { GenerationRecoveryList } from '../../shared/generation-owner-contract'
import { throwIfTerminalProviderFailure } from '../../services/generation/generation-harness'

function workflowWriting(projectPath: string | undefined, runs = useWorkflowStore.getState().activeRuns): boolean {
  return projectRuns(runs, projectPath).some(run => run.status === 'running' || run.status === 'cancelling')
}

let selectionRequests = 0

function editorReceives(tab: EditorTab, session: ProjectSessionContext): boolean {
  const { coveredProseFile, chapterFacts } = useStageStore.getState()
  if (tab.id === useEditorStore.getState().activeTabId) return coveredProseFile !== tab.filePath
  const facts = tab.draftId !== undefined && chapterFacts && sameProjectSessionContext(chapterFacts.session, session) ? chapterFacts.byDraft[tab.draftId] : undefined
  return !facts?.mergeable.length
}

function currentSession(): ProjectSessionContext | null {
  return projectSessionContextFromProject(useProjectStore.getState().currentProject)
}

interface Loaded<T> {
  session: ProjectSessionContext | null
  value: T
}

export interface RunRecovery {
  entries: RecoveryEntry[]
  candidateError: string
  generationError: string
  busy: boolean
  picked: (entry: DraftEntry) => readonly string[]
  togglePick: (entry: DraftEntry, artifactId: string, checked: boolean) => void
  copy: (text: string) => void
  copyCandidate: (entry: CandidateEntry) => void
  continueCandidate: (entry: CandidateEntry) => void
  discardCandidate: (entry: CandidateEntry) => void
  openPlanning: (entry: PlanningEntry) => void
  continueEditor: (entry: EditorEntry) => void
  resumeReview: (entry: ReviewEntry) => void
  resumeBatch: (entry: BatchEntry) => void
  resumeDraft: (entry: DraftEntry) => void
  abandon: (entry: RecoveryEntry) => void
}

export function useRunRecovery(): RunRecovery {
  const locale = useLocaleStore(s => s.locale)
  const project = useProjectStore(s => s.currentProject)
  const session = useMemo(() => projectSessionContextFromProject(project), [project])
  const lastEnded = useWorkflowStore(s => s.history[0] ? `${s.history[0].id}:${s.history[0].completedAt ?? ''}` : '')
  const [candidateList, setCandidates] = useState<Loaded<RecoverySources['candidates']>>({ session: null, value: [] })
  const [candidateError, setCandidateError] = useState('')
  const [generationList, setGeneration] = useState<Loaded<GenerationRecoveryList>>({ session: null, value: { ...EMPTY_RECOVERY_SOURCES, partial: false } })
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState<{ session: ProjectSessionContext | null; message: string }>({ session: null, message: '' })
  const [refreshTick, setRefreshTick] = useState(0)
  const writing = useWorkflowStore(s => workflowWriting(session?.projectPath, s.activeRuns))
  const missedWhileWriting = useRef(false)
  const [selection, setSelection] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!session) {
      const clear = window.setTimeout(() => setCandidateError(''), 0)
      return () => window.clearTimeout(clear)
    }
    let active = true
    void ipc.invokeWithProjectSession(session, 'db:recovery-candidate-list', session.projectPath).then(list => {
      if (!active || !sameProjectSessionContext(session, currentSession())) return
      setCandidates({ session, value: list })
      setCandidateError('')
    }).catch(error => {
      if (!active) return
      setCandidates({ session, value: [] })
      setCandidateError(displayedErrorMessage(currentInterfaceLocale(), error))
    })
    return () => { active = false }
  }, [session])

  useEffect(() => {
    if (!session) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const detach = ipc.on('generation:snapshot', snapshot => {
      if (snapshot.projectId !== session.projectId || snapshot.epoch !== session.leaseId || snapshot.status === 'running') return
      if (workflowWriting(session.projectPath)) { missedWhileWriting.current = true; return }
      clearTimeout(timer)
      timer = setTimeout(() => setRefreshTick(value => value + 1), 100)
    })
    return () => { detach(); clearTimeout(timer) }
  }, [session])

  useEffect(() => {
    if (!session) return
    let active = true
    missedWhileWriting.current = false
    void ipc.invokeWithProjectSession(session, 'generation:list-recovery').then(list => {
      if (!active) return
      setGeneration({ session, value: list })
      setLoadError('')
    }).catch(reason => { if (active) setLoadError(displayedErrorMessage(currentInterfaceLocale(), reason)) })
    return () => { active = false }
  }, [session, lastEnded, refreshTick])

  useEffect(() => {
    if (!session) return
    const refresh = ({ projectSession }: { projectSession: ProjectSessionContext }) => {
      if (sameProjectSessionContext(projectSession, session)) setRefreshTick(value => value + 1)
    }
    const offPlanning = globalEventBus.on('PLANNING_RECOVERY_CHANGED', refresh)
    const offEditor = globalEventBus.on('EDITOR_RECOVERY_DELIVERED', refresh)
    return () => { offPlanning(); offEditor() }
  }, [session])

  useEffect(() => {
    if (writing || !missedWhileWriting.current) return
    missedWhileWriting.current = false
    setRefreshTick(value => value + 1)
  }, [writing])

  const entries = useMemo(() => {
    if (!session) return []
    const ofSession = <T,>(loaded: Loaded<T>, empty: T) => sameProjectSessionContext(loaded.session, session) ? loaded.value : empty
    return buildRecoveryEntries({ ...ofSession(generationList, { ...EMPTY_RECOVERY_SOURCES, partial: false }), candidates: ofSession(candidateList, []) }, locale)
  }, [session, generationList, candidateList, locale])

  const stillCurrent = useCallback(() => session !== null && sameProjectSessionContext(session, currentSession()), [session])

  const act = useCallback(async (operation: (session: ProjectSessionContext) => Promise<void>) => {
    if (busy || !session || !stillCurrent()) return
    setBusy(true)
    try { await operation(session); setActionError({ session, message: '' }) } catch (reason) { setActionError({ session, message: displayedErrorMessage(currentInterfaceLocale(), reason) }) }
    finally { setBusy(false) }
  }, [busy, session, stillCurrent])

  const showGenerationFailure = useCallback((reason: unknown) => {
    if (stillCurrent()) setActionError({ session, message: displayedErrorMessage(currentInterfaceLocale(), reason) })
  }, [session, stillCurrent])

  const startRecovery = useCallback((create: (session: ProjectSessionContext) => Promise<WorkflowDefinition>) =>
    void act(async current => {
      const definition = await create(current)
      if (stillCurrent()) useWorkflowStore.getState().startWorkflow(definition).catch(showGenerationFailure)
    }), [act, stillCurrent, showGenerationFailure])

  const dropCandidate = (candidateId: string) => {
    setCandidates(loaded => ({ ...loaded, value: loaded.value.filter(item => item.candidateId !== candidateId) }))
    setCandidateError('')
  }

  const failCandidate = useCallback((error: unknown) => {
    if (!stillCurrent()) return
    const locale = currentInterfaceLocale()
    const title = note('恢复候选操作失败', 'Recovery candidate action failed.', '復元候補を操作できませんでした。')
    setCandidateError(displayedErrorMessage(locale, error, failureText(locale, titledFailure(title, undefined))))
  }, [stillCurrent])

  const failCandidateResult = useCallback((result: { failure?: Failure }) => {
    if (!stillCurrent()) return
    setCandidateError(failureText(currentInterfaceLocale(), titledFallback(note('恢复候选操作失败', 'Recovery candidate action failed.', '復元候補の操作に失敗しました。'), resultFailure(result))))
  }, [stillCurrent])

  return {
    entries,
    candidateError,
    generationError: (sameProjectSessionContext(actionError.session, session) && actionError.message) || loadError
      || (sameProjectSessionContext(generationList.session, session) && generationList.value.partial ? (locale === 'en-US' ? 'Some tasks could not be loaded; the other candidates remain available.' : '部分任务暂时无法读取，其他候选仍可恢复。') : ''),
    busy,
    picked: entry => selection[entry.key] ?? [],
    togglePick: (entry, artifactId, checked) => setSelection(previous => {
      const current = previous[entry.key] ?? []
      return { ...previous, [entry.key]: checked ? [...current, artifactId] : current.filter(id => id !== artifactId) }
    }),
    copy: text => {
      if (stillCurrent()) navigator.clipboard.writeText(text).catch(showGenerationFailure)
    },
    copyCandidate: entry => {
      if (!stillCurrent()) return
      navigator.clipboard.writeText(entry.text).then(() => setCandidateError(''),
        error => setCandidateError(displayedErrorMessage(currentInterfaceLocale(), error)))
    },
    continueCandidate: entry => {
      if (!session || !stillCurrent() || !entry.canContinue) return
      void ipc.invokeWithProjectSession(session, 'db:recovery-candidate-update', entry.candidate.candidateId, entry.candidate.visibleText, session.projectPath)
        .then(result => {
          if (!stillCurrent()) return
          if (!result.success || !result.candidate) return failCandidateResult(result)
          const candidate = result.candidate
          useEditorStore.getState().openFile({
            id: `recovery:${candidate.candidateId}`,
            name: useLocaleStore.getState().text(
              `恢复候选 · 第${candidate.chapterNumber}章 ${candidate.chapterTitle}`,
              `Recovery candidate · Chapter ${candidate.chapterNumber} ${candidate.chapterTitle}`,
              `復元候補 · 第${candidate.chapterNumber}章 ${candidate.chapterTitle}`,
            ),
            type: 'chapter',
            filePath: `ai-novel://recovery/${candidate.candidateId}`,
            content: candidate.visibleText,
            savedContent: candidate.visibleText,
            dirty: false,
            projectKey: session.projectPath,
            projectSessionLease: session.leaseId,
          })
          dropCandidate(entry.key)
        }, failCandidate)
    },
    discardCandidate: entry => {
      if (!session || !stillCurrent()) return
      void ipc.invokeWithProjectSession(session, 'db:recovery-candidate-resolve', entry.candidate.candidateId, 'discarded', session.projectPath)
        .then(result => {
          if (!stillCurrent()) return
          if (!result.success) return failCandidateResult(result)
          dropCandidate(entry.key)
        }, failCandidate)
    },
    openPlanning: entry => void act(async current => {
      const fresh = await ipc.invokeWithProjectSession(current, 'generation:read-context', { handle: entry.recovery.handle })
      if (!stillCurrent()) return
      openPlanningRecoveryDraft(fresh, current.projectPath, planningTitle(fresh, useLocaleStore.getState().locale))
    }),
    continueEditor: entry => {
      if (!session || !stillCurrent()) return
      const { view: { handle }, context } = entry.recovery
      const tab = context.filePath === undefined ? undefined : useEditorStore.getState().tabs.find(tab => tab.projectKey === session.projectPath
        && isChapterViewTab(tab) && tab.filePath === context.filePath && tab.content === context.documentText)
      if (tab && editorReceives(tab, session)) {
        leaveSettingsThen(() => {
          useStageStore.setState({ selectionRequest: { session, filePath: context.filePath!, handle, nonce: ++selectionRequests } })
          useEditorStore.getState().setActiveTab(tab.id)
        })
        return
      }
      void act(async current => {
        const receipt = await ipc.invokeWithProjectSession(current, 'editor-inline:execute', { handle })
        if (!stillCurrent()) return
        setRefreshTick(value => value + 1)
        throwIfTerminalProviderFailure(receipt.outcome.receipt)
      })
    },
    resumeReview: entry => startRecovery(current => createReviewRevisionRecoveryWorkflow(current, entry.view.handle)),
    resumeBatch: entry => startRecovery(current => createBatchRecoveryWorkflow(current, entry.batchId)),
    resumeDraft: entry => {
      const picked = selection[entry.key] ?? []
      startRecovery(current => createDraftRecoveryWorkflow(current, entry.view.handle, picked.length ? [...picked] : undefined))
    },
    abandon: entry => void act(async current => {
      const handle = abandonHandle(entry)
      if (!handle) return
      await setRecoveryAbandoned(current, handle, true)
      showUndo(current, handle, entry.title)
    }),
  }
}

let undo: { session: ProjectSessionContext; handles: MainGenerationRunHandle[]; titles: string[]; close: () => void } | undefined

function showUndo(session: ProjectSessionContext, handle: MainGenerationRunHandle, title: string) {
  const merged = undo && sameProjectSessionContext(undo.session, session) ? undo : undefined
  undo = undefined
  merged?.close()
  const handles = [...merged?.handles ?? [], handle], titles = [...merged?.titles ?? [], title]
  const { text } = useLocaleStore.getState()
  const message = titles.length === 1
    ? text(`已不再恢复「${title}」`, `“${title}” won't be recovered`, `「${title}」の復元を見送りました。`)
    : text(`已不再恢复 ${titles.length} 张卡片`, `${titles.length} cards won't be recovered`, `カード${titles.length}件の復元を見送りました。`)
  const shown = {
    session, handles, titles,
    close: actionToast.show({
      type: 'info', message,
      onDismiss: () => { if (undo === shown) undo = undefined },
      actions: [{ label: text('撤销', 'Undo', '取り消す'), onClick: async () => {
        if (!sameProjectSessionContext(session, currentSession())) return
        const results = await Promise.allSettled(handles.map(item => setRecoveryAbandoned(session, item, false)))
        const failed = results.flatMap((result, index) => result.status === 'rejected' ? [{ reason: result.reason as unknown, handle: handles[index]!, title: titles[index]! }] : [])
        if (!failed.length) return
        undo = undefined
        for (const item of failed) showUndo(session, item.handle, item.title)
        throw failed[0]!.reason
      } }],
    }),
  }
  undo = shown
}

async function setRecoveryAbandoned(session: ProjectSessionContext, handle: MainGenerationRunHandle, abandoned: boolean): Promise<void> {
  await ipc.invokeWithProjectSession(session, 'generation:set-recovery-abandoned', { handle, abandoned })
  globalEventBus.emit('PLANNING_RECOVERY_CHANGED', { projectSession: session })
}
