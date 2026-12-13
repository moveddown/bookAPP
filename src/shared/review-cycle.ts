import { isContentHash, type SourceRef } from './source-ref'
import { parseChapterGoalReview } from './chapter-goal-review'
import type { HumanConfirmedReviewSnapshot } from './human-confirmed-review'
import { extractSingleCompleteJsonObject } from './character-proposal-parser'
import type { ReviewReportVersion } from './review-generation-report'

export type ReviewFindingStatus = 'unverified' | 'unresolved' | 'unknown' | 'resolved' | 'author-waived'
export interface ReviewFinding {
  findingId: string; source: SourceRef; excerptHash: string; occurrence: number
  category: string; targetId: string; kind: 'objective' | 'literary'; status: ReviewFindingStatus
}
export interface ReviewCycle {
  cycleId: string; rootActionId: string; sourceHash: string; findingSetHash: string
  revisionStatus: 'not-generated' | 'generated' | 'merge-committed'
  mergedHash?: string; recheckCount: 0 | 1
}
export interface ReviewCycleFindingProjection {
  findingId: string
  reviewItemIndex: number | null
  category: string
  kind: 'objective' | 'literary'
  status: ReviewFindingStatus
  targetId?: string
}
export interface ReviewCycleProjection {
  cycleId: string
  reviewId: number
  revisionStatus: 'not-generated' | 'generated' | 'merge-committed'
  mergedHash?: string
  recheckCount: 0 | 1
  recheckDisposition?: 'required' | 'not-required' | 'completed'
  restoredHistory?: true
  findings: ReviewCycleFindingProjection[]
}

export interface ReviewCycleRecheckFinding {
  findingId: string
  targetId: string
  category: string
  kind: 'objective' | 'literary'
  problem: string
  expected?: string
  sourceSpan?: { start: number; end: number; unit: 'utf16-code-unit' }
  occurrence?: number
  sourceExcerpt?: string
  mustShow?: true
}

const RECHECK_CONTRACTS = {
  1: { authorVerifiesResolved: false, resolvedAvoidMayOmitQuote: false },
  2: { authorVerifiesResolved: true, resolvedAvoidMayOmitQuote: false },
  3: { authorVerifiesResolved: true, resolvedAvoidMayOmitQuote: true },
} as const
export type ReviewCycleRecheckVersion = keyof typeof RECHECK_CONTRACTS
export const isReviewCycleRecheckVersion = (value: unknown): value is ReviewCycleRecheckVersion =>
  typeof value === 'number' && Object.hasOwn(RECHECK_CONTRACTS, value)
export const recheckAuthorVerifiesResolved = (version: ReviewCycleRecheckVersion): boolean =>
  RECHECK_CONTRACTS[version].authorVerifiesResolved
export const recheckResolvedAvoidMayOmitQuote = (version: ReviewCycleRecheckVersion): boolean =>
  RECHECK_CONTRACTS[version].resolvedAvoidMayOmitQuote
const AVOID_TARGET = /^ch\d+:avoid:\d+$/u

export interface ReviewCycleRecheckContext {
  version: ReviewCycleRecheckVersion
  cycleId: string
  comparisonVersion: number
  mergedHash: string
  findingSetHash: string
  sourceContent?: string
  findings: readonly ReviewCycleRecheckFinding[]
}

export interface ReviewCycleRecheckModelItem {
  findingId: string
  targetId: string
  resolved: boolean
  evidenceQuote: string
  reason: string
}

export interface ReviewCycleRecheckDecision {
  findingId: string
  targetId: string
  status: 'resolved' | 'unresolved' | 'unknown'
  reviewItemIndex: number
  resolved?: boolean
}

export interface ReviewCycleRecheckReport {
  summary: string
  items: Array<Record<string, unknown>>
  decisions: ReviewCycleRecheckDecision[]
  validModelOutput: boolean
}
export function isNoopRevision(before: string, after: string): boolean {
  const visible = (value: string): string => value.replace(/[\p{White_Space}\p{Cf}]/gu, '')
  return visible(before) === visible(after)
}

export function unshownMustShowRecheckFindings(rawReport: unknown, snapshot: HumanConfirmedReviewSnapshot | null,
  rows: readonly { findingId: string; kind: string; status: string; targetId: string | null;
    problemText: string; expectedText: string | null }[]): ReviewCycleRecheckFinding[] {
  if (!rawReport || typeof rawReport !== 'object' || Array.isArray(rawReport) || !snapshot) return []
  const report = rawReport as { goalReview?: unknown; items?: unknown }
  const goals = parseChapterGoalReview(report.goalReview)
  if (!goals || !Array.isArray(report.items)) return []
  const reportItems = report.items as unknown[]
  return goals.items.flatMap(goal => {
    if (!/^ch\d+:mustShow:\d+$/u.test(goal.id) || goal.status !== 'unknown' || goal.evidence.length) return []
    const projections = reportItems.filter((item): item is { goalId: string; category: string; description: string } =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item) && (item as { goalId?: unknown }).goalId === goal.id))
    const choices = snapshot.items.filter(item => item.goalId === goal.id && item.origin === 'ai'
      && item.decision === 'apply' && item.findingId)
    if (projections.length !== 1 || choices.length !== 1) return []
    const projection = projections[0]!
    const choice = choices[0]!
    const matches = rows.filter(row => row.findingId === choice.findingId && row.kind === 'objective'
      && row.status === 'unverified' && row.targetId === null
      && row.expectedText === `${goal.text}\n${goal.description}` && row.problemText === projection.description)
    return matches.length === 1 && matches[0]!.findingId === choice.findingId ? [{ findingId: choice.findingId!, targetId: goal.id,
      category: projection.category, kind: 'objective' as const, problem: projection.description,
      expected: `${goal.text}\n${goal.description}`, mustShow: true as const }] : []
  })
}

function countOccurrences(text: string, excerpt: string): number {
  if (!excerpt) return 0
  let count = 0
  for (let offset = 0; offset <= text.length;) {
    const found = text.indexOf(excerpt, offset)
    if (found < 0) break
    count += 1
    offset = found + Math.max(1, excerpt.length)
  }
  return count
}

const objectiveText = (value: string): string => value.replace(/[^\p{L}\p{N}]/gu, '')

export function classifyFindingEvidenceChange(source: string, merged: string,
  finding: ReviewCycleRecheckFinding): 'changed' | 'unchanged' | 'ambiguous' {
  if (finding.mustShow) return objectiveText(source) === objectiveText(merged) ? 'unchanged' : 'changed'
  const span = finding.sourceSpan
  const occurrence = finding.occurrence
  if (!span || span.unit !== 'utf16-code-unit' || !Number.isSafeInteger(span.start) || span.start < 0
    || !Number.isSafeInteger(span.end) || span.end <= span.start || span.end > source.length
    || !Number.isSafeInteger(occurrence) || occurrence === undefined || occurrence < 1) return 'ambiguous'
  const excerpt = source.slice(span.start, span.end)
  if (!excerpt || countOccurrences(source, excerpt) < occurrence) return 'ambiguous'
  if (isNoopRevision(source, merged)) return 'unchanged'
  if (finding.kind === 'objective') {
    const objectiveExcerpt = objectiveText(excerpt)
    return objectiveExcerpt && objectiveText(merged).includes(objectiveExcerpt) ? 'unchanged' : 'changed'
  }
  return merged.includes(excerpt) ? 'unchanged' : 'changed'
}

function parseRecheckItems(content: string, reportVersion: ReviewReportVersion,
  { version, findings }: Pick<ReviewCycleRecheckContext, 'version' | 'findings'>): { summary: string; items: ReviewCycleRecheckModelItem[] } | null {
  try {
    const trimmed = content.trim()
    const fenced = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed)
    const parsed = JSON.parse(reportVersion === 1 ? fenced?.[1]?.trim() ?? trimmed
      : extractSingleCompleteJsonObject(content, true)) as Record<string, unknown>
    if (!parsed || Array.isArray(parsed) || Object.keys(parsed).some(key => !['summary', 'items'].includes(key))
      || typeof parsed.summary !== 'string' || !parsed.summary.trim() || !Array.isArray(parsed.items)) return null
    const avoidTargets = new Map(findings.filter(finding => AVOID_TARGET.test(finding.targetId))
      .map(finding => [finding.findingId, finding.targetId]))
    const items: ReviewCycleRecheckModelItem[] = []
    for (const item of parsed.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const row = item as Record<string, unknown>
      if (Object.keys(row).some(key => !['findingId', 'targetId', 'resolved', 'evidenceQuote', 'reason'].includes(key))
        || typeof row.findingId !== 'string' || !row.findingId.trim()
        || typeof row.targetId !== 'string' || !row.targetId.trim()
        || typeof row.resolved !== 'boolean' || typeof row.evidenceQuote !== 'string'
        || !row.evidenceQuote.trim() && !(recheckResolvedAvoidMayOmitQuote(version) && row.resolved
          && avoidTargets.get(row.findingId) === row.targetId)
        || typeof row.reason !== 'string' || !row.reason.trim()) return null
      items.push({ findingId: row.findingId, targetId: row.targetId, resolved: row.resolved,
        evidenceQuote: row.evidenceQuote.trim() ? row.evidenceQuote : '', reason: row.reason })
    }
    return { summary: parsed.summary.trim(), items }
  } catch { return null }
}

export function recheckCommitPolicy(context: ReviewCycleRecheckContext): ReviewCycleRecheckContext {
  return { ...context, version: 3 }
}

export function buildReviewCycleRecheckReport(content: string, merged: string,
  context: ReviewCycleRecheckContext, uiLocale: 'zh-CN' | 'en-US', reportVersion: ReviewReportVersion = 2): ReviewCycleRecheckReport {
  const parsed = parseRecheckItems(content, reportVersion, context)
  const counts = new Map<string, number>()
  for (const item of parsed?.items ?? []) counts.set(item.findingId, (counts.get(item.findingId) ?? 0) + 1)
  const items: Array<Record<string, unknown>> = []
  const decisions: ReviewCycleRecheckDecision[] = []
  for (const finding of context.findings) {
    const candidate = counts.get(finding.findingId) === 1
      ? parsed?.items.find(item => item.findingId === finding.findingId) : undefined
    const evidenceCount = candidate ? countOccurrences(merged, candidate.evidenceQuote) : 0
    const valid = candidate?.targetId === finding.targetId && evidenceCount === 1
      && (!finding.mustShow || typeof context.sourceContent === 'string'
        && !objectiveText(context.sourceContent).includes(objectiveText(candidate.evidenceQuote)))
    const reviewItemIndex = items.length
    if (candidate?.targetId === finding.targetId && !candidate.evidenceQuote) {
      items.push({ category: finding.category, severity: 'unknown', findingId: finding.findingId,
        targetId: finding.targetId, description: uiLocale === 'en-US'
          ? `The model reports the content was removed and cites no text; author verification is still required. ${candidate.reason}`
          : `模型判断违规内容已删去，没有可引用的原文，是否解决仍需作者核实。${candidate.reason}`, resolved: false })
      decisions.push({ findingId: finding.findingId, targetId: finding.targetId, status: 'unknown', reviewItemIndex })
      continue
    }
    if (!valid || !candidate) {
      items.push({ category: finding.category, severity: 'unknown', findingId: finding.findingId,
        targetId: finding.targetId, description: uiLocale === 'en-US'
          ? 'The recheck did not provide unique, verifiable evidence.' : '复核未提供唯一且可验证的新证据。' })
      decisions.push({ findingId: finding.findingId, targetId: finding.targetId, status: 'unknown', reviewItemIndex })
      continue
    }
    if (recheckAuthorVerifiesResolved(context.version) && candidate.resolved) {
      items.push({ category: finding.category, severity: 'unknown', findingId: finding.findingId,
        targetId: finding.targetId, description: uiLocale === 'en-US'
          ? `The model supplied anchored evidence, but semantic resolution still requires author verification. ${candidate.reason}`
          : `模型提供了可定位的新证据，但是否实质解决仍需作者核实。${candidate.reason}`,
        quote: candidate.evidenceQuote, resolved: false })
      decisions.push({ findingId: finding.findingId, targetId: finding.targetId, status: 'unknown', reviewItemIndex })
      continue
    }
    items.push({ category: finding.category, severity: candidate.resolved ? 'pass' : 'warning',
      findingId: finding.findingId, targetId: finding.targetId, description: candidate.reason,
      quote: candidate.evidenceQuote, resolved: candidate.resolved })
    decisions.push({ findingId: finding.findingId, targetId: finding.targetId,
      status: candidate.resolved ? 'resolved' : 'unresolved', reviewItemIndex, resolved: candidate.resolved })
  }
  return { summary: parsed?.summary.trim() || (uiLocale === 'en-US'
    ? 'The recheck output was invalid; affected findings remain unknown.' : '复核输出无效；受影响项目保持待核实。'),
    items, decisions, validModelOutput: Boolean(parsed) }
}
export function findingAnchorKey(finding: ReviewFinding): string {
  const span = finding.source.span
  if (!isContentHash(finding.source.contentHash) || !isContentHash(finding.excerptHash) || !finding.source.span
    || !span || span.unit !== 'utf16-code-unit' || !Number.isSafeInteger(span.start) || span.start < 0
    || !Number.isSafeInteger(span.end) || span.end <= span.start
    || !finding.source.projectId || !finding.source.epoch || !finding.source.sourceId
    || !Number.isSafeInteger(finding.source.revision) || finding.source.revision < 0
    || !Number.isSafeInteger(finding.occurrence) || finding.occurrence < 1 || !finding.category || !finding.targetId) throw new Error('UNVERIFIED_FINDING')
  return JSON.stringify([finding.source.contentHash, finding.source.span, finding.occurrence, finding.excerptHash, finding.category, finding.targetId])
}
export function decideFindingStatus(input: {
  uniqueAnchor: boolean; relevantHunkChanged: boolean; noop: boolean
  authorWaived: boolean; mergedHash: string; findingSetHash: string
  recheck?: { mergedHash: string; findingSetHash: string; newEvidenceHash: string; targetId: string; resolved: boolean }
  targetId: string
}): ReviewFindingStatus {
  if (!isContentHash(input.mergedHash) || !isContentHash(input.findingSetHash) || !input.targetId.trim()) return 'unknown'
  if (input.authorWaived) return 'author-waived'
  if (!input.uniqueAnchor) return 'unverified'
  if (input.noop || !input.relevantHunkChanged) return 'unresolved'
  const check = input.recheck
  if (!check || !isContentHash(check.newEvidenceHash) || check.mergedHash !== input.mergedHash
    || check.findingSetHash !== input.findingSetHash || check.targetId !== input.targetId) return 'unknown'
  return check.resolved ? 'resolved' : 'unresolved'
}
export function assertSingleRecheck(cycle: ReviewCycle): void {
  if (cycle.recheckCount !== 0 || cycle.revisionStatus !== 'merge-committed' || !cycle.mergedHash || !isContentHash(cycle.mergedHash)) throw new Error('RECHECK_NOT_ALLOWED')
}
