import { useEffect, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import { createCharacterProposalChoices, type CharacterProposalChoices } from '../../services/character-proposal-choices'
import type { CharacterProposalBatch } from '../../shared/character-proposal'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import type { RunStepName } from '../../shared/run-step-names'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, type WorkflowRun } from '../../stores/workflow-store'

export interface WorkflowConfirmation {
  nextStepName: RunStepName
  proposal?: {
    batch: CharacterProposalBatch
    choices: CharacterProposalChoices
    summary: string
    onChange: (choices: CharacterProposalChoices) => void
  }
  blocked?: string
  ready: boolean
  confirmLabel: string
  confirm: () => void
}

export function useWorkflowConfirmation(run: WorkflowRun): WorkflowConfirmation | null {
  const t = (zh: string, en: string) => run.uiLocale === 'en-US' ? en : zh
  const waiting = useWorkflowStore(state => state.waitingRuns[run.id])
  const sessionCurrent = useProjectStore(state => sameProjectSessionContext(run.projectSession, projectSessionContextFromProject(state.currentProject)))
  const [failedBatch, setFailedBatch] = useState<CharacterProposalBatch>()
  const waitingForConfirm = waiting?.waitingForConfirm ?? false
  const batch = run.characterProposalBatch
  const choices = run.characterProposalChoices

  useEffect(() => {
    if (!waitingForConfirm || !batch || choices || !run.projectSession || !sessionCurrent) return
    let disposed = false
    const session = run.projectSession
    void ipc.invokeWithProjectSession(session, 'character-identity:read').then(snapshot => {
      if (disposed || !sameProjectSessionContext(session, projectSessionContextFromProject(useProjectStore.getState().currentProject))) return
      const store = useWorkflowStore.getState()
      if (store.activeRuns.find(candidate => candidate.id === run.id)?.characterProposalChoices) return
      store.setCharacterProposalChoices(run.id, createCharacterProposalChoices(batch, snapshot.characters.filter(character => !character.retired)
        .map(character => ({ characterId: character.characterId, name: character.fields.name, role: character.fields.role }))))
    }).catch(() => { if (!disposed) setFailedBatch(batch) })
    return () => { disposed = true }
  }, [waitingForConfirm, run.id, batch, choices, run.projectSession, sessionCurrent])

  const nextStepName = waiting && run.steps[waiting.waitingAfterStepIndex + 1]?.name
  if (!waitingForConfirm || !nextStepName || run.status !== 'waiting') return null
  const ready = !batch || (sessionCurrent && !!choices)

  const confirm = () => {
    const store = useWorkflowStore.getState()
    const latestRun = store.activeRuns.find(candidate => candidate.id === run.id)
    if (!latestRun || latestRun.status !== 'waiting' || !store.waitingRuns[run.id]?.waitingForConfirm) return
    if (latestRun.characterProposalBatch && (!latestRun.characterProposalChoices
      || !sameProjectSessionContext(latestRun.projectSession, projectSessionContextFromProject(useProjectStore.getState().currentProject)))) return
    store.confirmContinue(run.id)
  }

  return {
    nextStepName,
    proposal: batch && choices ? {
      batch,
      choices,
      summary: t(`角色候选 ${batch.items.length} 项 · 查看并选择`, `${batch.items.length} character candidates · Review choices`),
      onChange: next => { useWorkflowStore.getState().setCharacterProposalChoices(run.id, next) },
    } : undefined,
    blocked: !batch || ready ? undefined
      : !sessionCurrent ? t('项目会话已变更，无法确认此任务', 'The project session changed. This task cannot be confirmed.')
        : failedBatch === batch ? t('角色信息读取失败，暂时无法确认', 'Character information could not be loaded. Confirmation is unavailable.')
          : t('正在读取角色信息', 'Loading character information'),
    ready,
    confirmLabel: batch ? t('按当前选择确认', 'Confirm current choices') : t('确认继续', 'Confirm and continue'),
    confirm,
  }
}
