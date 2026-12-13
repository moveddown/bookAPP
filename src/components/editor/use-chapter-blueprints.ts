import { ignoreFailure } from '../../shared/ignore-failure'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { ipc } from '../../services/ipc-client'
import { clearProjectData } from '../../services/project-clear-service'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { pluralEn } from '../../shared/plural-en'
import {
  projectSessionContextFromProject,
  sameProjectPathKey,
  sameProjectSessionContext,
} from '../../shared/project-session-context'
import {
  loadDirectoryBlueprints,
  saveChapterBlueprint,
  saveAllBlueprints,
  type ChapterBlueprint,
  type DirectoryWorkflowParams,
} from '../../services/workflows/directory-workflow'
import { launchCreativeWorkflow } from '../../services/workflows/creative-workflow-launcher'
import { blueprintWritePrefill } from '../../services/chapter-write-launch'
import { guardDirectoryGeneration, guardStop } from '../../services/workflow-guards'
import { toast } from '../ui/Toast'
import { globalEventBus, type EventPayloadMap } from '../../shared/event-bus'
import { shouldRefreshBlueprints } from './blueprint-refresh'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { openPlanningRecoveryDraft, registerEditorExitSaveHandler, useEditorStore } from '../../stores/editor-store'
import type { GenerationRecoveryContext } from '../../shared/generation-owner-contract'
import {
  CHAPTER_CARD_TAB_ID,
  captureBlueprintSnapshots,
  getChapterCardProjectDraft,
  parseChapterCardDraftLedger,
  persistChapterCardDraftLedger,
  refreshChapterCardDraftFromRemote,
  reconcileClearedBlueprintSnapshots,
  reconcileDeletedBlueprintSnapshots,
  reconcileSavedBlueprintSnapshots,
  updateEditableChapterBlueprintField,
  updateChapterCardProjectDraft,
  type DraftState,
  type EditableChapterBlueprintField,
} from './chapter-card-draft-ledger'
import { LatestRequestGate } from '../../shared/latest-request-gate'
import type { SaveOutcome } from './save-feedback'
import { readWritableChapters } from '../../services/authoritative-chapter-sequence'
import type { ChapterGap } from '../../shared/chapter-sequence'
import { failureText, caughtFailure, catalogNote, displayedErrorMessage, authorError } from '../../i18n/app-errors'
import { specificWriteFailure } from '../../services/specific-write-failure'
import { note } from '../../shared/failure'
import { blueprintFailureToast } from './blueprint-failure-toast'

const EMPTY_CHAPTER_NUMBERS: ReadonlySet<number> = new Set()
const SAVE_ONE_FAILED = catalogNote('error.blueprintSaveFailed')
const SAVE_ALL_FAILED = catalogNote('error.blueprintsSaveFailed')
const DELETE_FAILED = note('删除失败', 'Could not delete the chapter blueprint.', '削除できませんでした。')
const CLEAR_FAILED = note('清空失败', 'Could not clear the chapter blueprints.', '消去できませんでした。')

function readDraftLedgerFromFixedTab() {
  return parseChapterCardDraftLedger(
    useEditorStore.getState().draftLedgers[CHAPTER_CARD_TAB_ID],
  )
}

export function currentProjectSessionForPath(projectKey: string): ProjectSessionContext | null {
  const projectSession = projectSessionContextFromProject(
    useProjectStore.getState().currentProject,
  )
  return projectSession && sameProjectPathKey(projectSession.projectPath, projectKey)
    ? projectSession
    : null
}

export function isCurrentProjectSession(projectSession: ProjectSessionContext): boolean {
  return sameProjectSessionContext(
    projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )
}

export function useChapterBlueprints({
  projectKey,
  initialChapterNumber,
  selectRequest,
  onSaved,
  onExternalRefresh,
}: {
  projectKey: string
  initialChapterNumber?: number
  selectRequest?: number
  onSaved?: (session: ProjectSessionContext, saved: readonly ChapterBlueprint[]) => void
  onExternalRefresh?: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const currentProject = useProjectStore(s => s.currentProject)
  const [planningRecovery, setPlanningRecovery] = useState<GenerationRecoveryContext | null>(null)
  const latestDirectoryRun = useWorkflowStore(state => state.history.find(run => run.type === 'directory' && run.projectPath === projectKey)?.id)
  const [recoveryRevision, setRecoveryRevision] = useState(0)
  useEffect(() => {
    const offDismiss = globalEventBus.on('PLANNING_RECOVERY_CHANGED', ({ projectSession }) => {
      if (isCurrentProjectSession(projectSession)) setRecoveryRevision(value => value + 1)
    })
    const offBlueprints = globalEventBus.on('REFRESH_RESOURCE', ({ projectSession, resources }) => {
      if (shouldRefreshBlueprints(resources) && isCurrentProjectSession(projectSession)) setRecoveryRevision(value => value + 1)
    })
    return () => { offDismiss(); offBlueprints() }
  }, [])
  useEffect(() => {
    const session = currentProjectSessionForPath(projectKey)
    if (!session) return
    let current = true
    void ignoreFailure('blueprint recovery checkpoint unavailable', () =>
      ipc.invokeWithProjectSession(session, 'generation:find-blueprint-recovery').then(recovery => {
        if (current && isCurrentProjectSession(session)) setPlanningRecovery(recovery)
      }))
    return () => { current = false }
  }, [projectKey, currentProject?.sessionLease, latestDirectoryRun, recoveryRevision])
  const openPlanningRecovery = useCallback(() => {
    const session = currentProjectSessionForPath(projectKey)
    if (!session) return
    void ipc.invokeWithProjectSession(session, 'generation:find-blueprint-recovery').then(recovery => {
      if (!isCurrentProjectSession(session)) return
      setPlanningRecovery(recovery)
      if (recovery) openPlanningRecoveryDraft(recovery, projectKey, useLocaleStore.getState().text('蓝图恢复稿', 'Blueprint recovery draft', 'ブループリントの復元稿'))
    }).catch(() => {
      if (!isCurrentProjectSession(session)) return
      toast.error(useLocaleStore.getState().text('恢复稿还在，但没能打开\n\n读取时出错。请再点一次「编辑恢复稿」。',
        'The recovery draft is still there but did not open.\n\nReading it failed. Click Edit recovery draft again.',
        '復元稿は残っていますが、読み込めませんでした。\n\nもう一度「復元稿を編集」を選んでください。'))
    })
  }, [projectKey])
  const addLog = useWorkflowStore.getState().addLog
  const [blueprints, setBlueprints] = useState<ChapterBlueprint[]>([])
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome>('idle')
  const [loading, setLoading] = useState(true)
  const [dirtyChapterNumbers, setDirtyChapterNumbers] = useState<Set<number>>(() => new Set())
  const blueprintsRef = useRef<ChapterBlueprint[]>([])
  const dirtyChapterNumbersRef = useRef<Set<number>>(new Set())
  const [dataProjectSession, setDataProjectSession] = useState<ProjectSessionContext | null>(null)
  const dataProjectSessionRef = useRef<ProjectSessionContext | null>(null)
  const loadRequestGateRef = useRef(new LatestRequestGate())
  const ownSaveRefresh = useRef<EventPayloadMap['REFRESH_RESOURCE'] | null>(null)
  const currentProjectSession = projectSessionContextFromProject(currentProject)
  const renderedProjectId = currentProjectSession?.projectId ?? null
  const renderedProjectLeaseId = currentProjectSession?.leaseId ?? null
  const renderedProjectPath = currentProjectSession?.projectPath ?? null
  const projectMatches = sameProjectPathKey(currentProjectSession?.projectPath, projectKey)
  const projectDataReady = Boolean(
    projectMatches
    && sameProjectSessionContext(currentProjectSession, dataProjectSession),
  )
  const dirty = dirtyChapterNumbers.size > 0
  const [nextWriteChapter, setNextWriteChapter] = useState<number | null>(null)
  const [chapterGaps, setChapterGaps] = useState<ChapterGap[]>([])
  const [writableChapters, setWritableChapters] = useState<number[]>([])
  const [authorityError, setAuthorityError] = useState<string | null>(null)

  const [recoveringLegacyImportedText, setRecoveringLegacyImportedText] = useState(false)

  const selectKey = initialChapterNumber === undefined ? null : `${initialChapterNumber}:${selectRequest ?? ''}`
  const [appliedSelectKey, setAppliedSelectKey] = useState<string | null>(null)
  if (initialChapterNumber !== undefined && selectKey !== appliedSelectKey) {
    setAppliedSelectKey(selectKey)
    setSelectedChapter(initialChapterNumber)
  }

  const selectedIdx = useMemo(
    () => Math.max(0, blueprints.findIndex(blueprint => blueprint.chapterNumber === selectedChapter)),
    [blueprints, selectedChapter],
  )
  const setSelectedIdx = useCallback((index: number) => {
    setSelectedChapter(blueprintsRef.current[index]?.chapterNumber ?? null)
  }, [])

  const applyVisibleDraftState = useCallback((nextBlueprints: ChapterBlueprint[], nextDirty: Set<number>) => {
    blueprintsRef.current = nextBlueprints
    dirtyChapterNumbersRef.current = nextDirty
    setBlueprints(nextBlueprints)
    setDirtyChapterNumbers(nextDirty)
  }, [])

  const persistProjectDraftState = useCallback((
    projectKey: string,
    projectSession: ProjectSessionContext,
    nextBlueprints: ChapterBlueprint[],
    nextDirty: Set<number>,
  ) => {
    if (
      !isCurrentProjectSession(projectSession)
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const store = useEditorStore.getState()
    const ledger = updateChapterCardProjectDraft(
      readDraftLedgerFromFixedTab(),
      projectKey,
      nextBlueprints,
      nextDirty,
    )
    persistChapterCardDraftLedger(store, ledger)
    applyVisibleDraftState(nextBlueprints, nextDirty)
  }, [applyVisibleDraftState])

  const currentWorkingState = useCallback((
    projectKey: string,
    projectSession: ProjectSessionContext,
  ): DraftState => {
    if (
      isCurrentProjectSession(projectSession)
      && sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) {
      return {
        blueprints: blueprintsRef.current,
        dirtyChapterNumbers: dirtyChapterNumbersRef.current,
      }
    }
    const draft = getChapterCardProjectDraft(readDraftLedgerFromFixedTab(), projectKey)
    return {
      blueprints: draft?.blueprints ?? [],
      dirtyChapterNumbers: new Set(draft?.dirtyChapterNumbers ?? []),
    }
  }, [])

  const markChapterDirty = useCallback((
    nextBlueprints: ChapterBlueprint[],
    chapterNumber: number,
  ) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const nextDirty = new Set(dirtyChapterNumbersRef.current)
    nextDirty.add(chapterNumber)
    setSaveOutcome('idle')
    persistProjectDraftState(projectKey, projectSession, nextBlueprints, nextDirty)
  }, [projectKey, projectMatches, persistProjectDraftState])

  const loadBlueprints = useCallback(async () => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || projectSession.projectId !== renderedProjectId
      || projectSession.leaseId !== renderedProjectLeaseId
      || !sameProjectPathKey(projectSession.projectPath, renderedProjectPath)
    ) {
      loadRequestGateRef.current.begin()
      dataProjectSessionRef.current = null
      setDataProjectSession(null)
      setNextWriteChapter(null)
      setChapterGaps([])
      setWritableChapters([])
      setAuthorityError(null)
      setSaving(false)
      applyVisibleDraftState([], new Set())
      setLoading(false)
      return
    }
    const requestId = loadRequestGateRef.current.begin()
    const isLatestProjectRequest = () => (
      loadRequestGateRef.current.isLatest(requestId)
      && isCurrentProjectSession(projectSession)
    )
    setLoading(true)
    if (!sameProjectSessionContext(dataProjectSessionRef.current, projectSession)) {
      dataProjectSessionRef.current = null
      setDataProjectSession(null)
      setNextWriteChapter(null)
      setChapterGaps([])
      setWritableChapters([])
      setAuthorityError(null)
      setSaving(false)
      applyVisibleDraftState([], new Set())
    }
    try {
      const restored = await refreshChapterCardDraftFromRemote({
        projectKey,
        loadRemote: () => loadDirectoryBlueprints(projectKey, projectSession),
        readLedger: readDraftLedgerFromFixedTab,
        isProjectCurrent: isLatestProjectRequest,
        commit: (state, restoredDraft) => {
          dataProjectSessionRef.current = projectSession
          setDataProjectSession(projectSession)
          if (restoredDraft) {
            persistProjectDraftState(
              projectKey,
              projectSession,
              state.blueprints,
              state.dirtyChapterNumbers,
            )
          } else {
            applyVisibleDraftState(state.blueprints, state.dirtyChapterNumbers)
          }
        },
      })
      if (!restored || !isLatestProjectRequest()) return
      try {
        const chapters = await readWritableChapters(projectSession, locale)
        if (!isLatestProjectRequest()) return
        setAuthorityError(null)
        setNextWriteChapter(chapters.next)
        setChapterGaps(chapters.gaps)
        setWritableChapters(chapters.writable)
      } catch (error) {
        if (!isLatestProjectRequest()) return
        setAuthorityError(displayedErrorMessage(currentInterfaceLocale(), error))
        setNextWriteChapter(null)
        setChapterGaps([])
        setWritableChapters([])
      }
    } catch (error) {
      if (isLatestProjectRequest()) {
        const message = displayedErrorMessage(currentInterfaceLocale(), error)
        setAuthorityError(message)
        addLog('error', text('读取章节蓝图失败', 'Could not load chapter blueprints', '章のブループリントを読み込めませんでした。'))
      }
    } finally {
      if (isLatestProjectRequest()) setLoading(false)
    }
  }, [
    projectKey,
    projectMatches,
    renderedProjectId,
    renderedProjectLeaseId,
    renderedProjectPath,
    addLog,
    text,
    locale,
    applyVisibleDraftState,
    persistProjectDraftState,
  ])

  useEffect(() => {
    let mounted = true
    Promise.resolve().then(() => { if (mounted) loadBlueprints() })
    return () => { mounted = false }
  }, [loadBlueprints, projectKey])

  useEffect(() => {
    return globalEventBus.on('WORKFLOW_COMPLETE', (payload) => {
      if (
        payload.type === 'directory'
        && sameProjectSessionContext(
          payload.projectSession,
          currentProjectSessionForPath(projectKey),
        )
      ) {
        loadBlueprints()
      }
    })
  }, [loadBlueprints, projectKey])

  useEffect(() => {
    return globalEventBus.on('FINALIZE_COMPLETE', ({ projectPath, projectSession }) => {
      if (
        !sameProjectPathKey(projectPath, projectKey)
        || !sameProjectSessionContext(projectSession, currentProjectSessionForPath(projectKey))
      ) return
      loadBlueprints()
    })
  }, [projectKey, loadBlueprints])

  useEffect(() => {
    return globalEventBus.on('REFRESH_RESOURCE', (payload) => {
      if (
        payload !== ownSaveRefresh.current
        && sameProjectSessionContext(
          payload.projectSession,
          currentProjectSessionForPath(projectKey),
        )
        && shouldRefreshBlueprints(payload.resources)
      ) {
        onExternalRefresh?.()
        loadBlueprints()
      }
    })
  }, [loadBlueprints, onExternalRefresh, projectKey])

  const selected = projectDataReady ? blueprints[selectedIdx] ?? null : null

  const updateField = <K extends EditableChapterBlueprintField>(
    key: K,
    value: ChapterBlueprint[K],
  ) => {
    if (!selected) return
    markChapterDirty(blueprintsRef.current.map((b, i) => (
      i === selectedIdx ? updateEditableChapterBlueprintField(b, key, value) : b
    )), selected.chapterNumber)
  }

  const announceSaved = (projectSession: ProjectSessionContext) => {
    const payload: EventPayloadMap['REFRESH_RESOURCE'] = { resources: ['blueprints'], projectPath: projectKey, projectSession }
    ownSaveRefresh.current = payload
    globalEventBus.emit('REFRESH_RESOURCE', payload)
  }

  const handleSaveOne = async (propagateFailure = false) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !selected
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const savedSnapshots = captureBlueprintSnapshots([selected])
    setSaving(true)
    setSaveOutcome('idle')
    try {
      await saveChapterBlueprint(selected, projectKey, projectSession, currentInterfaceLocale())
      if (!isCurrentProjectSession(projectSession)) return
      const current = currentWorkingState(projectKey, projectSession)
      const nextDirty = reconcileSavedBlueprintSnapshots(
        current.blueprints,
        current.dirtyChapterNumbers,
        savedSnapshots,
      )
      persistProjectDraftState(projectKey, projectSession, current.blueprints, nextDirty)
      setSaveOutcome(nextDirty.size === 0 ? 'saved' : 'idle')
      announceSaved(projectSession)
      onSaved?.(projectSession, [selected])
      addLog('info', text(`第 ${selected.chapterNumber} 章蓝图已保存`, `Saved blueprint for Chapter ${selected.chapterNumber}`, `第${selected.chapterNumber}章のブループリントを保存しました。`))
    } catch (err) {
      if (!isCurrentProjectSession(projectSession)) return
      const message = displayedErrorMessage(currentInterfaceLocale(), err)
      addLog('error', text(`保存第 ${selected.chapterNumber} 章蓝图失败：${message}`, `Could not save the blueprint for Chapter ${selected.chapterNumber}. ${message}`, `第${selected.chapterNumber}章のブループリントを保存できませんでした：${message}`))
      toast.error(blueprintFailureToast(currentInterfaceLocale(), SAVE_ONE_FAILED, caughtFailure(err)))
      setSaveOutcome('failed')
      if (propagateFailure) throw err
    } finally {
      if (isCurrentProjectSession(projectSession)) setSaving(false)
    }
  }

  const handleSaveAll = async (propagateFailure = false) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const saveInput = blueprintsRef.current
    const changed = saveInput.filter(blueprint => dirtyChapterNumbersRef.current.has(blueprint.chapterNumber))
    const savedSnapshots = captureBlueprintSnapshots(saveInput)
    setSaving(true)
    setSaveOutcome('idle')
    try {
      await saveAllBlueprints(saveInput, projectKey, projectSession, currentInterfaceLocale())
      if (!isCurrentProjectSession(projectSession)) return
      const current = currentWorkingState(projectKey, projectSession)
      const nextDirty = reconcileSavedBlueprintSnapshots(
        current.blueprints,
        current.dirtyChapterNumbers,
        savedSnapshots,
      )
      persistProjectDraftState(projectKey, projectSession, current.blueprints, nextDirty)
      setSaveOutcome(nextDirty.size === 0 ? 'saved' : 'idle')
      announceSaved(projectSession)
      onSaved?.(projectSession, changed)
      addLog('info', text(`已保存全部 ${saveInput.length} 章蓝图`, `Saved ${saveInput.length} chapter ${pluralEn(saveInput.length, 'blueprint')}`, `全${saveInput.length}章のブループリントを保存しました。`))
    } catch (err) {
      if (!isCurrentProjectSession(projectSession)) return
      const message = displayedErrorMessage(currentInterfaceLocale(), err)
      addLog('error', text(`保存全部蓝图失败：${message}`, `Could not save all chapter blueprints. ${message}`, `ブループリントを一括保存できませんでした：${message}`))
      toast.error(blueprintFailureToast(currentInterfaceLocale(), SAVE_ALL_FAILED, caughtFailure(err)))
      setSaveOutcome('failed')
      if (propagateFailure) throw err
    } finally {
      if (isCurrentProjectSession(projectSession)) setSaving(false)
    }
  }

  const exitSaveRef = useRef(handleSaveAll)
  useEffect(() => {
    exitSaveRef.current = handleSaveAll
  })
  useEffect(() => {
    registerEditorExitSaveHandler({
      type: 'chapter-card',
      projectKey,
      save: () => exitSaveRef.current(true),
    })
  }, [projectKey])

  const insertBlankBlueprint = (chapterNumber: number) => {
    const newBlueprint: ChapterBlueprint = {
      chapterNumber,
      title: '',
      role: '发展',
      purpose: '',
      keyEvents: '',
      characters: [],
      suspenseHook: '',
      userGuidance: '',
      notes: '',
      notesUpdatedAt: '',
    }
    markChapterDirty([...blueprintsRef.current, newBlueprint].sort((left, right) => left.chapterNumber - right.chapterNumber), chapterNumber)
    setSelectedChapter(chapterNumber)
  }

  const handleAddChapter = () => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    if (nextWriteChapter === null) {
      toast.warning(authorityError || text(
        '当前无法确定权威下一章，请先修复定稿章节。',
        'The authoritative next chapter is unavailable. Repair finalized chapters first.',
        '次に執筆する章を確定できません。先に定稿済みの章を修復してください。',
      ))
      return
    }
    const currentBlueprints = blueprintsRef.current
    const authoritativeBlueprintExists = currentBlueprints.some(
      blueprint => blueprint.chapterNumber === nextWriteChapter,
    )
    const chapterNumber = authoritativeBlueprintExists
      ? Math.max(nextWriteChapter, ...currentBlueprints.map(blueprint => blueprint.chapterNumber)) + 1
      : nextWriteChapter
    insertBlankBlueprint(chapterNumber)
    if (authoritativeBlueprintExists) {
      toast.info(text(
        `第 ${nextWriteChapter} 章蓝图已存在，已新增第 ${chapterNumber} 章；写作入口仍为第 ${nextWriteChapter} 章。`,
        `The Chapter ${nextWriteChapter} blueprint already exists. Added Chapter ${chapterNumber}; the writing entry remains Chapter ${nextWriteChapter}.`,
        `第${nextWriteChapter}章のブループリントはすでにあるため、第${chapterNumber}章を追加しました。執筆は引き続き第${nextWriteChapter}章から始めます。`,
      ))
    }
  }

  const handleDeleteChapter = async (chapterNumber: number) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    const target = blueprintsRef.current.find(blueprint => blueprint.chapterNumber === chapterNumber)
    if (
      !projectMatches
      || !projectSession
      || !target
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const deletedSnapshots = captureBlueprintSnapshots([target])
    const result = await ipc.invokeWithProjectSession(
      projectSession,
      'db:blueprint-delete',
      target.chapterNumber,
      projectKey,
    )
    if (!isCurrentProjectSession(projectSession)) return
    if (!result.success) {
      toast.error(blueprintFailureToast(currentInterfaceLocale(), DELETE_FAILED, specificWriteFailure(result)))
      return
    }
    const current = currentWorkingState(projectKey, projectSession)
    const deletedIndex = current.blueprints.findIndex(blueprint => blueprint.chapterNumber === target.chapterNumber)
    const next = reconcileDeletedBlueprintSnapshots(
      current.blueprints,
      current.dirtyChapterNumbers,
      deletedSnapshots,
    )
    persistProjectDraftState(projectKey, projectSession, next.blueprints, next.dirtyChapterNumbers)
    if (isCurrentProjectSession(projectSession)) {
      const neighbor = next.blueprints[Math.max(0, Math.min(deletedIndex, next.blueprints.length - 1))]?.chapterNumber ?? null
      setSelectedChapter(chapter => chapter === target.chapterNumber ? neighbor : chapter)
    }
    globalEventBus.emit('REFRESH_RESOURCE', {
      resources: ['blueprints'],
      projectPath: projectKey,
      projectSession,
    })
    toast.success(text(`已删除第 ${target.chapterNumber} 章蓝图`, `Deleted the blueprint for Chapter ${target.chapterNumber}`, `第${target.chapterNumber}章のブループリントを削除しました。`))
  }

  const handleClearAllBlueprints = async () => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || blueprints.length === 0
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    const clearedSnapshots = captureBlueprintSnapshots(blueprintsRef.current)
    const result = await ipc.invokeWithProjectSession(
      projectSession,
      'db:blueprint-clear-all',
      projectKey,
    )
    if (!isCurrentProjectSession(projectSession)) return
    if (!result.success) {
      toast.error(blueprintFailureToast(currentInterfaceLocale(), CLEAR_FAILED, specificWriteFailure(result)))
      return
    }
    const current = currentWorkingState(projectKey, projectSession)
    const next = reconcileClearedBlueprintSnapshots(current.blueprints, clearedSnapshots)
    persistProjectDraftState(projectKey, projectSession, next.blueprints, next.dirtyChapterNumbers)
    if (isCurrentProjectSession(projectSession)) setSelectedChapter(null)
    globalEventBus.emit('REFRESH_RESOURCE', {
      resources: ['blueprints'],
      projectPath: projectKey,
      projectSession,
    })
    toast.success(text('已清空全部蓝图', 'All chapter blueprints cleared', 'すべてのブループリントを消去しました。'))
  }

  const handleBatchGenerate = async (params: DirectoryWorkflowParams, confirmWarning: (message: string) => Promise<boolean>): Promise<boolean> => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (!projectMatches || !projectSession) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，未启动章节蓝图生成', 'The project changed, so blueprint generation was not started.', 'プロジェクトのセッションが切り替わったため、章ブループリントの生成を開始しませんでした。') })
    const expectedProjectPath = projectKey

    const guard = await guardDirectoryGeneration(expectedProjectPath, projectSession)
    if (!isCurrentProjectSession(projectSession)) return false
    if (!guard.ok) {
      const reason = guard.note ? failureText(currentInterfaceLocale(), { note: guard.note }) : text('章节蓝图生成前置条件未满足', 'Blueprint prerequisites are not met.', '章ブループリントを生成する前提条件が満たされていません。')
      addLog('error', text(`前置条件未满足：${reason}`, 'A required precondition is not met.', `前提条件が満たされていません：${reason}`))
      throw guardStop(currentInterfaceLocale(), guard, note('章节蓝图生成前置条件未满足', 'Blueprint prerequisites are not met.', '章ブループリントを生成する前提条件が満たされていません。'))
    }
    if (guard.note) {
      if (!await confirmWarning(failureText(currentInterfaceLocale(), { note: guard.note }))) return false
    }

    if (!isCurrentProjectSession(projectSession)) {
      addLog('error', text('项目已切换，未启动章节蓝图生成', 'The project changed, so chapter blueprint generation was not started.', 'プロジェクトが切り替わったため、章ブループリントの生成を開始しませんでした。'))
      throw authorError(currentInterfaceLocale(), { note: note('项目已切换，未启动章节蓝图生成', 'The project changed, so blueprint generation was not started.', 'プロジェクトが切り替わったため、章ブループリントの生成を開始しませんでした。') })
    }
    await launchCreativeWorkflow({ workflow: 'generate_blueprint', params }, projectSession)
    addLog('info', text('已启动章节蓝图生成', 'Chapter blueprint generation started', '章のブループリントの生成を開始しました。'))
    return true
  }

  const handleWriteChapter = (bp: ChapterBlueprint) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return
    navigate({ kind: 'chapter', chapterNumber: bp.chapterNumber, write: blueprintWritePrefill(bp) })
  }

  const handleAddGapBlueprint = (chapterNumber: number) => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
      || blueprintsRef.current.some(blueprint => blueprint.chapterNumber === chapterNumber)
    ) return
    insertBlankBlueprint(chapterNumber)
  }

  const handleClearLegacyImportedText = async () => {
    const projectSession = currentProjectSessionForPath(projectKey)
    if (
      !projectMatches
      || !projectSession
      || !sameProjectSessionContext(dataProjectSessionRef.current, projectSession)
    ) return

    setRecoveringLegacyImportedText(true)
    try {
      await clearProjectData({ generatedText: true }, projectSession)
      if (!isCurrentProjectSession(projectSession)) return
      await loadBlueprints()
      if (!isCurrentProjectSession(projectSession)) return
      toast.success(text(
        '已清除误导入的正文产物；现在可从第 1 章开始写作。',
        'Incorrectly imported text was cleared. You can now start writing from Chapter 1.',
        '誤って取り込んだ本文を消去しました。第1章から執筆できます。',
      ))
    } catch (error) {
      if (!isCurrentProjectSession(projectSession)) return
      const message = displayedErrorMessage(currentInterfaceLocale(), error)
      toast.error(text(
        `清除误导入正文失败\n\n${message}`,
        `Could not clear incorrectly imported text.\n\n${message}`,
        `誤って取り込んだ本文を消去できませんでした。\n\n${message}`,
      ))
    } finally {
      if (isCurrentProjectSession(projectSession)) setRecoveringLegacyImportedText(false)
    }
  }

  const visibleBlueprints = projectDataReady ? blueprints : []
  const nextWritableBlueprint = nextWriteChapter === null
    ? null
    : visibleBlueprints.find(blueprint => blueprint.chapterNumber === nextWriteChapter) ?? null

  return {
    loading,
    projectMatches,
    projectDataReady,
    blueprints: visibleBlueprints,
    selectedIdx,
    setSelectedIdx,
    selected,
    dirty: projectDataReady && dirty,
    unsavedChapterNumbers: projectDataReady ? dirtyChapterNumbers : EMPTY_CHAPTER_NUMBERS,
    saving,
    saveOutcome,
    nextWriteChapter,
    nextWritableBlueprint,
    chapterGaps: projectDataReady ? chapterGaps : [],
    writableChapters: projectDataReady ? writableChapters : [],
    authorityError,
    recoveringLegacyImportedText,
    planningRecovery,
    openPlanningRecovery,
    reload: loadBlueprints,
    updateField,
    saveOne: handleSaveOne,
    saveAll: handleSaveAll,
    addChapter: handleAddChapter,
    addGapBlueprint: handleAddGapBlueprint,
    deleteChapter: handleDeleteChapter,
    clearAll: handleClearAllBlueprints,
    generateBlueprints: handleBatchGenerate,
    writeChapter: handleWriteChapter,
    clearLegacyImportedText: handleClearLegacyImportedText,
  }
}
