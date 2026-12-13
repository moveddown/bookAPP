import { ignoreFailure } from '../../../shared/ignore-failure'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { displayedErrorMessage, errorCodeOf } from '../../../i18n/app-errors'
import {
  releaseShownContinuityCheck, pendingContinuityCheck, readContinuityReport, readLatestContinuityReport, runContinuityCheck,
  type ContinuityCheckOutcome, type ContinuityReport,
} from '../../../services/blueprint-continuity-check'
import { exemptionChapter, saveFindingExemption, type ExemptionScope } from '../../../services/consistency-preflight'
import { ipc } from '../../../services/ipc-client'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import {
  continuityFindingKey, isChapterAsChecked, selectContinuityCheckScope, type ContinuityCheckNode, type ContinuityCheckPoint,
} from '../../../shared/blueprint-continuity-check'
import type { ContinuityNode } from '../../../shared/character-continuity'
import { exemptedFactKeys, type ConsistencyExemption } from '../../../shared/consistency-preflight'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { globalEventBus } from '../../../shared/event-bus'
import { routeStageModel } from '../../../shared/model-stage-routing'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { toast } from '../../ui/Toast'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

type CheckStatus =
  | { kind: 'idle' | 'running' | 'done' | 'changed' | 'unreadable' | 'no-timeline' }
  | { kind: 'failed'; message: string }

export interface AiFinding {
  stableFactKey: string
  chapterNumber: number
  points: ContinuityCheckPoint[]
  basis: ContinuityCheckNode[]
}

interface Exempted { session: ProjectSessionContext; finding: AiFinding; scope: ExemptionScope }

function sessionFor(projectKey: string) {
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  return session && isProjectSessionPath(session, projectKey) ? session : null
}

export function useBlueprintAiCheck(projectKey: string, blueprints: readonly ChapterBlueprint[]) {
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const [status, setStatus] = useState<CheckStatus>(() => {
    const session = sessionFor(projectKey)
    return session && pendingContinuityCheck(session) ? { kind: 'running' } : { kind: 'idle' }
  })
  const [report, setReport] = useState<ContinuityReport | null>(null)
  const [exemptions, setExemptions] = useState<ConsistencyExemption[]>([])
  const [hasTimeline, setHasTimeline] = useState(true)
  const [timeline, setTimeline] = useState<ContinuityNode[] | null>(null)
  const [exempted, setExempted] = useState<Exempted | null>(null)
  const [busy, setBusy] = useState(false)
  const checked = useRef(false)
  const reportReads = useRef(new LatestRequestGate())
  const shownRun = useRef<ContinuityReport['handle'] | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { shownRun.current = report?.handle ?? null }, [report])

  const currentSession = useCallback(() => sessionFor(projectKey), [projectKey])

  const readTimeline = useCallback(async (session: ProjectSessionContext) => {
    const nodes = await ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
    if (isProjectSessionCurrent(session)) { setHasTimeline(nodes.length > 0); setTimeline(nodes) }
  }, [])

  const recoverLatest = useCallback((session: ProjectSessionContext, applies: () => boolean, keepShown: boolean) => {
    const request = reportReads.current.begin()
    void ignoreFailure('latest continuity report unavailable', () =>
      readLatestContinuityReport(session)
        .then(async latest => {
          const shown = keepShown ? shownRun.current : null
          const next = shown && shown.runId !== latest?.handle.runId ? await readContinuityReport(session, shown) : latest
          if (applies() && reportReads.current.isLatest(request) && !checked.current) setReport(next)
        }))
  }, [])

  useEffect(() => globalEventBus.on('REFRESH_RESOURCE', ({ projectSession, resources }) => {
    const session = currentSession()
    if (!session || !isProjectSessionCurrent(projectSession)) return
    if (resources.some(kind => kind === 'drafts' || kind === 'characterCards' || kind === 'all'))
      void ignoreFailure('continuity timeline refresh failed', () => readTimeline(session))
    if (!checked.current && resources.some(kind => kind === 'blueprints' || kind === 'all'))
      recoverLatest(session, () => mounted.current && isProjectSessionCurrent(session), true)
  }), [currentSession, readTimeline, recoverLatest])

  const readExemptions = useCallback(async (session: ProjectSessionContext) => {
    const list = await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath)
    if (isProjectSessionCurrent(session)) setExemptions(list)
  }, [])

  const follow = useCallback((session: ProjectSessionContext, pending: Promise<ContinuityCheckOutcome>) => {
    const { text } = useLocaleStore.getState()
    const shown = () => {
      if (!mounted.current || !isProjectSessionCurrent(session)) return false
      releaseShownContinuityCheck(session, pending)
      return true
    }
    return pending.then(async outcome => {
      if (outcome.status === 'checked' && mounted.current)
        await ignoreFailure('post-check exemptions and timeline refresh failed', () =>
          Promise.all([readExemptions(session), readTimeline(session)]))
      if (!shown()) return
      if (outcome.status === 'checked') {
        checked.current = true
        setReport(outcome.report)
        setStatus({ kind: 'done' })
      } else {
        setStatus({ kind: outcome.status })
      }
    }, (error: unknown) => {
      if (!shown()) return
      const code = errorCodeOf(error)
      if (code === 'GENERATION_GRAPH_CONTINUITY_TIMELINE_REQUIRED') { setHasTimeline(false); setStatus({ kind: 'idle' }); return }
      const fallback = text('蓝图没有改动。这次没查成，再点一次“AI 检查”。', 'Your blueprints are unchanged. The check did not finish. Choose AI check again.', 'ブループリントは元のままです。チェックできなかったため、もう一度「AIチェック」を選んでください。')
      setStatus({ kind: 'failed', message: code === 'GENERATION_GRAPH_BLUEPRINT_REQUIRED'
        ? text('没有还没定稿的章节要检查。', 'Every chapter is finalized, so there is nothing to check.', 'チェック対象の未定稿の章はありません。')
        : displayedErrorMessage(currentInterfaceLocale(), error, fallback) })
    })
  }, [readExemptions, readTimeline])

  useEffect(() => {
    const session = currentSession()
    if (!session) return
    let active = true
    const applies = () => active && isProjectSessionCurrent(session)
    void ignoreFailure('continuity timeline nodes unavailable', () =>
      ipc.invokeWithProjectSession(session, 'db:character-continuity-preflight-nodes', session.projectPath)
        .then(nodes => { if (applies()) { setHasTimeline(nodes.length > 0); setTimeline(nodes) } }))
    void ignoreFailure('continuity exemptions unavailable', () =>
      ipc.invokeWithProjectSession(session, 'db:consistency-exemption-list', session.projectPath)
        .then(list => { if (applies()) setExemptions(list) }))
    const pending = pendingContinuityCheck(session)
    if (pending) void follow(session, pending)
    recoverLatest(session, applies, false)
    return () => { active = false }
  }, [currentSession, sessionLease, follow, recoverLatest])

  const run = async () => {
    const session = currentSession()
    const { text } = useLocaleStore.getState()
    if (!session) return
    const modelId = routeStageModel('planning', useLLMStore.getState()).modelId
    if (!modelId) {
      setStatus({ kind: 'failed', message: text('蓝图没有改动。还没有能用的模型，到“分工模型”选一个，再点“AI 检查”。', 'Your blueprints are unchanged. No model is available. Pick one in Model roles, then choose AI check again.', 'ブループリントは元のままです。使えるモデルがないため、「工程別モデル」でモデルを選んでから「AIチェック」を選んでください。') })
      return
    }
    setStatus({ kind: 'running' })
    await follow(session, runContinuityCheck(session, modelId))
  }

  const unchanged = useMemo(() => {
    const current = new Map(blueprints.map(blueprint => [blueprint.chapterNumber, blueprint]))
    return (chapter: number) => report !== null && isChapterAsChecked(report.chapters.get(chapter)!, current.get(chapter))
  }, [report, blueprints])

  const stale = useMemo(() => {
    if (!report) return true
    const checkedChapters = [...report.chapters.values()].map(chapter => ({ ...chapter, notesUpdatedAt: '' }))
    const timelineUnchanged = timeline === null ? null
      : JSON.stringify(selectContinuityCheckScope(checkedChapters, timeline, Infinity).nodes) === JSON.stringify([...report.nodes.values()])
    if (timelineUnchanged === false) return true
    return report.sourceStatus === 'conflict' && (timelineUnchanged === null || [...report.chapters.keys()].every(unchanged))
  }, [report, timeline, unchanged])

  const findings = useMemo<AiFinding[]>(() => {
    if (!report || stale) return []
    return report.result.findings.flatMap(finding => {
      const stableFactKey = continuityFindingKey(finding.eventIds)
      if (!unchanged(finding.chapterNumber) || exemptedFactKeys(exemptions, finding.chapterNumber).has(stableFactKey)) return []
      return [{ stableFactKey, chapterNumber: finding.chapterNumber, points: finding.points,
        basis: finding.eventIds.map(id => report.nodes.get(id)!) }]
    })
  }, [report, stale, unchanged, exemptions])

  const exempt = async (finding: AiFinding, scope: ExemptionScope) => {
    const session = currentSession()
    if (!session || busy) return
    const { text } = useLocaleStore.getState()
    setBusy(true)
    try {
      const saved = await saveFindingExemption(session, finding, scope, text).catch(() => null)
      if (!saved?.success) { toast.error(text('没记下，提示还在。再点一次试试。', 'Not saved. The reminder stays. Try again.', '記録できず、引き続き表示されます。もう一度お試しください。')); return }
      setExempted({ session, finding, scope })
      await ignoreFailure('exemptions unavailable after save', () => readExemptions(session))
    } finally { setBusy(false) }
  }

  const undo = async () => {
    if (!exempted || busy) return
    const { session, finding, scope } = exempted
    setBusy(true)
    try {
      const revoked = await ipc.invokeWithProjectSession(session, 'db:consistency-exemption-revoke', finding.stableFactKey,
        exemptionChapter(finding, scope), session.projectPath).catch(() => null)
      if (!revoked?.success) {
        toast.error(useLocaleStore.getState().text('没撤销，这条还是不提示。再点一次试试。', 'Not undone. This stays dismissed. Try again.', '取り消せなかったため、引き続き表示されません。もう一度お試しください。'))
        return
      }
      setExempted(null)
      await ignoreFailure('exemptions unavailable after revocation', () => readExemptions(session))
    } finally { setBusy(false) }
  }

  const chapterFindings = (chapterNumber: number) => findings.filter(finding => finding.chapterNumber === chapterNumber)
  const quiet = status.kind === 'done' && report !== null && !stale && [...report.chapters.keys()].every(unchanged) && report.result.findings.every(finding =>
    exemptedFactKeys(exemptions, finding.chapterNumber).has(continuityFindingKey(finding.eventIds)))

  return {
    status, hasTimeline, busy, findings, chapterFindings, exempt, undo,
    checkedThroughChapter: report?.result.checkedThroughChapter ?? null,
    quiet,
    droppedFindings: report && !stale ? report.result.droppedFindings : 0,
    exempted: (chapterNumber: number | undefined) => exempted && exempted.finding.chapterNumber === chapterNumber && isProjectSessionCurrent(exempted.session) ? exempted : null,
    clearExempted: useCallback(() => setExempted(null), []),
    run,
  }
}

export type BlueprintAiCheck = ReturnType<typeof useBlueprintAiCheck>
