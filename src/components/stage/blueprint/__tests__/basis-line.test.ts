import { describe, expect, it } from 'vitest'
import { selectCopy } from '../../../../i18n/core'
import type { ContinuityCheckNode } from '../../../../shared/blueprint-continuity-check'
import { continuityBasis } from '../../../../shared/blueprint-relation-conflict'
import { basisLine } from '../basis-line'

const japanese = selectCopy.bind(null, 'ja-JP')
const base = { eventId: 'e', subjectName: '林岚', value: '决裂', effectiveChapter: 8, draftId: null, seq: 1, quote: { start: 0, end: 2, text: '决裂' } }

function nodeFor(provenance: object, aspect: ContinuityCheckNode['aspect'], targetName?: string): ContinuityCheckNode {
  const basis = continuityBasis({ ...base, aspect, targetName, provenance } as Parameters<typeof continuityBasis>[0])!
  return { eventId: 'e', since: basis.since, fromChapter: 9, subjectName: '林岚', aspect, targetName, value: '决裂' }
}

describe('basisLine in the Japanese interface', () => {
  it.each([
    [{ kind: 'author', operationId: 'op' }, '第8章から'],
    [{ kind: 'adopted', operationId: 'op' }, '第8章から'],
    [{ kind: 'derived', source: { draftId: 1 } }, '第8章の定稿以降'],
    [{ kind: 'legacy' }, 'アップグレード前の設定で'],
  ])('writes the chapter phrase for %o in Japanese', (provenance, since) => {
    expect(basisLine(nodeFor(provenance, 'relation', '守塔人'), japanese)).toBe(`${since}、林岚と守塔人の関係は「决裂」`)
  })

  it('writes the state field in Japanese', () => {
    expect(basisLine(nodeFor({ kind: 'author', operationId: 'op' }, 'physicalState'), japanese)).toBe('第8章から、林岚の身体の状態は「决裂」')
  })
})
