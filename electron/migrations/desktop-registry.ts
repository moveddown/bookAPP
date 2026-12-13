import { createRequire } from 'node:module'
import { createMigrationRegistry, type MigrationRegistry, type SchemaReader } from './registry'
import { createM01Migration, M01_GENERATION_SQL } from './m01-generation-runs'
import { applyM02CharacterIdentity, createM02Migration, verifyM02CharacterIdentity } from './m02-character-identity'
import { applyM03ReviewCycle, applyM06ReviewCycleMerge, createM03Migration, createM06Migration,
  assertM03ReviewCycle } from './m03-review-cycle'
import { applyM04ImportEffectLedger, createM04Migration } from './m04-import-effect-ledger'
import { applyM05CharacterAssets, createM05Migration } from './m05-character-assets'
import { applyM07ChapterRecycle, createM07Migration, verifyM07ChapterRecycle } from './m07-chapter-recycle'
import { applyM08ContinuityFoundation, createM08Migration } from './m08-continuity-foundation'
import { applyM09AnnotationHistory, createM09Migration } from './m09-annotation-history'
import { applyM10AiSources, createM10Migration } from './m10-ai-sources'
import { createM11Migration } from './m11-review-proof-v2'
import { applyM12BlueprintBridge, createM12Migration } from './m12-blueprint-bridge'
import { createM00Migration } from './m00-baseline'
import { initializeLegacyBaselineSchema, applyBaselineTables } from './baseline-schema'
import { ensureBaselineBlueprintTables } from './baseline-blueprint-schema'
import { acceptedReviewCycleFailures, SqliteSchemaAdapter, sqliteSchemaFingerprint } from './sqlite-schema-adapter'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
export const CURRENT_DESKTOP_SCHEMA_VERSION = 13
let installed: MigrationRegistry | undefined

function installKnownDonorAvatarColumn(db: import('better-sqlite3').Database): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='characters'").get() as { sql: string }
  const marker = "      cs_location TEXT DEFAULT '',"
  if (!row.sql.includes(marker)) throw new Error('DONOR_CHARACTER_SCHEMA_MARKER_MISSING')
  const donorSql = row.sql.replace(marker, "      avatar TEXT NOT NULL DEFAULT '',\n" + marker)
  db.exec('ALTER TABLE characters RENAME TO characters_without_avatar')
  db.exec(donorSql)
  db.exec('DROP TABLE characters_without_avatar')
}

export function getDesktopMigrationRegistry(): MigrationRegistry {
  if (installed) return installed
  const reference = new Database(':memory:'), donor = new Database(':memory:')
  try {
    const references = [reference, donor]
    for (const db of references) { db.pragma('foreign_keys = ON'); initializeLegacyBaselineSchema(db) }
    installKnownDonorAvatarColumn(donor)
    const schemas = (version: number) => references.map(db => ({ version, fingerprint: sqliteSchemaFingerprint(db) }))
    const sourceSchemas = schemas(0)
    for (const db of references) ensureBaselineBlueprintTables(db)
    const baselineSchemas = schemas(1), baselineFingerprints = new Set(baselineSchemas.map(item => item.fingerprint))
    const native = (db: SchemaReader) => {
      if (!(db instanceof SqliteSchemaAdapter)) throw new Error('SQLITE_SCHEMA_ADAPTER_REQUIRED')
      return db.database
    }
    const reviewCycles = (db: SchemaReader) => assertM03ReviewCycle(native(db), acceptedReviewCycleFailures(db))
    const m00 = createM00Migration({
      applyKnownBaseline(db) {
        applyBaselineTables(native(db))
        ensureBaselineBlueprintTables(native(db))
      },
      verifyKnownBaseline(db) { return baselineFingerprints.has(sqliteSchemaFingerprint(native(db))) },
    })
    for (const db of references) db.exec(M01_GENERATION_SQL)
    const generationSchemas = schemas(2), generationFingerprints = new Set(generationSchemas.map(item => item.fingerprint))
    const m01 = createM01Migration(db => generationFingerprints.has(sqliteSchemaFingerprint(native(db))))
    for (const db of references) db.transaction(() => applyM02CharacterIdentity(db))()
    const identitySchemas = schemas(3), identityFingerprints = new Set(identitySchemas.map(item => item.fingerprint))
    const m02 = createM02Migration({ database: native, verifyKnownSchema: db => identityFingerprints.has(sqliteSchemaFingerprint(native(db))) })
    for (const db of references) db.transaction(() => applyM03ReviewCycle(db))()
    const reviewCycleSchemas = schemas(4), reviewCycleFingerprints = new Set(reviewCycleSchemas.map(item => item.fingerprint))
    const m03 = createM03Migration({ database: native,
      verifyKnownSchema: db => reviewCycleFingerprints.has(sqliteSchemaFingerprint(native(db))) && verifyM02CharacterIdentity(native(db)) })
    for (const db of references) db.transaction(() => applyM04ImportEffectLedger(db))()
    const importEffectSchemas = schemas(5), importEffectFingerprints = new Set(importEffectSchemas.map(item => item.fingerprint))
    const m04 = createM04Migration({ database: native,
      verifyKnownSchema: db => importEffectFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) })
    for (const db of references) db.transaction(() => applyM05CharacterAssets(db))()
    const characterAssetSchemas = schemas(6), characterAssetFingerprints = new Set(characterAssetSchemas.map(item => item.fingerprint))
    const m05 = createM05Migration({ database: native,
      verifyKnownSchema: db => characterAssetFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) })
    for (const db of references) db.transaction(() => applyM06ReviewCycleMerge(db))()
    const mergeSnapshotSchemas = schemas(7), mergeSnapshotFingerprints = new Set(mergeSnapshotSchemas.map(item => item.fingerprint))
    const m06 = createM06Migration({ database: native,
      verifyKnownSchema: db => mergeSnapshotFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) })
    for (const db of references) db.transaction(() => applyM07ChapterRecycle(db))()
    const recycleSchemas = schemas(8), recycleFingerprints = new Set(recycleSchemas.map(item => item.fingerprint))
    const m07 = createM07Migration({ database: native,
      verifyKnownSchema: db => recycleFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) })
    for (const db of references) db.transaction(() => applyM08ContinuityFoundation(db))()
    const continuitySchemas = schemas(9), continuityFingerprints = new Set(continuitySchemas.map(item => item.fingerprint))
    const m08 = createM08Migration({ database: native,
      verifyKnownSchema: db => continuityFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) && verifyM07ChapterRecycle(native(db)) })
    for (const db of references) db.transaction(() => applyM09AnnotationHistory(db))()
    const annotationSchemas = schemas(10), annotationFingerprints = new Set(annotationSchemas.map(item => item.fingerprint))
    const m09 = createM09Migration({ database: native,
      verifyKnownSchema: db => annotationFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) && verifyM07ChapterRecycle(native(db)) })
    for (const db of references) db.transaction(() => applyM10AiSources(db))()
    const aiSourceSchemas = schemas(11), aiSourceFingerprints = new Set(aiSourceSchemas.map(item => item.fingerprint))
    const m10 = createM10Migration({ database: native,
      verifyKnownSchema: db => aiSourceFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) && verifyM07ChapterRecycle(native(db)) })
    const proofV2Schemas = schemas(12)
    const m11 = createM11Migration({
      verifyKnownSchema: db => aiSourceFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) && verifyM07ChapterRecycle(native(db)) })
    for (const db of references) db.transaction(() => applyM12BlueprintBridge(db))()
    const bridgeSchemas = schemas(13), bridgeFingerprints = new Set(bridgeSchemas.map(item => item.fingerprint))
    const m12 = createM12Migration({ database: native,
      verifyKnownSchema: db => bridgeFingerprints.has(sqliteSchemaFingerprint(native(db)))
        && verifyM02CharacterIdentity(native(db)) && reviewCycles(db) && verifyM07ChapterRecycle(native(db)) })
    installed = createMigrationRegistry([m00, m01, m02, m03, m04, m05, m06, m07, m08, m09, m10, m11, m12], [
      ...sourceSchemas, ...baselineSchemas.map(schema => ({ ...schema, version: 0 })),
      ...baselineSchemas, ...generationSchemas, ...identitySchemas,
      ...reviewCycleSchemas, ...importEffectSchemas, ...characterAssetSchemas, ...mergeSnapshotSchemas, ...recycleSchemas,
      ...continuitySchemas, ...annotationSchemas, ...aiSourceSchemas, ...proofV2Schemas, ...bridgeSchemas,
    ])
    return installed
  } finally { reference.close(); donor.close() }
}
