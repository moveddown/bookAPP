import type { CandidateAdmission, CandidateSource, ProjectEpoch, SourceRef } from '../../shared/source-ref'
import { mayUseCandidate, sameProjectEpoch } from '../../shared/source-ref'

export type MaterialCategory = 'author' | 'finalized-history' | 'future-plan' | 'derived-locator' | 'reference'
export type MaterialProvenance = 'author' | 'finalized' | 'generated' | 'derived' | 'legacy' | 'unknown'

export interface MaterialCandidate {
  ref: SourceRef
  category: MaterialCategory
  provenance: MaterialProvenance
  required: boolean
  text: string
  characterId?: string
  locatorOnly?: boolean
  staleLocator?: boolean
  recoveredProse?: readonly string[]
  renderedCopies?: number
  knowledgeRank?: number
  candidate?: { source: CandidateSource; admission: CandidateAdmission }
}

export type SourceOmissionReason = 'unknown-provenance' | 'locator-statement-not-evidence' | 'candidate-not-admitted'
  | 'invalid-source-ref' | 'plot-tree-not-manuscript' | 'duplicate-content' | 'duplicate-source-ref' | 'budget'

const UNUSABLE_SOURCE_REASONS: readonly SourceOmissionReason[] = [
  'unknown-provenance', 'locator-statement-not-evidence', 'candidate-not-admitted',
  'invalid-source-ref', 'plot-tree-not-manuscript', 'duplicate-source-ref',
]

export interface SourceOmission {
  sourceId: string
  revision: number
  contentHash: string
  reason: SourceOmissionReason
  category: MaterialCategory
  required: boolean
}

export interface SelectedMaterial {
  ref: SourceRef
  category: MaterialCategory
  text: string
  required: boolean
  reason: string
}

export interface RequiredCoverage {
  required: number
  included: number
  complete: boolean
}

export type SourceSelection =
  | { decision: 'ready'; included: readonly SelectedMaterial[]; omissions: readonly SourceOmission[]; coverage: RequiredCoverage }
  | { decision: 'split-required'; remainingRequired: readonly string[]; omissions: readonly SourceOmission[]; coverage: RequiredCoverage }
  | { decision: 'capacity-conflict'; blockingSourceId: string; blockingReason: SourceOmissionReason
      omissions: readonly SourceOmission[]; coverage: RequiredCoverage }

export type OptionalMaterialRule =
  | { kind: 'ceiling'; maxUnits: number }
  | { kind: 'frozen'; contentHashes: ReadonlySet<string> }

export interface SourceSelectionInput {
  current: ProjectEpoch
  candidates: readonly MaterialCandidate[]
  capacity: { maxInputUnits: number; methodVersion: string }
  optionalMaterial?: OptionalMaterialRule
  relevanceTerms: readonly string[]
}

const PLOT_TREE_PREFIX = 'plot-tree:'
const unitOf = (text: string) => new TextEncoder().encode(text).length
const relevanceOf = (text: string, terms: readonly string[]) => terms.filter(term => term && text.includes(term)).length

function compareCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalCandidate(candidate: MaterialCandidate): string {
  const { ref, candidate: draft } = candidate
  return JSON.stringify([
    ref.projectId, ref.epoch, ref.sourceId, ref.revision, ref.contentHash,
    ref.span ? [ref.span.start, ref.span.end, ref.span.unit] : null,
    candidate.category, candidate.provenance, candidate.required, candidate.text,
    candidate.characterId ?? null,
    candidate.locatorOnly ?? false,
    candidate.staleLocator ?? false,
    candidate.recoveredProse ? [...candidate.recoveredProse] : null,
    draft ? [draft.source.artifactId, draft.source.revision, draft.source.state, draft.source.saved,
      draft.source.batchLineage, draft.admission.selectedCurrentDraftId ?? null,
      draft.admission.directPredecessorId ?? null] : null,
    candidate.knowledgeRank ?? null,
  ])
}

const compareCandidate = (left: MaterialCandidate, right: MaterialCandidate): number =>
  compareCodeUnit(canonicalCandidate(left), canonicalCandidate(right))

function keepKnowledgeRank(sorted: readonly MaterialCandidate[]): MaterialCandidate[] {
  const ranked = sorted.filter(item => item.knowledgeRank !== undefined)
    .sort((left, right) => left.knowledgeRank! - right.knowledgeRank!)
  let next = 0
  return sorted.map(item => item.knowledgeRank === undefined ? item : ranked[next++]!)
}

function sourceIdentity(candidate: MaterialCandidate): string {
  const { ref } = candidate
  return JSON.stringify([ref.projectId, ref.epoch, ref.sourceId, ref.revision, ref.contentHash,
    ref.span ? [ref.span.start, ref.span.end, ref.span.unit] : null])
}

function coverageOf(required: readonly string[], covered: ReadonlySet<string>): RequiredCoverage {
  const hit = required.filter(contentHash => covered.has(contentHash)).length
  return { required: required.length, included: hit, complete: hit === required.length }
}

export function selectChapterSources(input: SourceSelectionInput): SourceSelection {
  const omissions: SourceOmission[] = []
  const admissible: MaterialCandidate[] = []
  const ordered = [...input.candidates].sort(compareCandidate)
  const requiredContent = ordered.filter(item => item.required).map(item => item.ref.contentHash)
  const seenIdentity = new Set<string>()
  const reasonByCandidate = new WeakMap<MaterialCandidate, SourceOmissionReason>()
  const markBlock = (candidate: MaterialCandidate, reason: SourceOmissionReason) => {
    if (!reasonByCandidate.has(candidate)) reasonByCandidate.set(candidate, reason)
  }
  const record = (candidate: MaterialCandidate, reason: SourceOmissionReason) => {
    omissions.push({ sourceId: candidate.ref.sourceId, revision: candidate.ref.revision,
      contentHash: candidate.ref.contentHash, reason, category: candidate.category, required: candidate.required })
  }
  const block = (candidate: MaterialCandidate, reason: SourceOmissionReason) => {
    record(candidate, reason)
    markBlock(candidate, reason)
  }

  for (const candidate of ordered) {
    const omit = (reason: SourceOmissionReason) => block(candidate, reason)
    if (!sameProjectEpoch(candidate.ref, input.current) || !candidate.ref.sourceId.trim()
      || !Number.isSafeInteger(candidate.ref.revision) || candidate.ref.revision < 0) { omit('invalid-source-ref'); continue }
    if (candidate.ref.sourceId.startsWith(PLOT_TREE_PREFIX)) { omit('plot-tree-not-manuscript'); continue }
    if (candidate.provenance === 'unknown') { omit('unknown-provenance'); continue }
    if (candidate.candidate && !mayUseCandidate(candidate.candidate.source, candidate.candidate.admission)) {
      omit('candidate-not-admitted'); continue
    }
    const identity = sourceIdentity(candidate)
    if (seenIdentity.has(identity)) { omit('duplicate-source-ref'); continue }
    seenIdentity.add(identity)
    admissible.push(candidate)
  }

  const relevanceFirst = [...admissible].sort((left, right) => {
    if (left.required !== right.required) return Number(right.required) - Number(left.required)
    if (!left.required) {
      const delta = relevanceOf(right.text, input.relevanceTerms) - relevanceOf(left.text, input.relevanceTerms)
      if (delta !== 0) return delta
    }
    return compareCandidate(left, right)
  })
  const requiredFirst = input.optionalMaterial?.kind === 'frozen' ? relevanceFirst : keepKnowledgeRank(relevanceFirst)
  const included: SelectedMaterial[] = []
  const coveredContent = new Set<string>()
  let remaining = input.capacity.maxInputUnits
  let repeatedUnits = 0

  for (const candidate of requiredFirst) {
    if (coveredContent.has(candidate.ref.contentHash)) {
      block(candidate, 'duplicate-content')
      continue
    }
    const blocks = candidate.staleLocator
      ? (candidate.recoveredProse ?? []).map(text => ({ text, reason: 'recovered immutable prose for a stale locator' }))
      : candidate.locatorOnly ? [] : [{ text: candidate.text, reason: `${candidate.category} material` }]
    if (candidate.staleLocator) record(candidate, 'locator-statement-not-evidence')
    if (blocks.length === 0) {
      if (candidate.staleLocator) markBlock(candidate, 'locator-statement-not-evidence')
      else block(candidate, 'locator-statement-not-evidence')
      continue
    }
    const cost = blocks.reduce((sum, piece) => sum + unitOf(piece.text), 0)
    const rule = candidate.required ? undefined : input.optionalMaterial
    const repeatedCost = cost * ((candidate.renderedCopies ?? 1) - 1)
    if (cost > remaining || rule && (rule.kind === 'frozen'
      ? !rule.contentHashes.has(candidate.ref.contentHash)
      : input.capacity.maxInputUnits - remaining + repeatedUnits + cost + repeatedCost > rule.maxUnits)) {
      block(candidate, 'budget')
      continue
    }
    remaining -= cost
    repeatedUnits += repeatedCost
    for (const piece of blocks) {
      included.push({ ref: candidate.ref, category: candidate.category, text: piece.text,
        required: candidate.required, reason: piece.reason })
    }
    coveredContent.add(candidate.ref.contentHash)
  }

  const coverage = coverageOf(requiredContent, coveredContent)
  if (coverage.complete) return { decision: 'ready', included, omissions, coverage }

  const blocking = ordered.find(item => item.required && !coveredContent.has(item.ref.contentHash))!
  const reason = reasonByCandidate.get(blocking) ?? 'budget'
  if (UNUSABLE_SOURCE_REASONS.includes(reason)) {
    return { decision: 'capacity-conflict', blockingSourceId: blocking.ref.sourceId,
      blockingReason: reason, omissions, coverage }
  }
  return coverage.included === 0
    ? { decision: 'capacity-conflict', blockingSourceId: blocking.ref.sourceId,
        blockingReason: reason, omissions, coverage }
    : { decision: 'split-required', remainingRequired: ordered
        .filter(item => item.required && !coveredContent.has(item.ref.contentHash))
        .map(item => item.ref.sourceId), omissions, coverage }
}
