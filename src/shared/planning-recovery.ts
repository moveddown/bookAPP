import type { GenerationRecoveryContext } from './generation-owner-contract'

export function planningRecoverable(context: GenerationRecoveryContext): boolean {
  if (!context.plotOutlineRecovery && !context.blueprintRecovery) return false
  if (context.planningDraft && context.planningDraft.standing !== 'open') return false
  if (context.blueprintRecovery && !context.blueprintRecovery.draft.trim()) {
    const remainingRange = context.planningContinuation?.remainingRange
    if (!remainingRange || !context.planningDraft || remainingRange.from <= context.planningDraft.requestedRange.from) return false
  }
  return context.planningContinuation?.state !== 'complete' && !context.plotOutlineRecovery?.inFormalOutline
}
