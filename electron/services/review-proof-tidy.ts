import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import type BetterSqlite3 from 'better-sqlite3'

import { versionedProofFieldsOk } from '../migrations/m03-review-cycle'
import { parseLedgerObject, readableLedgerJson } from '../repositories/generation-ledger-admission'
import { readReviewProof, reviewProofFields, sealReviewContext } from '../../src/shared/review-proof'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

const SAVED_REVIEW_RUNS = `SELECT DISTINCT run_id AS runId, json_extract(usage_receipt_json,'$.reviewRevisionEffect.contextHash') AS receiptHash
  FROM generation_attempts WHERE CASE WHEN ${readableLedgerJson('usage_receipt_json')}
    THEN json_type(usage_receipt_json,'$.reviewRevisionEffect')='object' END`

function* sealableProofs(db: BetterSqlite3.Database): Generator<{ runId: string; binding: string }> {
  const large = db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=? AND octet_length(binding_json) > 65536').pluck()
  for (const { runId, receiptHash } of db.prepare(SAVED_REVIEW_RUNS).all() as Array<{ runId: string; receiptHash: unknown }>) {
    const binding = parseLedgerObject(large.get(runId))
    if (!binding) continue
    const proof = readReviewProof(binding.sourceManifest, sha256)
    if (proof.kind !== 'recomputable' || proof.context.version !== 1 || proof.contextHash !== receiptHash) continue
    if (!versionedProofFieldsOk(proof.context as unknown as Record<string, unknown>)) continue
    const sealed = sealReviewContext(proof.context, proof.contextHash)
    if (!versionedProofFieldsOk(sealed as unknown as Record<string, unknown>)) continue
    if (['confirmation', 'recheck'].some(key => key in proof.context && !(key in sealed))) continue
    yield { runId, binding: JSON.stringify({ ...binding, sourceManifest: { ...binding.sourceManifest as object, ...reviewProofFields(sealed, sha256) } }) }
  }
}

export function sealSavedReviewProofs(db: BetterSqlite3.Database): number {
  const write = db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?')
  return db.transaction(() => {
    let sealed = 0
    for (const { runId, binding } of [...sealableProofs(db)]) sealed += write.run(binding, runId).changes
    return sealed
  }).immediate()
}

const mostlyFree = (db: BetterSqlite3.Database) =>
  (db.pragma('freelist_count', { simple: true }) as number) * 2 > (db.pragma('page_count', { simple: true }) as number)

const warn = (error: unknown) =>
  console.warn('[review-proof] 整理源库没做完，照常打开', { code: (error as { code?: unknown }).code, message: (error as Error).message })

export function tidyReviewProofs(databasePath: string): boolean {
  let reader: BetterSqlite3.Database | undefined
  try {
    reader = new Database(databasePath, { readonly: true, fileMustExist: true })
    if (sealableProofs(reader).next().done && !mostlyFree(reader)) return false
  } catch (error) {
    warn(error)
    return false
  } finally { reader?.close() }
  let db: BetterSqlite3.Database | undefined
  try {
    db = new Database(databasePath, { fileMustExist: true })
    sealSavedReviewProofs(db)
    if (mostlyFree(db)) {
      db.exec('VACUUM')
      db.pragma('wal_checkpoint(TRUNCATE)')
    }
  } catch (error) { warn(error) } finally { db?.close() }
  return true
}
