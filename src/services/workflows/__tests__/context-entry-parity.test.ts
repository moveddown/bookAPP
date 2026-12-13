import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { freezeChapterGoals } from '../../../shared/chapter-goal-review'
import type { ReviewRevisionMaterials } from '../../../shared/review-revision-generation'
import { MATERIAL_DECISION_MAX_INPUT_UNITS, materialBudgetFrom, type MaterialAdmission } from '../../../shared/generation-owner-contract'
import {
  ChapterMaterialCapacityError,
  assembleChapterMaterials,
  selectReviewRevisionMaterials,
  type FinalizedMaterialSource,
  type SelectedCandidateDraft,
} from '../chapter-materials'
import { reviewHistoryMaterials } from '../commands/review-chapter.command'
import { refineHistoryMaterials } from '../commands/refine-draft.command'

const ADMISSION = { admission: { kind: 'budget', budget: materialBudgetFrom({ contextWindowTokens: 6_000, contextWindowSource: 'manual', reservedOutputTokens: 0, safetyMarginTokens: 0 }) } as MaterialAdmission, nonMaterialUnits: 0 }
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

const finalized = (chapterNumber: number, content: string,
  over: Partial<FinalizedMaterialSource> = {}): FinalizedMaterialSource => ({
  chapterNumber, draftId: chapterNumber, title: `第${chapterNumber}章`, content, evidence: [], ...over,
})

function baseline() {
  return {
    identity: { projectId: '项目', epoch: '会话' },
    writingLanguage: 'zh-CN' as const,
    authorProjectFacts: ['作者设定甲', '作者设定乙'],
    characterProfiles: '主角：林岚',
    futurePlans: '第三章：北塔揭晓',
    references: [{ text: '参考材料', rendered: '【参考】参考材料' }],
    finalized: [
      finalized(1, '第一章正文。\n\n林岚抵达海港。\n\n她看见灯塔。', { includeEnding: true }),
      finalized(2, '第二章正文。\n\n林岚离开海港。'),
    ],
    candidates: [{ chapterNumber: 3, draftId: 30, version: 1, content: '第三章草稿。\n\n她走向北塔。' }] as SelectedCandidateDraft[],
    relevanceTerms: ['海港', '北塔'],
    ...ADMISSION,
  }
}

describe('S10B write-path characterization (the composed prompt must not change)', () => {
  it('composes the same bundle for the baseline input', async () => {
    const bundle = await assembleChapterMaterials(baseline())
    expect(bundle.previousEnding).toBe('第三章草稿。\n\n她走向北塔。')
    expect(bundle.omissions).toEqual([])
    expect(bundle.consumedFinalizedSources.map(source => source.draftId)).toEqual([1])
    expect(sha(bundle.text)).toBe('b5e96e08e0ca6887b8056d84bc69a9152c27e0369200c36ecf382eae7c141b3e')
  })

  it('fails explicitly when required author material alone exceeds the capacity', async () => {
    const input = { ...baseline(), characterProfiles: '主'.repeat(Math.ceil(MATERIAL_DECISION_MAX_INPUT_UNITS / 3)), relevanceTerms: [] }
    const error = await assembleChapterMaterials(input).catch(reason => reason)
    expect(error).toBeInstanceOf(ChapterMaterialCapacityError)
    expect((error as ChapterMaterialCapacityError).code).toBe('CHAPTER_MATERIAL_CAPACITY_CONFLICT')
    expect((error as ChapterMaterialCapacityError).decision).toMatchObject({
      decision: 'capacity-conflict',
      blockingSourceId: 'author:required',
      blockingReason: 'budget',
    })
  })

  it('lets optional material compete for the budget while required material survives', async () => {
    const input = { ...baseline(), references: [{ text: '参', rendered: '参'.repeat(7_000) }] }
    const bundle = await assembleChapterMaterials(input)
    expect(bundle.omissions).toEqual([{ source: 'reference', reason: 'budget' }])
    expect(bundle.text).not.toContain('参'.repeat(7_000))
    expect(bundle.text).toContain('主角：林岚')
    expect(sha(bundle.text)).toBe('d1e119aa20fb63581a355af0df7d1107171d10c963d9facc248dbe5a7d3a4fb6')
  })

  it('reports an unlocatable evidence index and still recovers nearby prose', async () => {
    const input = { ...baseline(), finalized: [finalized(1, '第一章正文。\n\n林岚抵达海港。', { evidence: ['不存在的引文'] })] }
    const bundle = await assembleChapterMaterials(input)
    expect(bundle.omissions).toEqual([{ source: 'finalized', chapterNumber: 1, reason: 'evidence-not-locatable' }])
    expect(bundle.text).toContain('林岚抵达海港')
  })

  it('reports an invalid finalized source without rendering it', async () => {
    const input = { ...baseline(), finalized: [finalized(1, '第一章正文。', { sourceStatus: 'invalid' })], candidates: [] }
    const bundle = await assembleChapterMaterials(input)
    expect(bundle.omissions).toEqual([{ source: 'finalized', chapterNumber: 1, reason: 'source-invalid' }])
  })
})

describe('S10B-1b single authority', () => {
  it('composes the prompt from the contract included list, in the contract order', async () => {
    const bundle = await assembleChapterMaterials(baseline())
    const { selection } = bundle
    if (selection.decision !== 'ready') throw new Error('unreachable')
    expect(selection.included.map(item => item.ref.sourceId))
      .toEqual(['author:required', 'candidate:30', 'finalized:1', 'reference:0'])
    for (const item of selection.included) expect(bundle.text).toContain(item.text)
    const candidateBlock = bundle.text.indexOf('【未定稿候选 · 第3章 · draft 30 · v1】')
    const finalizedBlock = bundle.text.indexOf('【定稿原文 · 第1章 · draft 1】')
    expect(candidateBlock).toBeGreaterThanOrEqual(0)
    expect(finalizedBlock).toBeGreaterThan(candidateBlock)
  })

  it('keeps the reference-family substring rule on top of the contract dedup', async () => {
    const input = { ...baseline(), references: [{ text: '她看见灯塔。', rendered: '【重复】她看见灯塔。', deduplicateAgainstFinalized: true }] }
    const bundle = await assembleChapterMaterials(input)
    if (bundle.selection.decision !== 'ready') throw new Error('unreachable')
    expect(bundle.selection.included.map(item => item.ref.sourceId)).not.toContain('reference:0')
    expect(bundle.text).not.toContain('【重复】她看见灯塔。')
    expect(bundle.omissions).toEqual([])
  })
})

const PARITY_IDENTITY = { projectId: '项目', epoch: '会话' }
const SOURCE_CHAPTER = 5
const REQUIRED_FITS = '必需的短材料'
const OPTIONAL_SENTINEL = '可选材料标记'

interface AdmissionOutcome {
  readonly visibleText: string
  readonly omissionReasons: readonly string[]
  readonly failure: { code: string; decision: string } | null
}

function admissionOutcomeFrom(error: unknown): AdmissionOutcome {
  if (!(error instanceof ChapterMaterialCapacityError)) throw error
  return { visibleText: '', omissionReasons: error.decision.omissions.map(omission => omission.reason),
    failure: { code: error.code, decision: error.decision.decision } }
}

function frozenHistoryItem(chapterNumber: number, content: string): ReviewRevisionMaterials['history'][number] {
  return { draftId: chapterNumber, chapterNumber, chapterTitle: `第${chapterNumber}章`, content,
    identity: { projectId: PARITY_IDENTITY.projectId, sourceId: `finalized:${chapterNumber}`, revision: chapterNumber,
      contentHash: sha(content), provenance: 'finalized' } }
}

function frozenHistory(required: string, optional: readonly string[]): ReviewRevisionMaterials {
  return {
    operation: 'review-chapter',
    source: { id: 1, chapterNumber: SOURCE_CHAPTER, version: 1, status: 'draft', content: '待审正文。' },
    sourceHash: sha('待审正文。'), config: {} as ReviewRevisionMaterials['config'],
    writingLanguage: 'zh-CN', uiLocale: 'zh-CN', authorInputs: [], characterStates: '', worldbuilding: '',
    history: [frozenHistoryItem(SOURCE_CHAPTER - 1, required),
      ...optional.map((content, index) => frozenHistoryItem(SOURCE_CHAPTER - 2 - index, content))],
    blueprints: [], frozenGoals: freezeChapterGoals(SOURCE_CHAPTER, null), preflightFindings: [],
  }
}

function runFrozenEntry(kind: 'review' | 'refine', required: string, optional: readonly string[]): AdmissionOutcome {
  const frozen = frozenHistory(required, optional)
  const materials = kind === 'review'
    ? reviewHistoryMaterials(frozen, PARITY_IDENTITY)
    : refineHistoryMaterials(frozen, PARITY_IDENTITY)
  try {
    const admission = selectReviewRevisionMaterials({ ...ADMISSION, current: PARITY_IDENTITY, writingLanguage: 'zh-CN',
      materials, relevanceTerms: [] })
    return { visibleText: admission.admitted.map(material => material.text).join('\n\n'),
      omissionReasons: admission.selection.omissions.map(omission => omission.reason), failure: null }
  } catch (error) { return admissionOutcomeFrom(error) }
}

interface EntryPoint {
  readonly name: string
  run(required: string, optional: readonly string[]): Promise<AdmissionOutcome> | AdmissionOutcome
}

const ENTRY_POINTS: readonly EntryPoint[] = [
  {
    name: '写稿 generate-draft',
    async run(required, optional) {
      try {
        const bundle = await assembleChapterMaterials({
          ...ADMISSION, identity: PARITY_IDENTITY, writingLanguage: 'zh-CN',
          authorProjectFacts: [required], characterProfiles: '', futurePlans: '',
          references: optional.map(text => ({ text, rendered: text })),
          finalized: [], candidates: [], relevanceTerms: [],
        })
        return { visibleText: bundle.text, omissionReasons: bundle.omissions.map(omission => omission.reason), failure: null }
      } catch (error) { return admissionOutcomeFrom(error) }
    },
  },
  { name: '审稿 review-chapter', run: (required, optional) => runFrozenEntry('review', required, optional) },
  { name: '修稿 refine-draft', run: (required, optional) => runFrozenEntry('refine', required, optional) },
]

describe('S10B-2 写/审/修共享同一套准入语义', () => {
  it.each(ENTRY_POINTS)('$name 保留自己的容量职责且不静默丢弃必需材料', async ({ name, run }) => {
    const required = '长'.repeat(name === '写稿 generate-draft'
      ? Math.ceil(MATERIAL_DECISION_MAX_INPUT_UNITS / 3) : 9_000)
    const outcome = await run(required, [])
    if (name === '写稿 generate-draft') {
      expect(outcome.failure).toEqual({ code: 'CHAPTER_MATERIAL_CAPACITY_CONFLICT', decision: 'capacity-conflict' })
      expect(outcome.visibleText).toBe('')
    } else {
      expect(outcome.failure).toBeNull()
      expect(outcome.visibleText).toContain(required)
    }
  })

  it.each(ENTRY_POINTS)('$name 整体省略超预算的可选材料，绝不截断', async ({ run }) => {
    const outcome = await run(REQUIRED_FITS, [`${OPTIONAL_SENTINEL}${'可选'.repeat(7_000)}`])
    expect(outcome.failure).toBeNull()
    expect(outcome.omissionReasons).toEqual(['budget'])
    expect(outcome.visibleText).toContain(REQUIRED_FITS)
    expect(outcome.visibleText).not.toContain(OPTIONAL_SENTINEL)
  })

  it.each(ENTRY_POINTS)('$name 对同一份不可变内容只纳入一次', async ({ run }) => {
    const duplicate = '同一份不可变内容'
    const outcome = await run(REQUIRED_FITS, [duplicate, duplicate])
    expect(outcome.failure).toBeNull()
    expect(outcome.omissionReasons).toEqual(['duplicate-content'])
    expect(outcome.visibleText.match(new RegExp(duplicate, 'gu'))).toHaveLength(1)
  })

  it('审稿与修稿不洗白未知来源，且同一项目的材料不再按会话租约被拒', () => {
    const optionalOmissions = (kind: 'review' | 'refine', over: Partial<{ provenance: 'unknown'; epoch: string }>) => {
      const frozen = frozenHistory(REQUIRED_FITS, ['可选的另一份定稿'])
      const materials = (kind === 'review' ? reviewHistoryMaterials : refineHistoryMaterials)(frozen, PARITY_IDENTITY)
        .map(material => (material.required ? material : { ...material, identity: { ...material.identity, ...over } }))
      return selectReviewRevisionMaterials({ current: PARITY_IDENTITY, writingLanguage: 'zh-CN', materials, relevanceTerms: [], ...ADMISSION })
        .selection.omissions.filter(omission => !omission.required).map(omission => omission.reason)
    }
    expect(optionalOmissions('review', { provenance: 'unknown' })).toEqual(['unknown-provenance'])
    expect(optionalOmissions('refine', { provenance: 'unknown' })).toEqual(['unknown-provenance'])
    expect(optionalOmissions('review', { epoch: '别的会话' })).toEqual([])
    expect(optionalOmissions('refine', { epoch: '别的会话' })).toEqual([])
  })
})
