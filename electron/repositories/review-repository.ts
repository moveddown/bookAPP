import { getProjectDb } from '../database'
import { ContentRepository } from './content-repository'
import type { ExpectedDraftSource } from '../../src/shared/ipc-channels'
import { assertExpectedDraftSource, LIVE_PARENT, SourceDraftChangedError } from './draft-source-guard'

export interface ReviewMeta {
    id: number
    baseDraftId: number
    reviewIndex: number
    contentId: number
    createdAt: string
}

export interface ReviewFull extends ReviewMeta {
    content: string
    sourceDraft: ExpectedDraftSource | null
}

function rowToSourceDraft(row: Record<string, unknown>): ExpectedDraftSource | null {
    if (
        typeof row.source_draft_chapter_number !== 'number'
        || typeof row.source_draft_version !== 'number'
        || typeof row.source_draft_status !== 'string'
        || typeof row.source_content !== 'string'
    ) return null
    return {
        id: row.base_draft_id as number,
        chapterNumber: row.source_draft_chapter_number,
        version: row.source_draft_version,
        status: row.source_draft_status as ExpectedDraftSource['status'],
        content: row.source_content,
    }
}

function rowToMeta(row: Record<string, unknown>): ReviewMeta {
    return {
        id: row.id as number,
        baseDraftId: row.base_draft_id as number,
        reviewIndex: row.review_index as number,
        contentId: row.content_id as number,
        createdAt: row.created_at as string,
    }
}

export class ReviewRepository {
    static create(params: {
        baseDraftId: number
        reviewIndex?: number
        content: string
        expectedSource?: ExpectedDraftSource
    }, db = getProjectDb()): { id: number; reviewIndex: number } {
        if (!db) throw new Error('PROJECT_NOT_OPEN')

        const tx = db.transaction(() => {
            if (!params.expectedSource) throw new SourceDraftChangedError()
            assertExpectedDraftSource(db, params.baseDraftId, params.expectedSource)
            const row = db.prepare(`
        SELECT MAX(review_index) as maxIdx FROM reviews WHERE base_draft_id = ?
      `).get(params.baseDraftId) as { maxIdx: number | null }
            const reviewIndex = (row.maxIdx ?? 0) + 1

            const contentId = ContentRepository.create(params.content, db)
            const result = db.prepare(`
        INSERT INTO reviews (
          base_draft_id, review_index,
          source_draft_chapter_number, source_draft_version, source_draft_status, source_content,
          content_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
                params.baseDraftId,
                reviewIndex,
                params.expectedSource?.chapterNumber ?? null,
                params.expectedSource?.version ?? null,
                params.expectedSource?.status ?? null,
                params.expectedSource?.content ?? null,
                contentId,
            )
            return { id: Number(result.lastInsertRowid), reviewIndex }
        })

        return tx()
    }

    static listByDraft(baseDraftId: number): ReviewMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM reviews
      WHERE base_draft_id = ? AND ${LIVE_PARENT}
      ORDER BY review_index ASC
    `).all(baseDraftId) as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    static getLatestByDraft(baseDraftId: number): ReviewFull | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      SELECT * FROM reviews
      WHERE base_draft_id = ? AND ${LIVE_PARENT}
      ORDER BY review_index DESC LIMIT 1
    `).get(baseDraftId) as Record<string, unknown> | undefined

        if (!row) return null
        const meta = rowToMeta(row)
        const body = ContentRepository.getBody(meta.contentId)
        return { ...meta, content: body ?? '', sourceDraft: rowToSourceDraft(row) }
    }

    static getFull(id: number, db = getProjectDb()): ReviewFull | null {
        if (!db) return null

        const row = db.prepare(
            `SELECT * FROM reviews WHERE id = ? AND ${LIVE_PARENT}`
        ).get(id) as Record<string, unknown> | undefined

        if (!row) return null
        const meta = rowToMeta(row)
        const body = ContentRepository.getBody(meta.contentId, db)
        return { ...meta, content: body ?? '', sourceDraft: rowToSourceDraft(row) }
    }

    static getNextIndex(baseDraftId: number): number {
        const db = getProjectDb()
        if (!db) return 1

        const row = db.prepare(`
      SELECT MAX(review_index) as maxIdx FROM reviews WHERE base_draft_id = ?
    `).get(baseDraftId) as { maxIdx: number | null }

        return (row.maxIdx ?? 0) + 1
    }
}
