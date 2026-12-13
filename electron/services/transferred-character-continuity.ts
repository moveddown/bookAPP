import type Database from 'better-sqlite3'
import { CHARACTER_STATE_TEXT_FIELDS } from '../../src/shared/character-roster'
import type { FinalizedSourceIdentity } from '../../src/shared/finalized-continuity'
import { isFinalizedSourceIdentity } from '../../src/shared/source-ref'
import { refreshCharacterStateProjection } from '../repositories/character-roster-repository'
import { readPortableCurrentAuthority } from './portable-current-authority'
import { getProjectDataRoot } from './project-data-locator'

const GENERATION = /^(0|[1-9][0-9]*)$/u

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function localSourceProof(db: Database.Database): (source: FinalizedSourceIdentity) => boolean {
  const receipt = db.prepare(`SELECT 1 FROM finalization_outbox_all o JOIN drafts_all d ON d.id=o.draft_id
    WHERE o.finalization_id=? AND o.draft_id=? AND o.chapter_number=? AND d.chapter_number=? AND o.content_hash=?`)
  const deletion = db.prepare(`SELECT 1 FROM chapter_deletion_operations t
    WHERE t.finalization_id=? AND t.draft_id=? AND t.chapter_number=? AND t.status<>'authorization_required'
      AND NOT EXISTS (SELECT 1 FROM finalization_outbox_all o WHERE o.finalization_id=t.finalization_id)
      AND NOT EXISTS (SELECT 1 FROM drafts_all d WHERE d.id=t.draft_id)`)
  return source => !!receipt.get(source.finalizationId, source.draftId, source.chapterNumber, source.chapterNumber, source.contentHash)
    || !!deletion.get(source.finalizationId, source.draftId, source.chapterNumber)
}

export function adoptTransferredCharacterContinuity(db: Database.Database, projectId: string): number {
  if (!projectId) throw new Error('CHARACTER_CONTINUITY_PROJECT_REQUIRED')
  return db.transaction(() => {
    const watermark = db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get()
    if (!Number.isSafeInteger(watermark)) return 0
    const provenInThisDatabase = localSourceProof(db)
    let adopted = 0
    for (const row of db.prepare('SELECT character_id,cs_provenance FROM characters').all() as Array<{ character_id: string; cs_provenance: string | null }>) {
      let provenance: unknown
      try { provenance = JSON.parse(row.cs_provenance || '{}') } catch { continue }
      if (!record(provenance)) continue
      let changed = false
      for (const field of CHARACTER_STATE_TEXT_FIELDS) {
        const entry = provenance[field]
        if (!record(entry) || entry.kind !== 'derived' || !record(entry.source) || !record(entry.sourceOrder)) continue
        const source = entry.source as unknown as FinalizedSourceIdentity, order = entry.sourceOrder
        const epoch = order.continuityEpoch
        if (typeof source.finalizationId !== 'string' || typeof epoch !== 'string'
          || !isFinalizedSourceIdentity(source) || order.chapterNumber !== source.chapterNumber) continue
        const separator = epoch.lastIndexOf(':'), prefix = epoch.slice(0, separator), generation = epoch.slice(separator + 1)
        if (separator < 1 || prefix === projectId || !GENERATION.test(generation) || Number(generation) > (watermark as number)
          || !provenInThisDatabase(source)) continue
        provenance[field] = { ...entry, sourceOrder: { ...order, continuityEpoch: `${projectId}:${generation}` } }
        changed = true
        adopted += 1
      }
      if (changed) db.prepare('UPDATE characters SET cs_provenance=? WHERE character_id=?').run(JSON.stringify(provenance), row.character_id)
    }
    if (adopted) refreshCharacterStateProjection(db)
    return adopted
  }).immediate()
}

export function adoptTransferredCharacterContinuityOnOpen(input: {
  database: Database.Database
  projectRoot: string
  projectId: string
}): number {
  try {
    const { database, projectId } = input
    if (!readPortableCurrentAuthority({ database, projectId, projectStorageRoot: getProjectDataRoot(input.projectRoot) })) return 0
    return adoptTransferredCharacterContinuity(database, projectId)
  } catch (error) {
    console.warn('[character-continuity] 打开项目时未能改记角色派生状态', error)
    return 0
  }
}
