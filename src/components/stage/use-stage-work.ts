import { useEffect, useMemo, useRef } from 'react'
import { checkArchConfirmed } from '../../services/architecture-service'
import { ipc } from '../../services/ipc-client'
import { globalEventBus } from '../../shared/event-bus'
import { LatestRequestGate } from '../../shared/latest-request-gate'
import { sameProjectPathKey, sameProjectSessionContext } from '../../shared/project-session-context'
import { useDraftStore } from '../../stores/draft-store'
import { useEditorStore } from '../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import type { LocalizedText } from '../../i18n/core'
import { displayedErrorMessage } from '../../i18n/app-errors'
import {
  deriveChapters, deriveStages, landingStage, locate, missingSetup, runningChapters,
  type ChapterRow, type StageLocation, type StageStatus,
} from '../../stores/navigation/stage-progress'
import { refreshChapterFacts } from '../../stores/navigation/chapter-facts'
import { useStageStore } from '../../stores/navigation/stage-store'
import type { WorkStage } from '../../stores/navigation/navigation-intents'
import { land } from '../../stores/navigation/stage-navigation'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, type WorkflowRun } from '../../stores/workflow-store'
import { shouldRefreshBlueprints } from '../editor/blueprint-refresh'
import { captureProjectSession, isProjectSessionCurrent } from '../project-session-gate'
import { toast } from '../ui/Toast'

const stageWorkReads = new LatestRequestGate()

export async function refreshStageWork(text: LocalizedText): Promise<void> {
  const { currentProject, projectSessionEpoch } = useProjectStore.getState()
  const session = captureProjectSession(currentProject)
  const request = stageWorkReads.begin()
  if (!session) {
    useStageStore.setState({ work: null })
    return
  }
  const current = () => stageWorkReads.isLatest(request) && isProjectSessionCurrent(session)
    && useProjectStore.getState().projectSessionEpoch === projectSessionEpoch
  try {
    const [architecture, blueprints] = await Promise.all([
      checkArchConfirmed(session, currentProject?.novelConfig),
      ipc.invokeWithProjectSession(session, 'db:blueprint-get-all', session.projectPath),
      useDraftStore.getState().loadAllDrafts(session.projectPath, session),
    ])
    if (!current()) return
    const chapters = blueprints.map(({ chapterNumber, title }) => ({ chapterNumber, title }))
    const working = deriveChapters({ blueprints: chapters, drafts: useDraftStore.getState().draftsByChapter, runningChapters: new Set() })
      .flatMap(row => row.draft && row.draft.status !== 'finalized' ? [row.draft] : [])
    useStageStore.setState({ work: { session, architecture, blueprints: chapters } })
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!current()) return
    await refreshChapterFacts(working, session)
    if (current()) useStageStore.setState({ spineFacts: session })
  } catch (error) {
    const reason = displayedErrorMessage(currentInterfaceLocale(), error)
    if (current()) toast.error(text(`项目资源刷新失败：${reason}`, `Could not refresh project resources: ${reason}`, `プロジェクトの資料を更新できませんでした：${reason}`))
  }
}

function workflowRefreshKey(runs: readonly WorkflowRun[]): string {
  return runs.map(run => `${run.id}:${run.status}|${run.steps.map(step => step.status).join(',')}`).join(';')
}

export function useStageWorkRefresh(): void {
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const epoch = useProjectStore(s => s.projectSessionEpoch)
  const workflowKey = useWorkflowStore(s => workflowRefreshKey(s.activeRuns))
  const identity = projectPath === undefined ? null : `${projectPath}\n${epoch}`
  const refreshedIdentity = useRef<string | null | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const schedule = useRef(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      void refreshStageWork(useLocaleStore.getState().text)
    }, 80)
  })

  useEffect(() => {
    if (refreshedIdentity.current !== identity) {
      refreshedIdentity.current = identity
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      void refreshStageWork(useLocaleStore.getState().text)
      return
    }
    if (identity !== null) schedule.current()
  }, [identity, workflowKey])

  useEffect(() => {
    const offArch = globalEventBus.on('ARCH_FILE_UPDATED', ({ projectSession }) => {
      if (isProjectSessionCurrent(projectSession)) schedule.current()
    })
    const offResource = globalEventBus.on('REFRESH_RESOURCE', ({ projectSession, resources }) => {
      if (isProjectSessionCurrent(projectSession) && shouldRefreshBlueprints(resources)) schedule.current()
    })
    const offPlanningRecovery = globalEventBus.on('PLANNING_RECOVERY_CHANGED', ({ projectSession }) => {
      if (isProjectSessionCurrent(projectSession)) schedule.current()
    })
    return () => {
      offArch()
      offResource()
      offPlanningRecovery()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])
}

export interface StageView {
  stages: StageStatus[]
  chapters: ChapterRow[]
  location: StageLocation | null
  landing: WorkStage | null
}

function runningKey(runs: readonly WorkflowRun[], projectPath: string | undefined): string {
  if (!projectPath) return ''
  return [...runningChapters(runs.filter(run => sameProjectPathKey(run.projectPath, projectPath)))].sort((a, b) => a - b).join(',')
}

export function useChapterGenerating(): boolean {
  const projectPath = useProjectStore(s => s.currentProject?.path)
  return useWorkflowStore(s => runningKey(s.activeRuns, projectPath) !== '')
}

function useActiveLocation(projectPath: string | undefined): StageLocation | null {
  const type = useEditorStore(s => s.tabs.find(tab => tab.id === s.activeTabId)?.type)
  const chapterNumber = useEditorStore(s => s.tabs.find(tab => tab.id === s.activeTabId)?.chapterNumber)
  const projectKey = useEditorStore(s => s.tabs.find(tab => tab.id === s.activeTabId)?.projectKey)
  return useMemo(() => projectPath && type && projectKey === projectPath ? locate({ type, chapterNumber }) : null,
    [projectPath, type, chapterNumber, projectKey])
}

const NO_STAGES: StageStatus[] = []
const NO_CHAPTERS: ChapterRow[] = []

export function useStageView(): StageView {
  const project = useProjectStore(s => s.currentProject)
  const work = useStageStore(s => s.work)
  const factsState = useStageStore(s => s.chapterFacts)
  const spineFacts = useStageStore(s => s.spineFacts)
  const draftsByChapter = useDraftStore(s => s.draftsByChapter)
  const draftSession = useDraftStore(s => s.dataProjectSession)
  const draftsLoading = useDraftStore(s => s.loading)
  const running = useWorkflowStore(s => runningKey(s.activeRuns, project?.path))
  const location = useActiveLocation(project?.path)
  const session = captureProjectSession(project)

  const currentWork = session && work && sameProjectSessionContext(work.session, session) ? work : null
  const drafts = session && sameProjectSessionContext(draftSession, session) ? draftsByChapter : null
  const chapterFacts = session && factsState && sameProjectSessionContext(factsState.session, session) ? factsState.byDraft : undefined
  const runningChapterSet = useMemo(() => new Set(running ? running.split(',').map(Number) : []), [running])

  const chapters = useMemo(() => currentWork && drafts
    ? deriveChapters({ blueprints: currentWork.blueprints, drafts, runningChapters: runningChapterSet, chapterFacts })
    : [], [currentWork, drafts, runningChapterSet, chapterFacts])
  const stages = useMemo(() => project && currentWork && drafts
    ? deriveStages({ config: project.novelConfig, architecture: currentWork.architecture, blueprints: currentWork.blueprints, drafts, runningChapters: runningChapterSet }, chapters)
    : [], [project, currentWork, drafts, runningChapterSet, chapters])
  const settled = Boolean(currentWork && drafts && !draftsLoading)
  const shown = Boolean(session && spineFacts && sameProjectSessionContext(spineFacts, session))
  return {
    stages: shown ? stages : NO_STAGES,
    chapters: shown ? chapters : NO_CHAPTERS,
    location,
    landing: settled ? landingStage(stages) : null,
  }
}

export function useLandingPage(view: StageView): void {
  const project = useProjectStore(s => s.currentProject)
  const landed = useRef<string | null>(null)
  useEffect(() => {
    const session = captureProjectSession(project)
    if (!project || !session) return
    const key = `${session.projectId}\n${session.leaseId}`
    if (landed.current === key) return
    if (useEditorStore.getState().tabs.some(tab => tab.projectKey === session.projectPath)) {
      landed.current = key
      return
    }
    if (missingSetup(project.novelConfig).length > 0) {
      landed.current = key
      land('setup')
      return
    }
    if (!view.landing) return
    landed.current = key
    land(view.landing)
  }, [project, view.landing])
}
