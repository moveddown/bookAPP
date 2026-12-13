import type Database from 'better-sqlite3'
import { GENERATION_LEDGER_UNREADABLE, sealingsOf } from './generation-ledger-admission'

export interface GenerationClick { projectId: string; operation: string; uiActionNonce: string }

export function clickOfRootKey(key: unknown): GenerationClick | undefined {
    if (typeof key !== 'string') return undefined
    try {
        const parts: unknown = JSON.parse(key)
        return Array.isArray(parts) && parts.length >= 3 && parts.slice(0, 3).every(part => typeof part === 'string')
            ? { projectId: parts[0], operation: parts[1], uiActionNonce: parts[2] } : undefined
    } catch {
        return undefined
    }
}

export function clickOfOpenKey(openKey: unknown): GenerationClick | undefined {
    if (typeof openKey !== 'string') return undefined
    try {
        const outer: unknown = JSON.parse(openKey)
        return Array.isArray(outer) ? clickOfRootKey(outer[0]) : undefined
    } catch {
        return undefined
    }
}

export interface RunIndexEntry {
    readonly runId: string
    readonly order: bigint
    readonly click: GenerationClick | undefined
    readonly sealed: boolean
}

export interface RunLookup {
    readonly hits: readonly RunIndexEntry[]
    readonly unidentified: readonly RunIndexEntry[]
}

export interface GenerationRunIndex {
    lookup(matches: (click: GenerationClick) => boolean): RunLookup
}

export const inNonceChain = (nonce: string) => (click: GenerationClick) => click.uiActionNonce === nonce || click.uiActionNonce.startsWith(`${nonce}:`)

export function candidateRunIds(lookup: RunLookup, options: { skip?: ReadonlySet<string>; unidentified?: 'include' } = {}): string {
    const entries = options.unidentified === 'include' ? [...lookup.hits, ...lookup.unidentified] : lookup.hits
    return JSON.stringify(entries.filter(entry => !entry.sealed && !options.skip?.has(entry.runId)).map(entry => entry.runId))
}

interface Snapshot { entries: RunIndexEntry[]; top: bigint; count: bigint; sealed: ReadonlySet<string>; sealings: number }

const snapshots = new WeakMap<Database.Database, Snapshot>()

function entryOf(row: { row: bigint; run_id: string; root_action_id: string; open_key: unknown }, sealed: ReadonlySet<string>): RunIndexEntry {
    return { runId: row.run_id, order: row.row, click: clickOfOpenKey(row.open_key), sealed: sealed.has(row.root_action_id) }
}

function fullScan(db: Database.Database, sealed: ReadonlySet<string>): RunIndexEntry[] {
    const keys = new Map((db.prepare('SELECT rowid AS row, open_key FROM generation_runs ORDER BY open_key').safeIntegers().all() as { row: bigint; open_key: unknown }[])
        .map(row => [row.row, row.open_key]))
    return (db.prepare('SELECT rowid AS row, run_id, root_action_id FROM generation_runs ORDER BY rowid').safeIntegers().all() as { row: bigint; run_id: string; root_action_id: string }[])
        .map(row => entryOf({ ...row, open_key: keys.get(row.row) }, sealed))
}

function entries(db: Database.Database): readonly RunIndexEntry[] {
    const { count, top } = db.prepare('SELECT count(*) AS count, coalesce(max(rowid), 0) AS top FROM generation_runs').safeIntegers().get() as { count: bigint; top: bigint }
    const sealings = sealingsOf(db)
    const prior = snapshots.get(db)?.sealings === sealings ? snapshots.get(db) : undefined
    if (prior && prior.count === count && prior.top === top) return prior.entries
    const sealed = prior?.sealed ?? new Set(db.prepare('SELECT root_action_id FROM generation_roots WHERE blocked_code=?').pluck().all(GENERATION_LEDGER_UNREADABLE) as string[])
    let next: RunIndexEntry[] | undefined
    if (prior) {
        const added = (db.prepare('SELECT rowid AS row, run_id, root_action_id, open_key FROM generation_runs WHERE rowid>? ORDER BY rowid').safeIntegers().all(prior.top) as { row: bigint; run_id: string; root_action_id: string; open_key: unknown }[])
            .map(row => entryOf(row, sealed))
        if (BigInt(prior.entries.length + added.length) === count) next = [...prior.entries, ...added]
    }
    next ??= fullScan(db, sealed)
    if (!db.inTransaction) snapshots.set(db, { entries: next, top, count, sealed, sealings })
    return next
}

export function runIndexOf(db: Database.Database): GenerationRunIndex {
    return {
        lookup: matches => {
            const all = entries(db).filter(entry => entry.runId !== null)
            return { hits: all.filter(entry => entry.click !== undefined && matches(entry.click)), unidentified: all.filter(entry => entry.click === undefined && !entry.sealed) }
        },
    }
}
