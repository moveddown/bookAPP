import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type { MainGenerationRunHandle } from '../generation/generation-runtime'
import { workflowResourceKey, type WorkflowDefinition } from '../../stores/workflow-store'
import { formatResourceUri } from '../../shared/project-paths'
import { ipc } from '../ipc-client'
import { ReviewChapterCommand, canCommitRecoveredReview } from './commands/review-chapter.command'
import { RefineDraftCommand } from './commands/refine-draft.command'
import { RefineFromReviewCommand } from './commands/refine-from-review.command'
import { runStepName } from '../../shared/run-step-names'

export async function createReviewRevisionRecoveryWorkflow(projectSession: ProjectSessionContext,
  selectedHandle: MainGenerationRunHandle): Promise<WorkflowDefinition> {
  const session = Object.freeze({ ...projectSession }), handle = Object.freeze({ ...selectedHandle })
  const recovery = await ipc.invokeWithProjectSession(session, 'review-revision:read-recovery', { handle })
  const frozen = recovery.context, source = frozen.source
  if (!['review-chapter', 'refine-draft', 'refine-from-review'].includes(frozen.operation)
    || handle.projectId !== session.projectId || recovery.handle.runId !== handle.runId)
    throw new Error('GENERATION_REVIEW_RECOVERY_SCOPE_INVALID')
  if (!recovery.saved && recovery.sourceStatus !== 'current') throw new Error('GENERATION_REVIEW_SOURCE_CHANGED')
  if (!recovery.saved && !recovery.canResume) throw new Error('GENERATION_REVIEW_RECOVERY_COPY_ONLY')
  const params = { draftPath: formatResourceUri({ kind: 'draft', id: source.id }), draftContent: source.content,
    chapterNumber: source.chapterNumber, recoveryHandle: handle }
  const blueprint = recovery.materials?.blueprints.find(item => item.chapterNumber === source.chapterNumber)
  const command = frozen.operation === 'review-chapter' ? new ReviewChapterCommand(params)
    : frozen.operation === 'refine-from-review' ? new RefineFromReviewCommand(params)
      : new RefineDraftCommand({ ...params, chapterInfo: { projectPath: session.projectPath, chapterNumber: source.chapterNumber,
        title: blueprint?.title ?? '', role: blueprint?.role ?? '', purpose: blueprint?.purpose ?? '',
        characters: blueprint?.characters ?? [], keyEvents: blueprint?.keyEvents ?? '' } })
  const requestsReview = frozen.operation === 'review-chapter' && !recovery.saved && !canCommitRecoveredReview(recovery)
  const name = { key: requestsReview ? 'chapter.review-again' : 'chapter.recover-review-or-revision', params: { chapter: source.chapterNumber } } as const
  return { type: 'chapter_creation', title: runStepName(frozen.uiLocale, name), projectPath: session.projectPath, projectSession: session,
    generationModelId: recovery.modelId, uiLocale: frozen.uiLocale,
    resourceKeys: [workflowResourceKey('chapter', source.chapterNumber)],
    backgroundNotice: { stage: frozen.operation === 'review-chapter' ? 'review' : 'revise', chapterNumber: source.chapterNumber },
    steps: [{ name,
      executor: (step, context, callbacks) => command.execute({ step, context, callbacks }) }] }
}
