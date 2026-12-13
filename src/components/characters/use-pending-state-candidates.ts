import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import type { PendingFinalizedCharacterStateCandidate, PendingFinalizedCharacterStateCandidateSummary } from '../../shared/finalized-continuity'
import type { CharacterStateTextField } from '../../shared/character-roster'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { useCharacterStore } from '../../stores/character-store'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { appErrorMessage } from '../../i18n/app-errors'
import { isProjectSessionCurrent } from '../project-session-gate'

const failureText = (cause: unknown) => appErrorMessage(currentInterfaceLocale(), cause)

export const STATE_FIELD_LABELS: Record<CharacterStateTextField, [string, string, string]> = {
  location: ['位置', 'Location', '現在地'], powerLevel: ['能力等级', 'Power level', '能力レベル'], physicalState: ['身体状态', 'Physical state', '身体の状態'],
  mentalState: ['心理状态', 'Mental state', '心理状態'], keyItems: ['关键物品', 'Key items', '重要な持ち物'], recentEvents: ['近期事件', 'Recent events', '最近の出来事'],
}

export function usePendingStateCandidates(session: ProjectSessionContext) {
  const characters = useCharacterStore(state => state.characters)
  const rosterLoads = useCharacterStore(state => state.rosterLoads)
  const [summaries, setSummaries] = useState<PendingFinalizedCharacterStateCandidateSummary[]>([])
  const [candidate, setCandidate] = useState<PendingFinalizedCharacterStateCandidate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loadSummaries = useCallback(async (failure = '') => {
    if (!isProjectSessionCurrent(session)) return
    try {
      const pending = await ipc.invokeWithProjectSession(session, 'finalized-character:list-state-candidates')
      if (!isProjectSessionCurrent(session)) return
      setSummaries(pending); setError(failure)
    } catch (cause) {
      if (isProjectSessionCurrent(session)) setError(failureText(cause))
    }
  }, [session])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadSummaries() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadSummaries, rosterLoads])

  async function read(summary: PendingFinalizedCharacterStateCandidateSummary) {
    setBusy(true); setError(''); setCandidate(null)
    try {
      const next = await ipc.invokeWithProjectSession(session, 'finalized-character:read-state-candidate', {
        draftId: summary.draftId, candidateKey: summary.candidateKey,
      })
      if (isProjectSessionCurrent(session)) setCandidate(next)
    } catch (cause) {
      if (isProjectSessionCurrent(session)) setError(failureText(cause))
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  async function decide(decision: 'accept' | 'decline') {
    if (!candidate || busy) return
    setBusy(true); setError('')
    try {
      await ipc.invokeWithProjectSession(session, 'finalized-character:decide-state-candidate', {
        draftId: candidate.source.draftId, candidateKey: candidate.candidateKey, characterId: candidate.characterId,
        field: candidate.field, expectedFieldRevision: candidate.expectedFieldRevision,
        expectedFieldValueHash: candidate.expectedFieldValueHash,
        operationId: `finalized-character-state:${decision}:${candidate.candidateKey}`, decision,
      })
      if (!isProjectSessionCurrent(session)) return
      if (decision === 'accept') await useCharacterStore.getState().load(session.projectPath, session)
      setCandidate(null)
      await loadSummaries()
    } catch (cause) {
      if (!isProjectSessionCurrent(session)) return
      setCandidate(null)
      await loadSummaries(failureText(cause))
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  const current = candidate && characters.find(character => character.characterId === candidate.characterId)?.currentState?.[candidate.field]
  return { summaries, candidate, current, busy, error, read, decide, reload: loadSummaries }
}
