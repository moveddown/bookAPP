import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { selectChapterSources, type MaterialCandidate } from '../source-selection'
import type { SourceRef } from '../../../shared/source-ref'

const CATEGORIES = ['author', 'finalized-history', 'future-plan', 'derived-locator', 'reference'] as const
const PROVENANCES = ['author', 'finalized', 'generated', 'derived', 'legacy', 'unknown'] as const
const current = { projectId: '项目', epoch: '会话' }

const text = fc.string({ minLength: 1, maxLength: 8 }).map(value => value.replace(/\s/gu, '')).filter(value => value.length > 0)
const spec = fc.record({
  category: fc.constantFrom(...CATEGORIES),
  provenance: fc.constantFrom(...PROVENANCES),
  required: fc.boolean(),
  text,
  hashSeed: fc.integer({ min: 0, max: 3 }),
  locatorOnly: fc.boolean(),
  staleLocator: fc.boolean(),
  plotTree: fc.boolean(),
  idSeed: fc.integer({ min: 0, max: 2 }),
  revision: fc.integer({ min: 0, max: 2 }),
  recovered: fc.array(text, { maxLength: 2 }),
})
const environment = fc.record({
  specs: fc.array(spec, { maxLength: 6 }),
  maxInputUnits: fc.integer({ min: 0, max: 40 }),
})

const unitOf = (text: string) => new TextEncoder().encode(text).length

function build(specs: readonly (typeof spec extends fc.Arbitrary<infer T> ? T : never)[], prefix: string) {
  const candidates: MaterialCandidate[] = specs.map((entry, index) => {
    const ref: SourceRef = { ...current, sourceId: `${entry.plotTree ? 'plot-tree:' : ''}${prefix}:${entry.idSeed}`,
      revision: entry.revision, contentHash: String(entry.hashSeed).repeat(64).slice(0, 64) }
    return { ref, category: entry.category, provenance: entry.provenance, required: entry.required,
      text: `${entry.text}@${index}`, locatorOnly: entry.locatorOnly, staleLocator: entry.staleLocator,
      ...(entry.recovered.length ? { recoveredProse: entry.recovered.map((item, at) => `${item}@${index}:${at}`) } : {}) }
  })
  return candidates
}

describe('S10A selection properties', () => {
  it('keeps decision and required coverage consistent in both directions', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const candidates = build(specs, 's')
      const required = candidates.filter(item => item.required)
      const requiredIds = new Set(required.map(item => item.ref.sourceId))
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates })

      expect(result.coverage.complete).toBe(result.decision === 'ready')
      expect(result.coverage.included).toBeLessThanOrEqual(result.coverage.required)

      if (result.decision === 'ready') {
        for (const candidate of required) {
          expect(result.included.some(item => item.ref.contentHash === candidate.ref.contentHash)).toBe(true)
        }
      } else {
        if (result.decision === 'split-required') {
          expect(result.remainingRequired.length).toBeGreaterThan(0)
          for (const id of result.remainingRequired) expect(requiredIds.has(id)).toBe(true)
        } else {
          expect(result.blockingSourceId.length).toBeGreaterThan(0)
        }
      }
    }), { numRuns: 400 })
  })

  it('never turns an unusable source into material', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const candidates = build(specs, 's')
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates })
      const omitted = new Map<string, Set<string>>()
      for (const omission of result.omissions) {
        const reasons = omitted.get(omission.sourceId) ?? new Set<string>()
        reasons.add(omission.reason)
        omitted.set(omission.sourceId, reasons)
      }
      const includedTexts = new Set(result.decision === 'ready' ? result.included.map(item => item.text) : [])

      for (const candidate of candidates) {
        const reasons = omitted.get(candidate.ref.sourceId)
        if (candidate.ref.sourceId.includes('plot-tree:')) {
          expect(reasons?.has('plot-tree-not-manuscript')).toBe(true)
        } else if (candidate.provenance === 'unknown') {
          expect(reasons?.has('unknown-provenance')).toBe(true)
        }
        if (candidate.locatorOnly && !candidate.staleLocator) expect(includedTexts.has(candidate.text)).toBe(false)
        if (candidate.staleLocator) expect(includedTexts.has(candidate.text)).toBe(false)
      }
    }), { numRuns: 400 })
  })

  it('never exceeds the declared capacity', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates: build(specs, 's') })
      if (result.decision !== 'ready') return
      const total = result.included.reduce((sum, item) => sum + unitOf(item.text), 0)
      expect(total).toBeLessThanOrEqual(maxInputUnits)
    }), { numRuns: 400 })
  })

  it('is deterministic under input permutation', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const candidates = build(specs, 's')
      const input = { current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' }, relevanceTerms: [] as string[] }
      const forward = selectChapterSources({ ...input, candidates })
      const backward = selectChapterSources({ ...input, candidates: [...candidates].reverse() })
      expect(JSON.stringify(backward)).toBe(JSON.stringify(forward))
    }), { numRuns: 400 })
  })

  it('never lets two different sources with the same content both contribute', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates: build(specs, 's') })
      if (result.decision !== 'ready') return
      const owners = new Map<string, Set<string>>()
      for (const item of result.included) {
        const ids = owners.get(item.ref.contentHash) ?? new Set<string>()
        ids.add(item.ref.sourceId)
        owners.set(item.ref.contentHash, ids)
      }
      for (const ids of owners.values()) expect(ids.size).toBe(1)
    }), { numRuns: 400 })
  })

  it('reports the decisions in a closed set and keeps coverage consistent', () => {
    fc.assert(fc.property(environment, ({ specs, maxInputUnits }) => {
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates: build(specs, 's') })
      expect(['ready', 'split-required', 'capacity-conflict']).toContain(result.decision)
      expect(result.coverage.included).toBeLessThanOrEqual(result.coverage.required)
      expect(result.coverage.complete).toBe(result.coverage.included === result.coverage.required)
    }), { numRuns: 400 })
  })
})

describe('S10A obstruction labelling', () => {
  const candidate = (sourceId: string, seed: string, value: Partial<MaterialCandidate> & { text: string }): MaterialCandidate => ({
    ref: { ...current, sourceId, revision: 1, contentHash: seed.repeat(64).slice(0, 64) },
    category: 'author', provenance: 'author', required: true, ...value,
  })

  it('never labels a stale locator that has recovered prose as an unusable source', () => {
    fc.assert(fc.property(fc.record({
      proseUnits: fc.integer({ min: 1, max: 6 }),
      plainUnits: fc.integer({ min: 1, max: 6 }),
      maxInputUnits: fc.integer({ min: 0, max: 24 }),
    }), ({ proseUnits, plainUnits, maxInputUnits }) => {
      const stale = candidate('stale', 's', { category: 'derived-locator', provenance: 'derived',
        staleLocator: true, text: '旧摘要陈述', recoveredProse: ['回读原文'.repeat(proseUnits)] })
      const plain = candidate('plain', 'p', { text: '丙'.repeat(plainUnits) })
      const result = selectChapterSources({ current, capacity: { maxInputUnits, methodVersion: 'utf8-bytes-v1' },
        relevanceTerms: [], candidates: [stale, plain] })

      if (result.decision !== 'capacity-conflict') return
      if (result.blockingSourceId === 'stale') expect(result.blockingReason).toBe('budget')
    }), { numRuns: 300 })
  })
})
