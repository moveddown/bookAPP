import { ignoreFailure } from '../../../shared/ignore-failure'
import { useCallback, useEffect, useRef, useState } from 'react'
import { displayedErrorMessage, errorCodeOf } from '../../../i18n/app-errors'
import {
  decideLaterBlueprintSuggestion, pendingLaterBlueprintCheck, readLaterBlueprintSuggestions, releaseLaterBlueprintCheck, runLaterBlueprintCheck,
  type LaterBlueprintCheckOutcome,
} from '../../../services/blueprint-continuity-suggest'
import type { ContinuitySuggestionList, SuggestionDecision } from '../../../shared/blueprint-continuity-suggest'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { routeStageModel } from '../../../shared/model-stage-routing'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { toast } from '../../ui/Toast'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'

type Status = { kind: 'idle' | 'running' | 'done' | 'unreadable' } | { kind: 'failed'; message: string }

function sessionFor(projectKey: string) {
  const session = captureProjectSession(useProjectStore.getState().currentProject)
  return session && isProjectSessionPath(session, projectKey) ? session : null
}

export function useLaterBlueprintCheck(projectKey: string, finalizationId: string) {
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const [status, setStatus] = useState<Status>(() => {
    const session = sessionFor(projectKey)
    return session && pendingLaterBlueprintCheck(session, finalizationId) ? { kind: 'running' } : { kind: 'idle' }
  })
  const [list, setList] = useState<ContinuitySuggestionList | null>(null)
  const [busy, setBusy] = useState(false)
  const [decided, setDecided] = useState<ReadonlySet<string>>(() => new Set())
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const follow = useCallback((session: ProjectSessionContext, pending: Promise<LaterBlueprintCheckOutcome>) => {
    const shown = () => {
      if (!mounted.current || !isProjectSessionCurrent(session)) return false
      releaseLaterBlueprintCheck(session, finalizationId, pending)
      return true
    }
    return pending.then(outcome => {
      if (!shown()) return
      if (outcome.status === 'checked') { setList(outcome.list); setStatus({ kind: 'done' }) } else setStatus({ kind: 'unreadable' })
    }, (error: unknown) => {
      if (!shown()) return
      const { text } = useLocaleStore.getState()
      const code = errorCodeOf(error)
      const fallback = text('蓝图没有改动。这次没查成，再点“检查后续蓝图”。', 'Your blueprints are unchanged. The check did not finish. Choose Check later blueprints again.', 'チェックできず、ブループリントは変更されていません。もう一度「後続のブループリントをチェック」を選んでください。')
      setStatus({ kind: 'failed', message: code === 'GENERATION_GRAPH_BLUEPRINT_REQUIRED'
        ? text('后面的章都已定稿，没有要检查的蓝图。', 'Every later chapter is finalized, so there is no blueprint to check.', '後続の章はすべて定稿済みで、チェックするブループリントはありません。')
        : displayedErrorMessage(currentInterfaceLocale(), error, fallback) })
    })
  }, [finalizationId])

  useEffect(() => {
    const session = sessionFor(projectKey)
    if (!session) return
    let active = true
    const pending = pendingLaterBlueprintCheck(session, finalizationId)
    if (pending) void follow(session, pending)
    void ignoreFailure('later blueprint suggestions unavailable', () =>
      readLaterBlueprintSuggestions(session, finalizationId)
        .then(latest => { if (active && isProjectSessionCurrent(session) && !pending) setList(latest) }))
    return () => { active = false }
  }, [projectKey, finalizationId, sessionLease, follow])

  const run = async () => {
    const session = sessionFor(projectKey)
    if (!session) return
    const modelId = routeStageModel('planning', useLLMStore.getState()).modelId
    if (!modelId) {
      const { text } = useLocaleStore.getState()
      setStatus({ kind: 'failed', message: text('蓝图没有改动。还没有能用的模型，到“分工模型”选一个，再点“检查后续蓝图”。', 'Your blueprints are unchanged. No model is available. Pick one in Model roles, then choose Check later blueprints again.', '使えるモデルがなく、ブループリントは変更されていません。「工程別モデル」でモデルを選び、「後続のブループリントをチェック」を選んでください。') })
      return
    }
    setStatus({ kind: 'running' })
    await follow(session, runLaterBlueprintCheck(session, finalizationId, modelId))
  }

  const decide = async (suggestionId: string, decision: SuggestionDecision) => {
    const session = sessionFor(projectKey)
    if (!session || busy) return
    setBusy(true)
    try {
      const result = await decideLaterBlueprintSuggestion(session, suggestionId, decision).catch(() => null)
      if (!isProjectSessionCurrent(session)) return
      if (!result) {
        const { text } = useLocaleStore.getState()
        toast.error(text('蓝图没有改动。没处理成，再点一次试试。', 'Your blueprint is unchanged. That did not go through. Try again.', '処理できず、ブループリントは変更されていません。もう一度お試しください。'))
        return
      }
      setDecided(previous => new Set(previous).add(suggestionId))
      if (result.status === 'accepted') globalEventBus.emit('REFRESH_RESOURCE', { projectSession: session, projectPath: session.projectPath, resources: ['blueprints'] })
      setList(await readLaterBlueprintSuggestions(session, finalizationId).catch(() => list))
    } finally { setBusy(false) }
  }

  return { status, list, busy, decided, run, decide }
}

export type LaterBlueprintCheck = ReturnType<typeof useLaterBlueprintCheck>
