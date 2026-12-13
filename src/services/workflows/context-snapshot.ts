import type { ContextSnapshot, ProjectEpoch } from '../../shared/source-ref'
import { hashAuthorText } from '../../shared/source-ref'
import type { SelectedMaterial, SourceSelection } from './source-selection'

export const CONTEXT_ESTIMATOR_VERSION = 'utf8-bytes-v1'

export interface ChapterContextSnapshotInput {
  current: ProjectEpoch
  selection: Extract<SourceSelection, { decision: 'ready' }>
}

function compareCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const SLOT_BY_CATEGORY = {
  author: 'author-constraint',
  'finalized-history': 'finalized-fact',
  'future-plan': 'author-constraint',
  'derived-locator': 'finalized-fact',
  reference: 'author-constraint',
} as const

export function contextSnapshotUnits(entries: readonly SelectedMaterial[]): number {
  return entries.reduce((sum, entry) => sum + new TextEncoder().encode(entry.text).length, 0)
}

export async function buildChapterContextSnapshot(input: ChapterContextSnapshotInput): Promise<ContextSnapshot> {
  const ordered = [...input.selection.included].sort((left, right) =>
    compareCodeUnit(left.ref.sourceId, right.ref.sourceId)
    || compareCodeUnit(left.ref.contentHash, right.ref.contentHash)
    || compareCodeUnit(left.text, right.text))
  const omissions = [...input.selection.omissions].sort((left, right) =>
    compareCodeUnit(left.sourceId, right.sourceId)
    || left.revision - right.revision
    || compareCodeUnit(left.contentHash, right.contentHash)
    || compareCodeUnit(left.reason, right.reason)
    || Number(left.required) - Number(right.required))
  const hash = await hashAuthorText(JSON.stringify({
    included: ordered.map(entry => ({
      sourceId: entry.ref.sourceId,
      revision: entry.ref.revision,
      contentHash: entry.ref.contentHash,
      category: entry.category,
      required: entry.required,
      text: entry.text,
    })),
    omissions: omissions.map(omission => ({
      sourceId: omission.sourceId,
      revision: omission.revision,
      contentHash: omission.contentHash,
      reason: omission.reason,
      required: omission.required,
    })),
  }))
  return {
    projectId: input.current.projectId,
    epoch: input.current.epoch,
    id: `context:${hash}`,
    hash,
    sources: ordered.map(entry => ({
      ref: entry.ref,
      slot: SLOT_BY_CATEGORY[entry.category],
      reason: `${entry.category}: ${entry.reason}`,
    })),
    omissions: omissions.map(omission => ({
      sourceId: omission.sourceId,
      reason: omission.reason,
      required: omission.required,
    })),
    estimate: { methodVersion: CONTEXT_ESTIMATOR_VERSION, inputUnits: contextSnapshotUnits(ordered) },
  }
}
