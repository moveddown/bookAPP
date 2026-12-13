import type { FrozenInputFingerprint } from '../../../../shared/source-ref'
import type { MaterialCandidate } from '../../source-selection'

const hashOf = (seed: string) => seed.repeat(64).slice(0, 64)
const fingerprint = (): FrozenInputFingerprint => ({
  chapterBriefHash: hashOf('1'), authorGuidanceHash: hashOf('2'), dependencyHash: hashOf('3'),
  contextSnapshotHash: hashOf('4'), templateHash: hashOf('5'), skillSnapshotHash: hashOf('6'),
  modelLeaseRevision: hashOf('7'), policyHash: hashOf('8'), outputContractHash: hashOf('9'),
})
const current = { projectId: '项目', epoch: '会话' }
const capacity = { maxInputUnits: 40_000, methodVersion: 'utf8-bytes-v1' }
const LINEAGE = '批次-1'

function savedDraft(artifactId: string, admission: { selectedCurrentDraftId?: string; directPredecessorId?: string }) {
  return { source: { ...current, artifactId, revision: 1, state: 'draft' as const, saved: true,
    batchLineage: LINEAGE, fingerprint: fingerprint() },
  admission: { ...current, batchLineage: LINEAGE, ...admission } }
}

export function s10aFixture(): { current: typeof current; capacity: typeof capacity; materials: MaterialCandidate[] } {
  const materials: MaterialCandidate[] = [
    { ref: { ...current, sourceId: 'finalized:1', revision: 3, contentHash: hashOf('a') },
      category: 'finalized-history', provenance: 'finalized', required: true, text: '第一章定稿原文' },
    { ref: { ...current, sourceId: 'finalized:1-mirror', revision: 3, contentHash: hashOf('a') },
      category: 'finalized-history', provenance: 'finalized', required: false, text: '第一章定稿原文' },
    { ref: { ...current, sourceId: 'candidate:selected', revision: 1, contentHash: hashOf('b') },
      category: 'finalized-history', provenance: 'author', required: false, text: '作者选中的本章草稿',
      candidate: savedDraft('草稿-选中', { selectedCurrentDraftId: '草稿-选中' }) },
    { ref: { ...current, sourceId: 'candidate:unselected', revision: 1, contentHash: hashOf('c') },
      category: 'finalized-history', provenance: 'author', required: false, text: '同章未被选中的另一稿',
      candidate: savedDraft('草稿-未选', {}) },
    { ref: { ...current, sourceId: 'candidate:predecessor', revision: 1, contentHash: hashOf('d') },
      category: 'finalized-history', provenance: 'author', required: false, text: '上一章已保存草稿结尾',
      candidate: savedDraft('草稿-前驱', { directPredecessorId: '草稿-前驱' }) },
    { ref: { ...current, sourceId: 'candidate:replaced', revision: 2, contentHash: hashOf('e') },
      category: 'finalized-history', provenance: 'author', required: false, text: '已被替换的旧候选',
      candidate: { source: { ...savedDraft('草稿-旧', {}).source, state: 'replaced' as const }, admission: { ...current, batchLineage: LINEAGE } } },
    { ref: { ...current, sourceId: 'future:secret-7', revision: 1, contentHash: hashOf('f') },
      category: 'future-plan', provenance: 'unknown', required: false, text: '第七章才揭晓的真相' },
    { ref: { ...current, sourceId: 'setting:long', revision: 1, contentHash: hashOf('0') },
      category: 'author', provenance: 'author', required: true, text: '长设定'.repeat(2_000) },
  ]
  return { current, capacity, materials }
}
