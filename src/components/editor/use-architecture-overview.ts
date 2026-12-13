import { ignoreFailure } from '../../shared/ignore-failure'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { archOutlineSource, readArchCheckpointWithOutline } from '../../services/architecture-service'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { ipc } from '../../services/ipc-client'
import { launchCreativeWorkflow } from '../../services/workflows/creative-workflow-launcher'
import { ARCH_STEP_NAMES, judgeArchCore, type ArchStepKey } from '../../services/architecture-step-selection'
import { globalEventBus } from '../../shared/event-bus'
import {
  createProjectArchTabId,
  shouldRefreshArchOnWorkflowComplete,
  shouldSyncProjectArchTab,
} from './arch-file-refresh-policy'
import { LatestRequestGate } from '../../shared/latest-request-gate'
import {
  canExplicitlyRepairCharacterRoster,
  getCharacterRosterRepairPresentation,
} from './character-roster-repair-state'
import { useCharacterRosterRepair } from './use-character-roster-repair'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../project-session-gate'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { sameProjectSessionContext } from '../../shared/project-session-context'
import type { MainGenerationRunHandle } from '../../services/generation/generation-runtime'
import { architectureRecoveryHandle } from '../../shared/architecture-recovery-navigation'
import { DEFAULT_PLANNING_ACTION_CHAPTERS } from '../../shared/plot-outline-contract'
import type { GenerationRecoveryContext } from '../../shared/generation-owner-contract'
import type { ArchitectureConfirmFormOptions } from '../dialogs/use-architecture-confirm-form'
import { openPlanningRecoveryDraft } from '../../stores/editor-store'
import { outlineRecoveryGuide, outlineRecoveryViewOnly, planningTitle } from '../run/run-recovery'
import { planningRecoverable } from '../../shared/planning-recovery'
import { outlineProgress, type OutlineProgress } from '../../shared/plot-outline-checkpoint'
import type { PlotOutlineRangeSource } from '../../shared/plot-outline-contract'
import { displayedErrorMessage, authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'

export const ARCH_FILES: Array<{
  key: ArchStepKey
  fileName: string
  iconName: string
  descZh: string
  descEn: string
}> = [
    { key: 'premise', fileName: 'premise.md', iconName: 'target', descZh: '故事钩子 · 核心冲突链 · 主角优势 · 悬念骨架', descEn: 'Story hook · core conflict · protagonist edge · suspense structure' },
    { key: 'characters', fileName: 'characters.md', iconName: 'users', descZh: '角色弧光 · 关系网络 · 矛盾交织', descEn: 'Character arcs · relationships · interlocking tensions' },
    { key: 'worldbuilding', fileName: 'worldbuilding.md', iconName: 'globe', descZh: '核心规则 · 社会结构 · 深层危机', descEn: 'Core rules · social structure · underlying crisis' },
    { key: 'synopsis', fileName: 'synopsis.md', iconName: 'map', descZh: '结构推进 · 转折节奏 · 伏笔闭环', descEn: 'Story progression · turning points · setup and payoff' },
  ]

interface GenerateIntent {
  steps?: ArchStepKey[]
  synopsisRange?: { from: number; to: number }
}

export function useArchitectureOverview(projectKey: string) {
  const currentProject = useProjectStore(s => s.currentProject)
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const projectMatches = currentProject?.path === projectKey
  const latestArchitectureTerminalRunId = useWorkflowStore(state => (
    state.history.find(run => run.type === 'architecture_generation' && run.projectPath === projectKey)?.id ?? null
  ))
  const [coreStatus, setCoreStatus] = useState<Record<string, boolean>>({})
  const [planningRecovery, setPlanningRecovery] = useState<GenerationRecoveryContext | null>(null)
  const [coreWordCounts, setCoreWordCounts] = useState<Record<string, number>>({})
  const [contents, setContents] = useState<Record<string, string>>({})
  const [synopsisProgress, setSynopsisProgress] = useState<OutlineProgress>({ kind: 'empty' })
  const [synopsisRecoveryFailed, setSynopsisRecoveryFailed] = useState(false)
  const [synopsisSource, setSynopsisSource] = useState<PlotOutlineRangeSource>({ synopsis: '', totalChapters: 0, writingLanguage: 'zh-CN' })
  const [synopsisBusy, setSynopsisBusy] = useState(false)
  const [synopsisCandidate, setSynopsisCandidate] = useState('')
  const [showSynopsisCandidate, setShowSynopsisCandidate] = useState(false)
  const [synopsisHandle, setSynopsisHandle] = useState<MainGenerationRunHandle | null>(null)
  const [worldHandle, setWorldHandle] = useState<MainGenerationRunHandle | null>(null)
  const [worldBuildingCandidate, setWorldBuildingCandidate] = useState('')
  const [worldBuildingBusy, setWorldBuildingBusy] = useState(false)
  const [showWorldBuildingCandidate, setShowWorldBuildingCandidate] = useState(false)
  const [loading, setLoading] = useState(true)
  const [coreReadEnded, setCoreReadEnded] = useState(false)
  const [firstReadEnded, setFirstReadEnded] = useState(false)
  const [generateIntent, setGenerateIntent] = useState<GenerateIntent | null>(null)
  const lastCompletedArchitectureRunRef = useRef<string | null>(null)
  const archStatusRequestGate = useRef(new LatestRequestGate())
  const {
    snapshot: rosterSnapshot,
    repairError: rosterRepairError,
    isRepairing: extracting,
    settled: rosterSettled,
    refresh: loadCharacterRosterStatus,
    migrate: handleRepairCharacterRoster,
  } = useCharacterRosterRepair({ projectKey, enabled: projectMatches })

  const loadStatus = useCallback(async () => {
    await Promise.resolve()
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) {
      archStatusRequestGate.current.begin()
      setCoreStatus({})
      setCoreWordCounts({})
      setContents({})
      setSynopsisProgress({ kind: 'empty' })
      setSynopsisRecoveryFailed(false)
      setSynopsisSource({ synopsis: '', totalChapters: 0, writingLanguage: 'zh-CN' })
      setSynopsisCandidate('')
      setSynopsisHandle(null)
      setWorldHandle(null)
      setShowSynopsisCandidate(false)
      setWorldBuildingCandidate('')
      setShowWorldBuildingCandidate(false)
      setLoading(false)
      setCoreReadEnded(true)
      return
    }
    const projectPath = projectSession.projectPath
    const requestId = archStatusRequestGate.current.begin()
    setLoading(true)
    const core = await ipc.invokeWithProjectSession(
      projectSession,
      'db:project-core-get',
      projectPath,
    ).catch((error: unknown) => {
      if (archStatusRequestGate.current.isLatest(requestId)) setCoreReadEnded(true)
      throw error
    })
    let progress: OutlineProgress
    let recoveryFailed = false
    let recoveredWorldBuildingCandidate = ''
    let recoveredSynopsisCandidate = ''
    let confirmedWorldHandle: MainGenerationRunHandle | null = null
    let confirmedSynopsisHandle: MainGenerationRunHandle | null = null
    let recoveredPlanning: GenerationRecoveryContext | null = null
    const outlineSource = archOutlineSource(core, currentProject?.novelConfig)
    const { synopsis: dbSynopsis, totalChapters, writingLanguage } = outlineSource
    try {
      const { checkpoint: partial, outline } = await readArchCheckpointWithOutline(projectSession)
      recoveredWorldBuildingCandidate = partial?.world_building_incomplete === true && typeof partial.world_building_partial_result === 'string'
        ? partial.world_building_partial_result : ''
      recoveredSynopsisCandidate = partial?.synopsis_incomplete === true && typeof partial.synopsis_result === 'string'
        ? partial.synopsis_result : ''
      for (const kind of ['worldbuilding', 'synopsis'] as const) {
        const handle = architectureRecoveryHandle(partial, kind, projectSession.projectId)
        if (!handle) continue
        await ignoreFailure(`recoverable ${kind} composition unavailable`, async () => {
          if (kind === 'synopsis' && outline?.plotOutlineRecovery) {
            recoveredPlanning = outline
            recoveredSynopsisCandidate = outline.plotOutlineRecovery.draft
            confirmedSynopsisHandle = handle
            return
          }
          const composition = await ipc.invokeWithProjectSession(projectSession, 'generation:read-visible-composition', handle)
          if (composition?.algorithm !== 'visible-append-v1' || !composition.text) return
          if (kind === 'worldbuilding') {
            recoveredWorldBuildingCandidate = composition.text
            confirmedWorldHandle = handle
          } else {
            recoveredSynopsisCandidate = composition.text
            confirmedSynopsisHandle = handle
          }
        })
      }
      progress = outlineProgress(dbSynopsis, partial, writingLanguage, totalChapters)
      recoveryFailed = progress.kind === 'unresumable'
    } catch {
      progress = outlineProgress(dbSynopsis, undefined, writingLanguage, totalChapters)
      recoveryFailed = progress.kind === 'unresumable'
      recoveredWorldBuildingCandidate = ''
    }
    const status: Record<string, boolean> = judgeArchCore(core, progress.kind).hasContent
    const counts: Record<string, number> = {
      premise: status.premise ? (core?.premise?.length ?? 0) : 0,
      worldbuilding: status.worldbuilding ? (core?.worldbuilding?.length ?? 0) : 0,
      synopsis: status.synopsis ? (core?.synopsis?.length ?? 0) : 0,
    }
    if (
      !archStatusRequestGate.current.isLatest(requestId)
      || !isProjectSessionCurrent(projectSession)
    ) return
    setCoreStatus(status)
    setCoreWordCounts(counts)
    setContents({ premise: core?.premise ?? '', worldbuilding: core?.worldbuilding ?? '', synopsis: core?.synopsis ?? '' })
    setSynopsisProgress(progress)
    setSynopsisRecoveryFailed(recoveryFailed && Boolean(status.synopsis))
    setSynopsisSource(outlineSource)
    setSynopsisCandidate(recoveredSynopsisCandidate)
    setSynopsisHandle(confirmedSynopsisHandle)
    setPlanningRecovery(recoveredPlanning)
    setWorldHandle(confirmedWorldHandle)
    if (!recoveredSynopsisCandidate) setShowSynopsisCandidate(false)
    setWorldBuildingCandidate(recoveredWorldBuildingCandidate)
    if (!recoveredWorldBuildingCandidate) setShowWorldBuildingCandidate(false)
    setLoading(false)
    setCoreReadEnded(true)
  }, [currentProject, projectKey, projectMatches])

  if (!firstReadEnded && coreReadEnded && (!projectMatches || rosterSettled)) setFirstReadEnded(true)

  const archStatus = useMemo<Record<string, boolean>>(() => ({
    ...coreStatus,
    characters: rosterSnapshot?.status === 'ready',
  }), [coreStatus, rosterSnapshot])
  const rosterPresentation = getCharacterRosterRepairPresentation(
    rosterSnapshot,
    text,
    rosterRepairError,
  )
  const rosterReady = rosterPresentation?.kind === 'ready'
  const confirmed = useMemo<Record<ArchStepKey, boolean>>(() => ({
    ...judgeArchCore(contents, synopsisProgress.kind).confirmed,
    characters: rosterReady,
  }), [contents, rosterReady, synopsisProgress])
  const wordCounts = useMemo<Record<string, number>>(() => ({
    ...coreWordCounts,
    characters: rosterSnapshot?.status === 'ready' ? rosterSnapshot.renderedMarkdown.length : 0,
  }), [coreWordCounts, rosterSnapshot])

  useEffect(() => {
    const timer = setTimeout(() => { void loadStatus() }, 0)
    return () => clearTimeout(timer)
  }, [latestArchitectureTerminalRunId, loadStatus])

  useEffect(() => {
    const eventMatchesProjectRun = (payload: {
      projectSession: ProjectSessionContext
      runId: string
    }) =>
      (() => {
        const projectSession = captureProjectSession(currentProject)
        return !!projectSession
          && isProjectSessionCurrent(projectSession)
          && sameProjectSessionContext(projectSession, payload.projectSession)
      })()
      && payload.runId.length > 0
    const unsub3 = globalEventBus.on('ARCH_FILE_UPDATED', (payload) => {
      if (!eventMatchesProjectRun(payload)) return
      loadStatus()
      loadCharacterRosterStatus()
    })
    const unsub4 = globalEventBus.on('WORKFLOW_COMPLETE', (payload) => {
      const projectSession = captureProjectSession(currentProject)
      if (!projectSession || !isProjectSessionCurrent(projectSession)) return
      if (!shouldRefreshArchOnWorkflowComplete(
        payload,
        projectSession,
        lastCompletedArchitectureRunRef.current,
      )) return
      lastCompletedArchitectureRunRef.current = payload.runId
      loadStatus()
      loadCharacterRosterStatus()
    })
    const unsub5 = globalEventBus.on('PLANNING_RECOVERY_CHANGED', ({ projectSession }) => {
      if (isProjectSessionCurrent(projectSession)) void loadStatus()
    })
    return () => { unsub3(); unsub4(); unsub5() }
  }, [currentProject, loadCharacterRosterStatus, loadStatus, projectKey])

  const openArchFile = async (f: typeof ARCH_FILES[number]) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    const filePath = `ai-novel://core/${f.key}`
    const tabId = createProjectArchTabId(projectKey, filePath)
    let content = ''
    try {
      if (f.key === 'characters') {
        const roster = await loadCharacterRosterStatus()
        if (!roster) return
        content = roster.status === 'ready'
          ? roster.renderedMarkdown
          : roster.legacyMarkdown ?? ''
      } else {
        const core = (await ipc.invokeWithProjectSession(
          projectSession,
          'db:project-core-get',
          projectSession.projectPath,
        )) as Record<string, unknown> | null
        content = (core?.[f.key] as string) || ''
      }
    } catch {
      return
    }
    if (!isProjectSessionCurrent(projectSession)) return

    const { useEditorStore } = await import('../../stores/editor-store')
    if (!isProjectSessionCurrent(projectSession)) return
    const store = useEditorStore.getState()
    const existingTab = store.tabs.find(t => t.id === tabId)
    if (existingTab) {
      store.setActiveTab(tabId)
      if (shouldSyncProjectArchTab(existingTab, projectKey)) {
        store.syncTabContent(tabId, content)
        store.markTabSaved(tabId, content)
      }
    } else {
      store.openFile({
        id: tabId,
        name: f.key === 'characters' ? text('角色名单全文', 'Cast as text', '登場人物一覧の全文') : text(...ARCH_STEP_NAMES[f.key]),
        type: 'arch-file',
        filePath,
        content,
        savedContent: content,
        projectKey,
      })
    }
  }

  const handleConfirm = async (
    selectedSteps: ArchStepKey[],
    stepGuidance: Record<string, string>,
    synopsisRange?: { from: number; to: number },
    targetUnits?: number,
  ) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，未启动架构生成', 'The project session changed, so architecture generation was not started.', 'プロジェクトのセッションが切り替わったため、構成の生成を開始しませんでした。') })
    if (!isProjectSessionCurrent(projectSession)) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，未启动架构生成', 'The project session changed, so architecture generation was not started.', 'プロジェクトのセッションが切り替わったため、構成の生成を開始しませんでした。') })
    await launchCreativeWorkflow({
      workflow: 'generate_architecture',
      selectedSteps,
      stepGuidance,
      synopsisRange,
      targetUnits,
    }, projectSession)
  }

  const handleResumeSynopsis = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    if (!isProjectSessionCurrent(projectSession) || synopsisBusy || !synopsisHandle || loading) return
    setSynopsisBusy(true)
    try {
      await launchCreativeWorkflow({
        workflow: 'generate_architecture',
        selectedSteps: ['synopsis'],
        resumeSynopsis: true,
        expectedRecoveryHandle: synopsisHandle,
      }, projectSession)
    } catch (error) {
      const detail = displayedErrorMessage(currentInterfaceLocale(), error)
      const { toast } = await import('../ui/Toast')
      toast.error(text(`续写启动失败：${detail}`, `Failed to start the continuation: ${detail}`, `続きの執筆を開始できませんでした：${detail}`))
    } finally {
      setSynopsisBusy(false)
    }
  }

  const handleResumeWorldBuilding = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    if (!isProjectSessionCurrent(projectSession) || worldBuildingBusy || !worldBuildingCandidate || !worldHandle || loading) return
    setWorldBuildingBusy(true)
    try {
      await launchCreativeWorkflow({
        workflow: 'generate_architecture',
        selectedSteps: ['worldbuilding'],
        resumeWorldBuilding: true,
        expectedRecoveryHandle: worldHandle,
      }, projectSession)
    } catch (error) {
      const detail = displayedErrorMessage(currentInterfaceLocale(), error)
      const { toast } = await import('../ui/Toast')
      toast.error(text(`续写启动失败：${detail}`, `Failed to start the continuation: ${detail}`, `続きの執筆を開始できませんでした：${detail}`))
    } finally {
      setWorldBuildingBusy(false)
    }
  }

  const copyCandidate = async (candidate: string) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches
      || !projectSession
      || !isProjectSessionPath(projectSession, projectKey)
      || !isProjectSessionCurrent(projectSession)
      || !candidate
    ) return
    try {
      await navigator.clipboard.writeText(candidate)
      const { toast } = await import('../ui/Toast')
      toast.success(text('未完成候选已复制', 'Incomplete candidate copied.', '未完成の候補をコピーしました。'))
    } catch (error) {
      const detail = displayedErrorMessage(currentInterfaceLocale(), error)
      const { toast } = await import('../ui/Toast')
      toast.error(text(`复制失败：${detail}`, `Copy failed: ${detail}`, `コピーに失敗しました：${detail}`))
    }
  }

  const handleContinueOutlineBatch = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    if (!isProjectSessionCurrent(projectSession)) return
    if (synopsisProgress.kind !== 'partial') return
    const { coveredTo, total } = synopsisProgress
    const from = coveredTo + 1
    setGenerateIntent({
      steps: ['synopsis'],
      synopsisRange: { from, to: Math.min(total, from + DEFAULT_PLANNING_ACTION_CHAPTERS - 1) },
    })
  }

  const openGenerateDialog = (steps?: ArchStepKey[]) => setGenerateIntent({ steps })

  const outlineRecovery = planningRecovery ? outlineRecoveryGuide(planningRecovery, undefined, locale) : null
  const outlineRestartRange = outlineRecovery?.restart ?? null
  const openOutlineRestart = () => {
    if (outlineRestartRange) setGenerateIntent({ steps: ['synopsis'], synopsisRange: { from: outlineRestartRange.from, to: outlineRestartRange.to } })
  }

  const openRecoveryDraft = () => {
    const session = captureProjectSession(currentProject)
    if (!planningRecovery || !session) return
    void ipc.invokeWithProjectSession(session, 'generation:read-context', { handle: planningRecovery.handle }).then(fresh => {
      if (!isProjectSessionCurrent(session)) return
      if (planningRecoverable(fresh)) openPlanningRecoveryDraft(fresh, projectKey, planningTitle(fresh, useLocaleStore.getState().locale))
      else void loadStatus()
    }).catch(async () => {
      if (!isProjectSessionCurrent(session)) return
      const [zh, en, ja] = outlineRecoveryViewOnly(outlineRecovery) ? ['查看恢复稿', 'View recovery draft', '復元稿を見る'] : ['编辑恢复稿', 'Edit recovery draft', '復元稿を編集']
      const { toast } = await import('../ui/Toast')
      toast.error(useLocaleStore.getState().text(`恢复稿还在，但没能打开\n\n读取时出错。请再点一次「${zh}」。`,
        `The recovery draft is still there but did not open.\n\nReading it failed. Click ${en} again.`,
        `復元稿は残っていますが、読み込めませんでした。\n\nもう一度「${ja}」を選んでください。`))
    })
  }

  return {
    projectMatches,
    loading: loading || (projectMatches && !rosterSettled),
    firstReadEnded,
    archStatus,
    confirmed,
    wordCounts,
    contents,
    planningRecovery,
    synopsis: {
      progress: synopsisProgress,
      recoveryFailed: synopsisRecoveryFailed,
      busy: synopsisBusy,
      candidate: synopsisCandidate,
      candidateShown: showSynopsisCandidate,
      setCandidateShown: setShowSynopsisCandidate,
      handle: synopsisHandle,
    },
    worldBuilding: {
      busy: worldBuildingBusy,
      candidate: worldBuildingCandidate,
      candidateShown: showWorldBuildingCandidate,
      setCandidateShown: setShowWorldBuildingCandidate,
      handle: worldHandle,
    },
    roster: {
      presentation: rosterPresentation,
      canRepair: canExplicitlyRepairCharacterRoster(rosterPresentation),
      repairing: extracting,
      repair: handleRepairCharacterRoster,
      refresh: loadCharacterRosterStatus,
    },
    generateDialog: {
      isOpen: generateIntent !== null,
      onClose: () => setGenerateIntent(null),
      archStatus,
      confirmed,
      initialSelectedSteps: generateIntent?.steps,
      initialSynopsisRange: generateIntent?.synopsisRange ?? null,
      synopsisSource,
      onConfirm: handleConfirm,
    } satisfies ArchitectureConfirmFormOptions,
    loadStatus,
    openArchFile,
    handleConfirm,
    handleResumeSynopsis,
    handleResumeWorldBuilding,
    copyCandidate,
    handleContinueOutlineBatch,
    openGenerateDialog,
    openRecoveryDraft,
    outlineRestartRange,
    outlineRestartNote: outlineRecovery?.restart ? outlineRecovery.note : null,
    openOutlineRestart,
  }
}

export type ArchitectureOverview = ReturnType<typeof useArchitectureOverview>
