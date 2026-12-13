import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import { adoptedRelationships, createCharacterProposalChoices, type CharacterProposalChoices } from '../../services/character-proposal-choices'
import type { CharacterProposalBatch, PendingFinalizedCharacterProposalSummary } from '../../shared/character-proposal'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { useCharacterStore } from '../../stores/character-store'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { appErrorMessage } from '../../i18n/app-errors'
import { isProjectSessionCurrent } from '../project-session-gate'

const failureText = (cause: unknown) => appErrorMessage(currentInterfaceLocale(), cause)

export function usePendingCharacterProposals(session: ProjectSessionContext) {
  const rosterRevision = useCharacterStore(state => state.rosterRevision)
  const [summaries, setSummaries] = useState<PendingFinalizedCharacterProposalSummary[]>([])
  const [batch, setBatch] = useState<CharacterProposalBatch | null>(null)
  const [choices, setChoices] = useState<CharacterProposalChoices | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loadSummaries = useCallback(async (failure = '') => {
    if (!isProjectSessionCurrent(session)) return
    try {
      const pending = await ipc.invokeWithProjectSession(session, 'character-proposal:list-pending-finalized')
      if (!isProjectSessionCurrent(session)) return
      setSummaries(pending)
      setError(failure)
    } catch (cause) {
      if (isProjectSessionCurrent(session)) setError(failureText(cause))
    }
  }, [session])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadSummaries() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadSummaries, rosterRevision])

  async function read(summary: PendingFinalizedCharacterProposalSummary) {
    setBusy(true); setError(''); setBatch(null); setChoices(null)
    try {
      const [next, snapshot] = await Promise.all([
        ipc.invokeWithProjectSession(session, 'character-proposal:read-pending-finalized', { proposalBatchId: summary.proposalBatchId }),
        ipc.invokeWithProjectSession(session, 'character-identity:read'),
      ])
      if (!isProjectSessionCurrent(session)) return
      const saved = snapshot.characters.filter(character => !character.retired)
        .map(character => ({ characterId: character.characterId, name: character.fields.name, role: character.fields.role }))
      setBatch(next); setChoices(createCharacterProposalChoices(next, saved))
    } catch (cause) {
      if (isProjectSessionCurrent(session)) setError(failureText(cause))
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  async function decide(action: 'approve' | 'cancel') {
    if (!batch || !choices || busy) return
    setBusy(true); setError('')
    try {
      if (action === 'approve') await ipc.invokeWithProjectSession(session, 'character-proposal:approve', {
        proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision,
        operationId: `finalized-character-adoption:${batch.proposalBatchId}`,
        selections: choices.selections, relationships: adoptedRelationships(batch, choices),
      })
      else await ipc.invokeWithProjectSession(session, 'character-proposal:cancel', {
        proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision,
      })
      if (!isProjectSessionCurrent(session)) return
      if (action === 'approve') await useCharacterStore.getState().load(session.projectPath, session)
      setBatch(null); setChoices(null)
      await loadSummaries()
    } catch (cause) {
      if (!isProjectSessionCurrent(session)) return
      setBatch(null); setChoices(null)
      await loadSummaries(failureText(cause))
    } finally {
      if (isProjectSessionCurrent(session)) setBusy(false)
    }
  }

  return { summaries, batch, choices, setChoices, busy, error, read, decide, reload: loadSummaries }
}
