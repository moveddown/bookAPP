import type { WritingLanguage } from '../../shared/writing-language'
import { hashAuthorText } from '../../shared/source-ref'
import {
  MATERIAL_BYTES_PER_TOKEN,
  MATERIAL_DECISION_MAX_INPUT_UNITS,
  MATERIAL_DECISION_RECEIPT_VERSION,
  MATERIAL_DECISION_UNIT_METHOD_VERSION,
  type MaterialDecisionIncludedSource,
  type MaterialDecisionOmittedSource,
  type MaterialAdmission,
  type MaterialBudget,
  type MaterialDecisionDraft,
} from '../../shared/generation-owner-contract'
import type { ReviewMaterialIdentity } from '../../shared/review-revision-generation'
import { promptLanguageText } from '../prompt-language'
import {
  selectChapterSources,
  type MaterialCandidate,
  type MaterialCategory,
  type OptionalMaterialRule,
  type SourceOmission,
  type SourceOmissionReason,
  type SourceSelection,
} from './source-selection'

export interface SelectedCandidateDraft {
  chapterNumber: number
  draftId: number
  version: number
  content: string
  required?: boolean
}

export interface FinalizedMaterialSource {
  chapterNumber: number
  draftId: number
  title: string
  content: string
  evidence: readonly string[]
  includeEnding?: boolean
  sourceStatus?: 'current' | 'stale' | 'legacy' | 'invalid'
  sourceIdentity?:
    | { kind: 'finalized'; finalizationId: string; contentHash: string }
    | { kind: 'legacy-finalized' }
}

export interface ChapterMaterialOmission {
  source: 'finalized' | 'candidate' | 'reference'
  chapterNumber?: number
  reason: 'evidence-not-locatable' | 'source-invalid' | 'no-relevant-passage' | 'budget' | 'duplicate-content'
}

export interface ChapterMaterialReference {
  readonly text: string
  readonly rendered: string
  readonly deduplicateAgainstFinalized?: boolean
  readonly knowledgeRank?: number
}

export interface ChapterMaterialBundle {
  text: string
  previousEnding: string
  includedFinalizedFacts: number
  consumedFinalizedSources: FinalizedMaterialSource[]
  omissions: ChapterMaterialOmission[]
}

export interface ChapterMaterialIdentity {
  projectId: string
  epoch: string
}

const SELECTION_OMISSION_REASON: Record<SourceOmissionReason, ChapterMaterialOmission['reason']> = {
  budget: 'budget',
  'duplicate-content': 'duplicate-content',
  'duplicate-source-ref': 'duplicate-content',
  'invalid-source-ref': 'source-invalid',
  'unknown-provenance': 'source-invalid',
  'plot-tree-not-manuscript': 'source-invalid',
  'candidate-not-admitted': 'source-invalid',
  'locator-statement-not-evidence': 'source-invalid',
}

export class ChapterMaterialCapacityError extends Error {
  readonly code = 'CHAPTER_MATERIAL_CAPACITY_CONFLICT' as const

  constructor(
    readonly decision: Extract<SourceSelection, { decision: 'split-required' | 'capacity-conflict' }>,
    locale: WritingLanguage,
  ) {
    const blocked = decision.decision === 'capacity-conflict'
      ? `${decision.blockingSourceId} (${decision.blockingReason})`
      : decision.remainingRequired.join(', ')
    super(locale === 'en-US'
      ? `Required chapter material does not fit the context capacity (${decision.decision}): ${blocked}. Trim the author material or future plans and try again.`
      : `本章必需材料装不下上下文容量（${decision.decision}）：${blocked}。请精简作者资料、角色档案或后续计划后重试。`)
    this.name = 'ChapterMaterialCapacityError'
  }
}

export interface ChapterMaterialAssembly extends ChapterMaterialBundle {
  selection: Extract<SourceSelection, { decision: 'ready' }>
  decision: MaterialDecisionDraft
}

export function buildMaterialDecisionReceipt(
  selection: SourceSelection,
  capacity: { maxInputUnits: number; methodVersion: typeof MATERIAL_DECISION_UNIT_METHOD_VERSION },
  additionalOmissions: readonly MaterialDecisionOmittedSource[] = [],
  budget?: MaterialBudget,
): MaterialDecisionDraft {
  if (selection.decision !== 'ready') throw new Error('MATERIAL_DECISION_NOT_READY')
  if (!Number.isSafeInteger(capacity.maxInputUnits) || capacity.maxInputUnits < 1
    || capacity.maxInputUnits > MATERIAL_DECISION_MAX_INPUT_UNITS)
    throw new Error('MATERIAL_DECISION_CAPACITY_INVALID')
  const included = new Map<string, MaterialDecisionIncludedSource>()
  for (const material of selection.included) {
    const key = materialIdentityKey(material.ref)
    const units = new TextEncoder().encode(material.text).length
    if (units < 1) throw new Error('MATERIAL_DECISION_INCLUDED_EMPTY')
    const existing = included.get(key)
    if (existing) {
      if (existing.category !== material.category || existing.required !== material.required)
        throw new Error('MATERIAL_DECISION_INCLUDED_IDENTITY_CONFLICT')
      existing.units += units
      continue
    }
    included.set(key, {
      sourceId: material.ref.sourceId,
      revision: material.ref.revision,
      contentHash: material.ref.contentHash,
      category: material.category,
      required: material.required,
      units,
    })
  }
  const ordered = [...included.values()].sort((left, right) =>
    compareCodeUnit(left.sourceId, right.sourceId)
    || left.revision - right.revision
    || compareCodeUnit(left.contentHash, right.contentHash))
  const omitted: MaterialDecisionOmittedSource[] = [
    ...selection.omissions.map(omission => ({
      sourceId: omission.sourceId,
      revision: omission.revision,
      contentHash: omission.contentHash,
      reason: omission.reason,
      category: omission.category,
      required: omission.required,
    })),
    ...additionalOmissions,
  ]
    .sort((left, right) =>
      compareCodeUnit(left.sourceId, right.sourceId)
      || left.revision - right.revision
      || compareCodeUnit(left.contentHash, right.contentHash)
      || compareCodeUnit(left.reason, right.reason)
      || compareCodeUnit(left.category, right.category)
      || Number(left.required) - Number(right.required))
  const omittedEvents = omitted.map(item => `${materialIdentityKey(item)}\u0000${item.reason}`)
  if (new Set(omittedEvents).size !== omittedEvents.length)
    throw new Error('MATERIAL_DECISION_DUPLICATE_OMISSION')
  const includedIdentities = new Set(ordered.map(materialIdentityKey))
  if (omitted.some(item => includedIdentities.has(materialIdentityKey(item))
    && item.reason !== 'locator-statement-not-evidence' && item.reason !== 'evidence-not-locatable'))
    throw new Error('MATERIAL_DECISION_IDENTITY_CONFLICT')
  const admittedUnits = ordered.reduce((sum, item) => sum + item.units, 0)
  if (admittedUnits > capacity.maxInputUnits)
    throw new Error('MATERIAL_DECISION_CAPACITY_INVALID')
  return {
    version: MATERIAL_DECISION_RECEIPT_VERSION,
    verdict: 'admitted',
    capacity: {
      maxInputUnits: capacity.maxInputUnits,
      methodVersion: capacity.methodVersion,
      admittedUnits,
    },
    ...(budget ? { budget } : {}),
    coverage: { required: selection.coverage.required, included: selection.coverage.included, complete: selection.coverage.complete },
    included: ordered,
    omitted,
  }
}

function compareCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const PREVIOUS_ENDING_MAX_CHARS = 1_000
const RENDER_RESERVE_UNITS_PER_SOURCE = 40

function optionalMaterialRule(admission: MaterialAdmission, nonMaterialUnits: number): OptionalMaterialRule {
  return admission.kind === 'frozen'
    ? { kind: 'frozen', contentHashes: new Set(admission.optionalContentHashes) }
    : { kind: 'ceiling', maxUnits: Math.max(0, admission.budget.inputTokens * MATERIAL_BYTES_PER_TOKEN - nonMaterialUnits) }
}
const admissionBudget = (admission: MaterialAdmission) => admission.kind === 'budget' ? admission.budget : undefined
const REQUIRED_SOURCE_ID = 'author:required'

export interface ReviewRevisionMaterial {
  identity: ReviewMaterialIdentity
  category: MaterialCategory
  required: boolean
  text: string
  renderedCopies?: number
}

export interface ReviewRevisionMaterialAdmission {
  selection: Extract<SourceSelection, { decision: 'ready' }>
  decision: MaterialDecisionDraft
  admitted: readonly ReviewRevisionMaterial[]
}

function materialIdentityKey(identity: { sourceId: string; revision: number; contentHash: string }): string {
  return JSON.stringify([identity.sourceId, identity.revision, identity.contentHash])
}

export function selectReviewRevisionMaterials(input: {
  current: ChapterMaterialIdentity
  writingLanguage: WritingLanguage
  materials: readonly ReviewRevisionMaterial[]
  relevanceTerms: readonly string[]
  admission: MaterialAdmission
  nonMaterialUnits: number
}): ReviewRevisionMaterialAdmission {
  const candidates: MaterialCandidate[] = input.materials.map(material => ({
    ref: {
      projectId: material.identity.projectId, epoch: input.current.epoch,
      sourceId: material.identity.sourceId, revision: material.identity.revision,
      contentHash: material.identity.contentHash,
    },
    category: material.category,
    provenance: material.identity.provenance,
    required: material.required,
    text: material.text,
    ...(material.renderedCopies === undefined ? {} : { renderedCopies: material.renderedCopies }),
  }))
  const capacity = {
    maxInputUnits: MATERIAL_DECISION_MAX_INPUT_UNITS,
    methodVersion: MATERIAL_DECISION_UNIT_METHOD_VERSION,
  }
  const selection = selectChapterSources({
    current: input.current,
    capacity,
    optionalMaterial: optionalMaterialRule(input.admission,
      input.nonMaterialUnits + candidates.length * RENDER_RESERVE_UNITS_PER_SOURCE),
    relevanceTerms: input.relevanceTerms,
    candidates,
  })
  if (selection.decision !== 'ready') throw new ChapterMaterialCapacityError(selection, input.writingLanguage)
  const admittedKeys = new Set(selection.included.map(item => materialIdentityKey(item.ref)))
  return {
    selection,
    decision: buildMaterialDecisionReceipt(selection, capacity, [], admissionBudget(input.admission)),
    admitted: input.materials.filter(material => admittedKeys.has(materialIdentityKey(material.identity))),
  }
}

export function unknownReviewMaterialIdentity(current: ChapterMaterialIdentity): ReviewMaterialIdentity {
  return { projectId: current.projectId, sourceId: '', revision: 0, contentHash: '', provenance: 'unknown' }
}

function paragraphs(content: string): string[] {
  return content.split(/\r?\n\s*\r?\n/u).map(part => part.trim()).filter(Boolean)
}

function mergeWindows(windows: Array<[number, number]>): Array<[number, number]> {
  const merged: Array<[number, number]> = []
  for (const window of windows.sort((left, right) => left[0] - right[0])) {
    const previous = merged.at(-1)
    if (!previous || window[0] > previous[1] + 1) {
      merged.push([...window])
    } else {
      previous[1] = Math.max(previous[1], window[1])
    }
  }
  return merged
}

export function adjacentEvidencePassages(
  content: string,
  evidence: readonly string[],
  includeEnding = false,
): { passages: string[]; locatedEvidence: number } {
  const sourceParagraphs = paragraphs(content)
  const windows: Array<[number, number]> = []
  let locatedEvidence = 0
  for (const quote of evidence.map(value => value.trim()).filter(Boolean)) {
    const index = sourceParagraphs.findIndex(paragraph => paragraph.includes(quote))
    if (index < 0) continue
    locatedEvidence += 1
    windows.push([Math.max(0, index - 1), Math.min(sourceParagraphs.length - 1, index + 1)])
  }
  if (includeEnding && sourceParagraphs.length > 0) {
    windows.push([Math.max(0, sourceParagraphs.length - 2), sourceParagraphs.length - 1])
  }
  return {
    passages: mergeWindows(windows).map(([start, end]) => sourceParagraphs.slice(start, end + 1).join('\n\n')),
    locatedEvidence,
  }
}

export function previousChapterEnding(content: string): string {
  const trimmed = content.trim()
  if (trimmed.length <= PREVIOUS_ENDING_MAX_CHARS) return trimmed

  const tail = trimmed.slice(-PREVIOUS_ENDING_MAX_CHARS)
  const firstBoundary = /(?:\r?\n\s*\r?\n|[。！？!?][”’"'）)\]】」』]*|\.[”’"')\]]*(?=\s|$))/u.exec(tail)
  return firstBoundary
    ? tail.slice(firstBoundary.index + firstBoundary[0].length).trim() || tail.trim()
    : tail.trim()
}

function relevantPassages(content: string, terms: readonly string[]): string[] {
  const sourceParagraphs = paragraphs(content)
  const normalizedTerms = terms.map(term => term.trim().toLocaleLowerCase()).filter(term => term.length >= 2)
  const windows: Array<[number, number]> = []
  for (let index = 0; index < sourceParagraphs.length; index += 1) {
    const value = sourceParagraphs[index].toLocaleLowerCase()
    if (normalizedTerms.some(term => value.includes(term))) {
      windows.push([Math.max(0, index - 1), Math.min(sourceParagraphs.length - 1, index + 1)])
    }
  }
  const merged = mergeWindows(windows)
  return merged.slice(-2)
    .map(([start, end]) => sourceParagraphs.slice(start, end + 1).join('\n\n'))
}

function removeContainedPassages(passages: readonly string[]): string[] {
  return passages.filter((passage, index) => !passages.some((other, otherIndex) => (
    otherIndex !== index
    && other.includes(passage)
    && (other.length > passage.length || otherIndex < index)
  )))
}

function finalizedPassages(source: FinalizedMaterialSource, relevanceTerms: readonly string[]): {
  passages: string[]
  locatedEvidence: number
} {
  const located = adjacentEvidencePassages(source.content, source.evidence, source.includeEnding)
  const expectedEvidence = source.evidence.filter(value => value.trim()).length
  const recovered = located.locatedEvidence < expectedEvidence
    ? relevantPassages(source.content, relevanceTerms) : []
  const ending = source.includeEnding ? [previousChapterEnding(source.content)] : []
  return {
    passages: removeContainedPassages([...located.passages, ...recovered, ...ending].filter(Boolean)),
    locatedEvidence: located.locatedEvidence,
  }
}

function candidatePassages(candidate: SelectedCandidateDraft, isRequired: boolean,
  relevanceTerms: readonly string[]): string[] {
  if (isRequired) return candidate.content.trim() ? [candidate.content] : []
  return relevantPassages(candidate.content, relevanceTerms)
}

interface MaterialFamily {
  family: ChapterMaterialOmission['source'] | 'required'
  chapterNumber?: number
  locatedEvidence: number
  passages: readonly string[]
  source?: FinalizedMaterialSource
}

export async function assembleChapterMaterials(input: {
  identity: ChapterMaterialIdentity
  writingLanguage: WritingLanguage
  authorProjectFacts: readonly string[]
  characterProfiles: string
  futurePlans: string
  references: readonly ChapterMaterialReference[]
  finalized: readonly FinalizedMaterialSource[]
  candidates: readonly SelectedCandidateDraft[]
  relevanceTerms: readonly string[]
  admission: MaterialAdmission
  nonMaterialUnits: number
}): Promise<ChapterMaterialAssembly> {
  const writingLanguage = input.writingLanguage
  const omissions: ChapterMaterialOmission[] = []
  const decisionOmissions: MaterialDecisionOmittedSource[] = []
  const candidates: MaterialCandidate[] = []
  const familyBySourceId = new Map<string, MaterialFamily>()
  const referenceCandidates: Array<{ candidate: MaterialCandidate; reference: ChapterMaterialReference }> = []
  const orderedCandidates = [...input.candidates].sort((left, right) => left.chapterNumber - right.chapterNumber)
  const explicitRequiredCandidates = orderedCandidates.filter(candidate => candidate.required === true)
  if (orderedCandidates.length > 1 && explicitRequiredCandidates.length !== 1) {
    throw new Error('CHAPTER_MATERIAL_REQUIRED_PREDECESSOR_AMBIGUOUS')
  }
  const requiredPredecessor = orderedCandidates.length === 1
    ? orderedCandidates[0]
    : explicitRequiredCandidates[0]
  const predecessorSource = requiredPredecessor
    ? undefined
    : input.finalized.find(source => source.includeEnding && source.sourceStatus !== 'invalid' && source.content.trim())

  const push = async (family: MaterialFamily, material: {
    sourceId: string
    revision: number
    text: string
    category: MaterialCandidate['category']
    provenance: MaterialCandidate['provenance']
    required: boolean
    staleLocator?: false
    knowledgeRank?: number
  }): Promise<MaterialCandidate | undefined> => {
    if (!material.text.trim()) return undefined
    const candidate: MaterialCandidate = {
      ref: {
        projectId: input.identity.projectId, epoch: input.identity.epoch,
        sourceId: material.sourceId, revision: material.revision,
        contentHash: await hashAuthorText(material.text),
      },
      category: material.category, provenance: material.provenance, required: material.required,
      text: material.text,
      ...(material.staleLocator === undefined ? {} : { staleLocator: material.staleLocator }),
      ...(material.knowledgeRank === undefined ? {} : { knowledgeRank: material.knowledgeRank }),
    }
    candidates.push(candidate)
    familyBySourceId.set(material.sourceId, family)
    return candidate
  }
  const recordDecisionOmission = async (input: {
    sourceId: string
    revision: number
    contentHash?: string
    text?: string
    reason: MaterialDecisionOmittedSource['reason']
    category: MaterialDecisionOmittedSource['category']
    required?: boolean
  }): Promise<void> => {
    decisionOmissions.push({
      sourceId: input.sourceId,
      revision: input.revision,
      contentHash: input.contentHash ?? await hashAuthorText(input.text ?? ''),
      reason: input.reason,
      category: input.category,
      required: input.required ?? false,
    })
  }

  const authorFacts = [...new Set(input.authorProjectFacts.map(value => value.trim()).filter(Boolean))]
  const required = promptLanguageText(
    writingLanguage,
    `【作者资料（保留原文；人物状态具有时点，不是永久约束）】\n${[...authorFacts, input.characterProfiles].filter(Boolean).join('\n\n') || '（无补充作者资料）'}\n\n【后续计划边界（只约束当前章，不是当前章任务）】\n以下保留作者后续计划原文，只用于防止本章提前执行。明确安排在后续章节的知情变化、物品转交、行动和完成状态不得前移；允许不改变这些时点的铺垫。\n${input.futurePlans}`,
    `[Author material (verbatim; character state is time-bound, not permanent)]\n${[...authorFacts, input.characterProfiles].filter(Boolean).join('\n\n') || '(no additional author material)'}\n\n[Future-plan boundary (constrains the current chapter; not a current-chapter task)]\nThe author's future plans are preserved verbatim below and only prevent premature execution in this chapter. Knowledge changes, item transfers, actions, and completed states explicitly assigned to later chapters must not be moved earlier; foreshadowing that does not change those timings is allowed.\n${input.futurePlans}`,
  )
  const sourced = promptLanguageText(
    writingLanguage,
    '【有来源的历史与候选】\n以下定稿原文只证明原文直接写明的内容；索引、摘要和 currentState 都不是作者事实。候选正文尚未确认，不得冒充定稿。',
    '[Sourced history and candidates]\nFinalized excerpts establish only their exact text; indexes, summaries, and currentState are not author facts. Candidate prose is unconfirmed and is not finalized history.',
  )
  const requiredCandidate = await push({ family: 'required', locatedEvidence: 0, passages: [] }, {
    sourceId: REQUIRED_SOURCE_ID, revision: 1, text: required,
    category: 'author', provenance: 'author', required: true,
  })

  const finalizedMaterial = (source: FinalizedMaterialSource, passages: readonly string[], isRequired: boolean) => ({
    sourceId: `finalized:${source.draftId}`,
    revision: source.draftId,
    text: promptLanguageText(
      writingLanguage,
      `【定稿原文 · 第${source.chapterNumber}章 · draft ${source.draftId}】\n${passages.join('\n\n')}`,
      `[Finalized manuscript · Chapter ${source.chapterNumber} · draft ${source.draftId}]\n${passages.join('\n\n')}`,
    ),
    category: 'finalized-history' as const,
    provenance: source.sourceStatus === 'legacy' ? 'legacy' as const : 'finalized' as const,
    required: isRequired,
    ...(source.sourceStatus === 'stale' ? { staleLocator: false as const } : {}),
  })

  for (const source of [...input.finalized].sort((left, right) => right.chapterNumber - left.chapterNumber)) {
    if (source.sourceStatus === 'invalid') {
      omissions.push({
        source: 'finalized',
        chapterNumber: source.chapterNumber,
        reason: 'source-invalid',
      })
      await recordDecisionOmission({
        sourceId: `finalized:${source.draftId}`,
        revision: source.draftId,
        text: source.content,
        reason: 'source-invalid',
        category: 'finalized-history',
      })
      continue
    }
    const extracted = finalizedPassages(source, input.relevanceTerms)
    const isRequired = source === predecessorSource
    const passages = isRequired ? [source.content] : extracted.passages
    const expectedEvidence = source.evidence.filter(value => value.trim()).length
    const hasUnlocatedEvidence = extracted.locatedEvidence < expectedEvidence
    if (hasUnlocatedEvidence) {
      omissions.push({
        source: 'finalized',
        chapterNumber: source.chapterNumber,
        reason: 'evidence-not-locatable',
      })
    }
    if (passages.length === 0) {
      await recordDecisionOmission({
        sourceId: `finalized:${source.draftId}`,
        revision: source.draftId,
        text: source.content,
        reason: hasUnlocatedEvidence ? 'evidence-not-locatable' : 'no-relevant-passage',
        category: 'finalized-history',
      })
      continue
    }
    const selected = await push({
      family: 'finalized',
      chapterNumber: source.chapterNumber,
      locatedEvidence: extracted.locatedEvidence,
      passages,
      source,
    }, finalizedMaterial(source, passages, isRequired))
    if (hasUnlocatedEvidence && selected) {
      await recordDecisionOmission({
        sourceId: selected.ref.sourceId,
        revision: selected.ref.revision,
        contentHash: selected.ref.contentHash,
        reason: 'evidence-not-locatable',
        category: selected.category,
      })
    }
  }

  let requiredPredecessorMaterial: MaterialCandidate | undefined
  for (const candidate of orderedCandidates) {
    const isRequired = candidate === requiredPredecessor
    const passages = candidatePassages(candidate, isRequired, input.relevanceTerms)
    if (passages.length === 0) {
      omissions.push({ source: 'candidate', chapterNumber: candidate.chapterNumber, reason: 'no-relevant-passage' })
      await recordDecisionOmission({
        sourceId: `candidate:${candidate.draftId}`,
        revision: candidate.version,
        text: candidate.content,
        reason: 'no-relevant-passage',
        category: 'finalized-history',
        required: isRequired,
      })
      continue
    }
    const material = await push({ family: 'candidate', chapterNumber: candidate.chapterNumber, locatedEvidence: 0, passages: [] }, {
      sourceId: `candidate:${candidate.draftId}`,
      revision: candidate.version,
      text: promptLanguageText(
        writingLanguage,
        `【未定稿候选 · 第${candidate.chapterNumber}章 · draft ${candidate.draftId} · v${candidate.version}】\n${passages.join('\n\n')}`,
        `[Unfinalized candidate · Chapter ${candidate.chapterNumber} · draft ${candidate.draftId} · v${candidate.version}]\n${passages.join('\n\n')}`,
      ),
      category: 'finalized-history',
      provenance: 'author',
      required: isRequired,
    })
    if (isRequired) requiredPredecessorMaterial = material
  }
  if (requiredPredecessor && !requiredPredecessorMaterial) {
    throw new ChapterMaterialCapacityError({
      decision: 'capacity-conflict',
      blockingSourceId: `candidate:${requiredPredecessor.draftId}`,
      blockingReason: 'invalid-source-ref',
      omissions: [],
      coverage: { required: 2, included: 0, complete: false },
    }, writingLanguage)
  }

  for (const [referenceIndex, reference] of input.references.entries()) {
    const candidate = await push({ family: 'reference', locatedEvidence: 0, passages: [] }, {
      sourceId: `reference:${referenceIndex}`,
      revision: 1,
      text: reference.rendered,
      category: 'reference',
      provenance: 'author',
      required: false,
      ...(reference.knowledgeRank === undefined ? {} : { knowledgeRank: reference.knowledgeRank }),
    })
    if (candidate) referenceCandidates.push({ candidate, reference })
    else {
      await recordDecisionOmission({
        sourceId: `reference:${referenceIndex}`,
        revision: 1,
        text: reference.rendered,
        reason: 'no-relevant-passage',
        category: 'reference',
      })
    }
  }

  const capacity = {
    maxInputUnits: MATERIAL_DECISION_MAX_INPUT_UNITS,
    methodVersion: MATERIAL_DECISION_UNIT_METHOD_VERSION,
  }
  const optionalMaterial = optionalMaterialRule(input.admission, input.nonMaterialUnits + new TextEncoder().encode(sourced).length
    + (candidates.length + omissions.length + 2) * RENDER_RESERVE_UNITS_PER_SOURCE)

  const select = () => {
    const choose = (dropped: Set<MaterialCandidate>) => selectChapterSources({
      current: input.identity,
      capacity,
      optionalMaterial,
      relevanceTerms: input.relevanceTerms,
      candidates: candidates.filter(item => !dropped.has(item)),
    })
    const covered = (selection: SourceSelection) => {
      const passages: string[] = []
      if (selection.decision === 'ready') for (const material of selection.included) {
        const family = familyBySourceId.get(material.ref.sourceId)
        if (family?.family === 'finalized') passages.push(...family.passages)
      }
      return new Set(referenceCandidates.filter(({ reference }) => reference.deduplicateAgainstFinalized
        && reference.text.length > 0 && passages.some(passage => passage.includes(reference.text))).map(({ candidate }) => candidate))
    }
    const droppedReferences = covered(choose(new Set()))
    let selection = choose(droppedReferences)
    while (droppedReferences.size > 0) {
      const stillCovered = covered(selection)
      const restored = [...droppedReferences].filter(candidate => !stillCovered.has(candidate))
      if (!restored.length) break
      for (const candidate of restored) droppedReferences.delete(candidate)
      selection = choose(droppedReferences)
    }
    return { droppedReferences, selection }
  }
  const { selection, droppedReferences } = select()
  for (const candidate of droppedReferences) {
    await recordDecisionOmission({
      sourceId: candidate.ref.sourceId,
      revision: candidate.ref.revision,
      contentHash: candidate.ref.contentHash,
      reason: 'deduplicated-against-finalized',
      category: candidate.category,
    })
  }
  if (selection.decision !== 'ready') {
    const omission = selection.omissions.find(item => (
      [requiredCandidate, requiredPredecessorMaterial].some(material => material
        && item.sourceId === material.ref.sourceId
        && item.revision === material.ref.revision
        && item.contentHash === material.ref.contentHash)
    ))
    if (omission) {
      throw new ChapterMaterialCapacityError({
        decision: 'capacity-conflict',
        blockingSourceId: omission.sourceId,
        blockingReason: omission.reason,
        omissions: selection.omissions,
        coverage: selection.coverage,
      }, writingLanguage)
    }
  }
  if (selection.decision !== 'ready') throw new ChapterMaterialCapacityError(selection, writingLanguage)

  const requiredBlock = requiredCandidate
    ? selection.included.find(item => item.ref.contentHash === requiredCandidate.ref.contentHash)?.text ?? ''
    : ''
  const sourcedBlocks = selection.included
    .filter(item => item.ref.sourceId !== REQUIRED_SOURCE_ID)
    .map(item => item.text)

  const selectedOmissions = selection.omissions
    .map(omission => describeSelectionOmission(omission, familyBySourceId))
    .filter((omission): omission is ChapterMaterialOmission => omission !== null)
  const allOmissions = [...omissions, ...selectedOmissions]
  const gap = allOmissions.length > 0
    ? promptLanguageText(
        writingLanguage,
        `【可选材料覆盖缺口】${allOmissions.map(item => `${item.source}${item.chapterNumber ? `#${item.chapterNumber}` : ''}:${item.reason}`).join('；')}`,
        `[Optional material coverage gaps] ${allOmissions.map(item => `${item.source}${item.chapterNumber ? `#${item.chapterNumber}` : ''}:${item.reason}`).join('; ')}`,
      )
    : ''

  const consumedFinalizedSources: FinalizedMaterialSource[] = []
  let includedFinalizedFacts = 0
  for (const material of selection.included) {
    const family = familyBySourceId.get(material.ref.sourceId)
    if (family?.family !== 'finalized' || !family.source) continue
    consumedFinalizedSources.push(family.source)
    includedFinalizedFacts += family.locatedEvidence
  }

  return {
    selection,
    decision: buildMaterialDecisionReceipt(selection, capacity, decisionOmissions, admissionBudget(input.admission)),
    text: [requiredBlock, sourced, ...sourcedBlocks, gap].filter(Boolean).join('\n\n'),
    previousEnding: requiredPredecessor
      ? previousChapterEnding(requiredPredecessor.content)
      : previousChapterEnding(input.finalized.find(source => source.includeEnding)?.content ?? ''),
    includedFinalizedFacts,
    consumedFinalizedSources,
    omissions: allOmissions,
  }
}

function describeSelectionOmission(
  omission: SourceOmission,
  familyBySourceId: ReadonlyMap<string, MaterialFamily>,
): ChapterMaterialOmission | null {
  const family = familyBySourceId.get(omission.sourceId)
  if (!family || family.family === 'required') return null
  return {
    source: family.family,
    ...(family.chapterNumber === undefined ? {} : { chapterNumber: family.chapterNumber }),
    reason: SELECTION_OMISSION_REASON[omission.reason],
  }
}
