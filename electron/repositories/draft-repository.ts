import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import { createHash } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import { getProjectDb } from '../database'
import { ContentRepository } from './content-repository'
import { nextDraftVersion } from './draft-version'
import type { DraftSourceDependency } from '../../src/shared/draft-source-dependency'
import { RECEIPTED_DRAFT_STATUS_SQL, WORKING_DRAFT_STATUS_SQL, isReceiptedDraftStatus, type DraftStatus } from '../../src/shared/draft-status'
import { isOpenReopenDraft, reopenedFinal } from '../../src/shared/chapter-reopen'

const DRAFT_META_SELECT = `
  SELECT drafts.*, finalization_outbox.chapter_title, finalization_outbox.finalization_id
  FROM drafts
  LEFT JOIN finalization_outbox
    ON drafts.status IN (${RECEIPTED_DRAFT_STATUS_SQL}) AND finalization_outbox.draft_id = drafts.id
`

export interface DraftMeta {
    id: number
    chapterNumber: number
    chapterTitle?: string
    version: number
    status: DraftStatus
    source: string
    contentId: number
    wordCount: number
    sourceDependencies: DraftSourceDependency[]
    dependenciesStale: boolean
    finalizationId: string | null
    createdAt: string
    updatedAt: string
}

export interface DraftFull extends DraftMeta {
    content: string
}

function sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function parseDependencies(value: unknown): { dependencies: DraftSourceDependency[]; valid: boolean } {
    if (typeof value !== 'string') return { dependencies: [], valid: false }
    try {
        const parsed = JSON.parse(value) as unknown
        if (!Array.isArray(parsed) || parsed.length > 500) return { dependencies: [], valid: false }
        const dependencies: DraftSourceDependency[] = []
        const seen = new Set<number>()
        for (const raw of parsed) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { dependencies: [], valid: false }
            const dependency = raw as Record<string, unknown>
            const kind = dependency.kind
            if (
                !Number.isSafeInteger(dependency.draftId)
                || (dependency.draftId as number) < 1
                || typeof dependency.contentHash !== 'string'
                || !/^[a-f0-9]{64}$/u.test(dependency.contentHash)
                || seen.has(dependency.draftId as number)
                || !(kind === undefined || kind === 'candidate' || kind === 'finalized' || kind === 'legacy-finalized')
                || ((kind === 'finalized' || kind === 'legacy-finalized') && (
                    !Number.isSafeInteger(dependency.chapterNumber)
                    || (dependency.chapterNumber as number) < 1
                ))
                || (kind === 'finalized' && (
                    typeof dependency.finalizationId !== 'string'
                    || !dependency.finalizationId.trim()
                    || dependency.finalizationId.length > 500
                ))
                || (kind !== 'finalized' && dependency.finalizationId !== undefined)
                || ((kind === undefined || kind === 'candidate') && dependency.chapterNumber !== undefined)
            ) return { dependencies: [], valid: false }
            seen.add(dependency.draftId as number)
            const base = {
                draftId: dependency.draftId as number,
                contentHash: dependency.contentHash,
            }
            dependencies.push(kind === 'finalized'
                ? {
                    ...base,
                    kind,
                    chapterNumber: dependency.chapterNumber as number,
                    finalizationId: dependency.finalizationId as string,
                }
                : kind === 'legacy-finalized'
                    ? { ...base, kind, chapterNumber: dependency.chapterNumber as number }
                    : kind === 'candidate'
                        ? { ...base, kind }
                        : base)
        }
        return { dependencies, valid: true }
    } catch {
        return { dependencies: [], valid: false }
    }
}

interface DraftDependencyState {
    contentHash: string
    chapterNumber: number
    status: string
    sourceDependencies: DraftSourceDependency[]
    sourceDependenciesValid: boolean
    authoritativeFinalized: boolean
    finalizationId: string | null
    receiptContentHash: string | null
    receiptContentMatches: boolean
}

function dependencyStates(
    db: BetterSqlite3.Database,
    dependencyIds: readonly number[],
): Map<number, DraftDependencyState> {
    const states = new Map<number, DraftDependencyState>()
    const pendingIds = [...new Set(dependencyIds)]
    const queuedIds = new Set(pendingIds)
    for (let offset = 0; offset < pendingIds.length;) {
        const chunk = pendingIds.slice(offset, offset + 500)
        offset += chunk.length
        if (chunk.length === 0) continue
        const placeholders = chunk.map(() => '?').join(', ')
        const rows = db.prepare(`
          SELECT drafts.id, drafts.chapter_number, drafts.status, drafts.source_dependencies,
                 contents.body,
                 finalization_outbox.finalization_id,
                 finalization_outbox.content_hash AS receipt_content_hash,
                 finalization_outbox.content_snapshot,
                 NOT EXISTS (
                   SELECT 1 FROM drafts newer
                   WHERE newer.chapter_number = drafts.chapter_number
                     AND newer.status = 'finalized'
                     AND (newer.version > drafts.version OR (newer.version = drafts.version AND newer.id > drafts.id))
                 ) AS authoritative_finalized
          FROM drafts
          JOIN contents ON contents.id = drafts.content_id
          LEFT JOIN finalization_outbox ON finalization_outbox.draft_id = drafts.id
          WHERE drafts.id IN (${placeholders})
        `).all(...chunk) as Array<{
            id: number
            chapter_number: number
            status: string
            source_dependencies: string
            body: string
            finalization_id: string | null
            receipt_content_hash: string | null
            content_snapshot: string | null
            authoritative_finalized: number
        }>
        for (const row of rows) {
            const parsedDependencies = parseDependencies(row.source_dependencies)
            states.set(row.id, {
                contentHash: sha256(row.body),
                chapterNumber: row.chapter_number,
                status: row.status,
                sourceDependencies: parsedDependencies.dependencies,
                sourceDependenciesValid: parsedDependencies.valid,
                authoritativeFinalized: row.authoritative_finalized === 1,
                finalizationId: row.finalization_id,
                receiptContentHash: row.receipt_content_hash,
                receiptContentMatches: row.content_snapshot === null || row.content_snapshot === row.body,
            })
            if (!parsedDependencies.valid) continue
            for (const dependency of parsedDependencies.dependencies) {
                if (queuedIds.has(dependency.draftId)) continue
                queuedIds.add(dependency.draftId)
                pendingIds.push(dependency.draftId)
            }
        }
    }
    return states
}

function dependencyIsCurrent(
    dependency: DraftSourceDependency,
    state: DraftDependencyState | undefined,
): boolean {
    if (!state || state.contentHash !== dependency.contentHash) return false
    if (!sealsLineage(dependency)) return true
    if (
        state.status !== 'finalized'
        || !state.authoritativeFinalized
        || state.chapterNumber !== dependency.chapterNumber
    ) return false
    if (dependency.kind === 'legacy-finalized') return state.finalizationId === null
    return 'finalizationId' in dependency
        && state.finalizationId === dependency.finalizationId
        && state.receiptContentHash === dependency.contentHash
        && state.receiptContentMatches
}

function sealsLineage(
    dependency: DraftSourceDependency,
): dependency is Extract<DraftSourceDependency, { chapterNumber: number }> {
    return 'chapterNumber' in dependency
}

function dependencyLineageIsCurrent(
    rootId: number,
    states: ReadonlyMap<number, DraftDependencyState>,
    memo: Map<number, boolean>,
): boolean {
    const cached = memo.get(rootId)
    if (cached !== undefined) return cached

    const visiting = new Set<number>([rootId])
    const stack: Array<{ draftId: number; nextDependencyIndex: number }> = [
        { draftId: rootId, nextDependencyIndex: 0 },
    ]
    while (stack.length > 0) {
        const frame = stack[stack.length - 1]
        if (!frame) break
        if (memo.has(frame.draftId)) {
            visiting.delete(frame.draftId)
            stack.pop()
            continue
        }

        const state = states.get(frame.draftId)
        if (!state || !state.sourceDependenciesValid) {
            memo.set(frame.draftId, false)
            visiting.delete(frame.draftId)
            stack.pop()
            continue
        }

        const dependency = state.sourceDependencies[frame.nextDependencyIndex]
        if (!dependency) {
            memo.set(frame.draftId, state.sourceDependencies.every(source => (
                dependencyIsCurrent(source, states.get(source.draftId))
                && (sealsLineage(source) || memo.get(source.draftId) === true)
            )))
            visiting.delete(frame.draftId)
            stack.pop()
            continue
        }
        frame.nextDependencyIndex += 1

        if (!dependencyIsCurrent(dependency, states.get(dependency.draftId))) {
            memo.set(frame.draftId, false)
            continue
        }
        if (sealsLineage(dependency) || memo.has(dependency.draftId)) continue
        if (visiting.has(dependency.draftId)) {
            memo.set(frame.draftId, false)
            continue
        }

        visiting.add(dependency.draftId)
        stack.push({ draftId: dependency.draftId, nextDependencyIndex: 0 })
    }
    return memo.get(rootId) === true
}

function dependenciesAreCurrent(
    dependencies: readonly DraftSourceDependency[],
    states: ReadonlyMap<number, DraftDependencyState>,
    memo: Map<number, boolean>,
): boolean {
    return dependencies.every(dependency => (
        dependencyIsCurrent(dependency, states.get(dependency.draftId))
        && (sealsLineage(dependency) || dependencyLineageIsCurrent(dependency.draftId, states, memo))
    ))
}

function rowsToMeta(db: BetterSqlite3.Database, rows: Record<string, unknown>[]): DraftMeta[] {
    const parsed = rows.map(row => ({ row, ...parseDependencies(row.source_dependencies) }))
    const states = dependencyStates(
        db,
        parsed.flatMap(item => item.dependencies.map(dependency => dependency.draftId)),
    )
    const memo = new Map<number, boolean>()
    return parsed.map(({ row, dependencies, valid }) => rowToMeta(row, dependencies, valid, states, memo))
}

function rowToMeta(
    row: Record<string, unknown>,
    sourceDependencies: DraftSourceDependency[],
    dependenciesValid: boolean,
    states: ReadonlyMap<number, DraftDependencyState>,
    memo: Map<number, boolean>,
): DraftMeta {
    const chapterTitle = typeof row.chapter_title === 'string' && row.chapter_title.trim()
        ? row.chapter_title
        : undefined
    return {
        id: row.id as number,
        chapterNumber: row.chapter_number as number,
        ...(chapterTitle ? { chapterTitle } : {}),
        version: row.version as number,
        status: row.status as DraftStatus,
        source: row.source as string,
        contentId: row.content_id as number,
        wordCount: row.word_count as number,
        sourceDependencies,
        dependenciesStale: !dependenciesValid || !dependenciesAreCurrent(sourceDependencies, states, memo),
        finalizationId: typeof row.finalization_id === 'string' ? row.finalization_id : null,
        createdAt: row.created_at as string,
        updatedAt: row.updated_at as string,
    }
}

function openReopenDraft(db: BetterSqlite3.Database, chapterNumber: number): { id: number; version: number } | null {
    const rows = db.prepare(`
      SELECT id, version, status, source_dependencies FROM drafts
      WHERE chapter_number = ? AND status IN (${WORKING_DRAFT_STATUS_SQL})
      ORDER BY version DESC, id DESC
    `).all(chapterNumber) as Array<{ id: number; version: number; status: DraftStatus; source_dependencies: string }>
    const reopened = rows
        .map(row => ({ row, sourceDependencies: parseDependencies(row.source_dependencies).dependencies }))
        .filter(({ sourceDependencies }) => reopenedFinal({ chapterNumber, sourceDependencies }) !== null)
    const states = dependencyStates(db, reopened.flatMap(({ sourceDependencies }) => sourceDependencies.map(dependency => dependency.draftId)))
    const memo = new Map<number, boolean>()
    const open = reopened.find(({ row, sourceDependencies }) => isOpenReopenDraft({
        chapterNumber,
        status: row.status,
        sourceDependencies,
        dependenciesStale: !dependenciesAreCurrent(sourceDependencies, states, memo),
    }))?.row
    return open ? { id: open.id, version: open.version } : null
}

function assertChapterAcceptsNewDraft(
    db: BetterSqlite3.Database,
    chapterNumber: number,
    dependencies: readonly DraftSourceDependency[],
): void {
    const finalized = db.prepare(`
      SELECT 1 FROM drafts WHERE chapter_number = ? AND status = 'finalized' LIMIT 1
    `).get(chapterNumber)
    if (!finalized) return
    if (!reopenedFinal({ chapterNumber, sourceDependencies: dependencies })) {
        throw new Error('CHAPTER_FINALIZED_REOPEN_REQUIRED')
    }
    if (openReopenDraft(db, chapterNumber)) throw new Error('CHAPTER_REOPEN_ALREADY_OPEN')
}

export class DraftRepository {
    static create(params: {
        chapterNumber: number
        version?: number
        source: 'write' | 'rewrite'
        content: string
        wordCount: number
        sourceDependencies?: DraftSourceDependency[]
    }, capturedDatabase?: BetterSqlite3.Database): number {
        const db = capturedDatabase ?? getProjectDb()
        if (!db) throw new Error('PROJECT_NOT_OPEN')

        const tx = db.transaction(() => {
            const serializedDependencies = JSON.stringify(params.sourceDependencies ?? [])
            const parsedDependencies = parseDependencies(serializedDependencies)
            if (!parsedDependencies.valid) throw new Error('GENERATION_DRAFT_DEPENDENCY_INVALID')
            const states = dependencyStates(
                db,
                parsedDependencies.dependencies.map(dependency => dependency.draftId),
            )
            if (!dependenciesAreCurrent(parsedDependencies.dependencies, states, new Map())) {
                throw new Error('GENERATION_DRAFT_DEPENDENCY_STALE')
            }
            assertChapterAcceptsNewDraft(db, params.chapterNumber, parsedDependencies.dependencies)

            const version = nextDraftVersion(db, params.chapterNumber)

            const contentId = Number(db.prepare('INSERT INTO contents(body) VALUES(?)').run(params.content).lastInsertRowid)
            const result = db.prepare(`
        INSERT INTO drafts_all (
          chapter_number, version, source, content_id, word_count, source_dependencies
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
                params.chapterNumber,
                version,
                params.source,
                contentId,
                params.wordCount,
                serializedDependencies,
            )
            return Number(result.lastInsertRowid)
        })

        return tx()
    }

    static findOpenReopenDraft(chapterNumber: number, capturedDatabase?: BetterSqlite3.Database): { id: number; version: number } | null {
        const db = capturedDatabase ?? getProjectDb()
        if (!db) throw new Error('PROJECT_NOT_OPEN')
        return openReopenDraft(db, chapterNumber)
    }

    static listByChapter(chapterNumber: number): DraftMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      ${DRAFT_META_SELECT}
      WHERE drafts.chapter_number = ?
      ORDER BY drafts.version ASC
    `).all(chapterNumber) as Record<string, unknown>[]

        return rowsToMeta(db, rows)
    }

    static listAll(): DraftMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      ${DRAFT_META_SELECT}
      ORDER BY drafts.chapter_number ASC, drafts.version ASC
    `).all() as Record<string, unknown>[]

        return rowsToMeta(db, rows)
    }

    static getMeta(id: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
          ${DRAFT_META_SELECT}
          WHERE drafts.id = ?
        `).get(id) as Record<string, unknown> | undefined

        return row ? rowsToMeta(db, [row])[0] ?? null : null
    }

    static getFull(id: number): DraftFull | null {
        const meta = DraftRepository.getMeta(id)
        if (!meta) return null

        const body = ContentRepository.getBody(meta.contentId)
        return { ...meta, content: body ?? '' }
    }

    static getLatestByChapter(chapterNumber: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      ${DRAFT_META_SELECT}
      WHERE drafts.chapter_number = ?
      ORDER BY drafts.version DESC LIMIT 1
    `).get(chapterNumber) as Record<string, unknown> | undefined

        return row ? rowsToMeta(db, [row])[0] ?? null : null
    }

    static getFinalizedByChapter(chapterNumber: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      ${DRAFT_META_SELECT}
      WHERE drafts.chapter_number = ? AND drafts.status = 'finalized'
      ORDER BY drafts.version DESC LIMIT 1
    `).get(chapterNumber) as Record<string, unknown> | undefined

        return row ? rowsToMeta(db, [row])[0] ?? null : null
    }

    static getNextVersion(chapterNumber: number): number {
        const db = getProjectDb()
        if (!db) return 1

        return nextDraftVersion(db, chapterNumber)
    }

    static getMaxFinalizedChapter(): number {
        const db = getProjectDb()
        if (!db) return 0
        const row = db.prepare(`
            SELECT MAX(chapter_number) as maxChapter
            FROM drafts
            WHERE status = 'finalized'
        `).get() as { maxChapter: number | null }
        return row?.maxChapter ?? 0
    }

    static updateStatus(id: number, status: string, wordCount?: number): void {
        const db = getProjectDb()
        if (!db) return
        const meta = DraftRepository.getMeta(id)
        if (!meta) return
        if (isReceiptedDraftStatus(meta.status) && status !== meta.status) {
            throw new Error('DRAFT_FINALIZED_READ_ONLY')
        }
        if (!isReceiptedDraftStatus(meta.status) && isReceiptedDraftStatus(status)) {
            throw new Error('DRAFT_FINALIZATION_REQUIRES_COMMIT')
        }

        if (wordCount !== undefined) {
            db.prepare(`
        UPDATE drafts_all SET status = ?, word_count = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(status, wordCount, id)
        } else {
            db.prepare(`
        UPDATE drafts_all SET status = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(status, id)
        }
    }

    static updateContent(id: number, content: string, wordCount: number): void {
        const meta = DraftRepository.getMeta(id)
        if (!meta) return
        if (isReceiptedDraftStatus(meta.status)) {
            throw new Error('DRAFT_FINALIZED_READ_ONLY')
        }

        ContentRepository.updateBody(meta.contentId, content)

        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      UPDATE drafts_all SET word_count = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(wordCount, id)
    }

    static delete(id: number): void {
        const db = getProjectDb()
        if (!db) return

        db.transaction(() => {
            const target = db.prepare(`
              SELECT status, content_id FROM drafts WHERE id = ?
            `).get(id) as { status: string; content_id: number } | undefined
            if (!target) return
            if (target.status === 'finalized') {
                throw Object.assign(
                    new Error('FINALIZED_DRAFT_DELETE_REQUIRED'),
                    { code: 'FINALIZED_DRAFT_DELETE_REQUIRED' as const },
                )
            }
            if (target.status === 'superseded') {
                throw Object.assign(
                    new Error('SUPERSEDED_DRAFT_DELETE_FORBIDDEN'),
                    { code: 'SUPERSEDED_DRAFT_DELETE_FORBIDDEN' as const },
                )
            }

            db.prepare('DELETE FROM drafts_all WHERE id = ?').run(id)

            ignoreFailureSync(`draft content ${target.content_id} kept, likely still referenced`, () => ContentRepository.delete(target.content_id))
        })()
    }

    static clearAll(): void {
        const db = getProjectDb()
        if (!db) throw new Error('PROJECT_NOT_OPEN')

        const tx = db.transaction(() => {
            db.prepare('DELETE FROM finalized_draft_import_operations').run()
            db.prepare('DELETE FROM post_process_steps').run()
            db.prepare('DELETE FROM post_process_runs').run()
            db.prepare('DELETE FROM reviews').run()
            db.prepare('DELETE FROM revisions').run()
            db.prepare('DELETE FROM drafts_all').run()
            db.prepare('DELETE FROM contents').run()
            db.prepare('DELETE FROM summary_snapshots_all').run()
        })

        tx()
    }
}
