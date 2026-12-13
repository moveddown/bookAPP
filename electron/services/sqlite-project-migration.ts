import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import type BetterSqlite3 from 'better-sqlite3'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../migrations/desktop-registry'
import { migrateSchema, probeSchema, verifySchema } from '../migrations/runner'
import { SchemaMigrationError, type MigrationRegistry } from '../migrations/registry'
import { SqliteSchemaAdapter, type AcceptedReviewCycleFailures } from '../migrations/sqlite-schema-adapter'
import { M02_ADDED_CHARACTER_COLUMNS, M02_AUXILIARY_TABLES, verifyM02CharacterRows } from '../migrations/m02-character-identity'
import { M03_REVIEW_CYCLE_TABLES, priorReviewCycleFailures } from '../migrations/m03-review-cycle'
import { M07_DRAFT_COLUMNS, logicalTableName, verifyM07ChapterRecycle } from '../migrations/m07-chapter-recycle'
import { M08_EXEMPTION_COLUMNS, M08_TABLES } from '../migrations/m08-continuity-foundation'
import { M10_PROJECT_CORE_COLUMNS } from '../migrations/m10-ai-sources'
import { M12_BLUEPRINT_COLUMNS } from '../migrations/m12-blueprint-bridge'
import { initializeLegacyBaselineSchema } from '../migrations/baseline-schema'
import { ensureBaselineBlueprintTables } from '../migrations/baseline-blueprint-schema'
import { initializeCharacterRosterMetadata } from '../repositories/character-roster-schema'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
const QUALIFIED_V100_SCHEMA = '5e1ee5e03fa79bbf49694a680316ee74047f45901cd3f8affeaa0a7fda3ea414'
const QUALIFIED_OFFICIAL_V100_SCHEMA = 'c536a35e30f51f681843a2a07a48592cc80e9840abeb7898fcd463297128ccf8'
const QUALIFIED_V110_SCHEMA = '1207fd8203e31503e3cd09ba5b60a959c606ded34a8c8c7774a9e15edc8271ba'
const QUALIFIED_EARLY_V110_SCHEMA = '2504dde08865f758f654d38ae3d972420c28fa60d1f747e92898390455272de6'
const QUALIFIED_OFFICIAL_V100_LAZY_SCHEMA = '29838d67b3b0338b717c7488a7a2841c40fdacbb58598a83358bd73b6bda4673'
const QUALIFIED_V092_LAZY_SCHEMA = '7a34ee78ddace39804d64ce8a42c054f11d9d27a559ff99cbd345921088ba050'
const QUALIFIED_V100_LAZY_SCHEMA = '90ef4323d226be7e5593b8b33c6839656f88c4a5da3d9ebaf9aff9150eb95cb6'
const QUALIFIED_V110_LAZY_SCHEMA = '6482cec23151f65e9fa1b0535cb7f9fa8ab16cfafa7cd264243730f1e54ac7b5'
const QUALIFIED_PRE_V110_SCHEMAS = [QUALIFIED_V100_SCHEMA, QUALIFIED_OFFICIAL_V100_SCHEMA,
  QUALIFIED_OFFICIAL_V100_LAZY_SCHEMA, QUALIFIED_V092_LAZY_SCHEMA, QUALIFIED_V100_LAZY_SCHEMA]
const QUALIFIED_LAZY_SCHEMAS = [QUALIFIED_V092_LAZY_SCHEMA, QUALIFIED_OFFICIAL_V100_LAZY_SCHEMA,
  QUALIFIED_V100_LAZY_SCHEMA, QUALIFIED_V110_LAZY_SCHEMA]
const QUALIFIED_LEGACY_SCHEMAS = [...QUALIFIED_PRE_V110_SCHEMAS, QUALIFIED_V110_SCHEMA, QUALIFIED_V110_LAZY_SCHEMA, QUALIFIED_EARLY_V110_SCHEMA]
const V092_MISSING_REVIEW_COLUMNS = ['source_draft_chapter_number', 'source_draft_version', 'source_draft_status', 'source_content']
const EARLY_V110_TABLES = [
  'blueprints', 'characters', 'contents', 'drafts', 'llm_calls', 'post_process_runs',
  'post_process_steps', 'project_core', 'reviews', 'revisions', 'summary_snapshots',
]
const V100_MISSING_COLUMNS: Record<string, string[]> = {
  characters: ['cs_provenance'], drafts: ['source_dependencies'], summary_snapshots: [
    'character_state_candidates', 'source_finalization_id', 'source_content_hash', 'projection_generation',
  ],
}
export interface ProjectSqliteEvidence {
  schemaVersion: number
  fingerprint: string
  domain: { tableCounts: Record<string, number>; authorContentHash: string }
  preIdentityDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preAssetDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preRecycleDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preContinuityDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preAnnotationDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preAiSourcesDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
  preBlueprintBridgeDomain?: { tableCounts: Record<string, number>; authorContentHash: string }
}
type DomainVariant = 'preIdentityDomain' | 'preAssetDomain' | 'preRecycleDomain' | 'preContinuityDomain' | 'preAnnotationDomain' | 'preAiSourcesDomain' | 'preBlueprintBridgeDomain'
const ALL_DOMAIN_VARIANTS: readonly DomainVariant[] = ['preIdentityDomain', 'preAssetDomain', 'preRecycleDomain', 'preContinuityDomain', 'preAnnotationDomain', 'preAiSourcesDomain', 'preBlueprintBridgeDomain']

function regular(file: string): void {
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('PROJECT_MIGRATION_UNSAFE_FILE')
}
function safeDirectory(directory: string, allowMissing = false): void {
  let parent = path.resolve(directory)
  while (parent !== path.dirname(parent)) {
    let info: fs.Stats
    try { info = fs.lstatSync(parent) } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') { parent = path.dirname(parent); continue }
      throw error
    }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('PROJECT_MIGRATION_UNSAFE_DIRECTORY')
    parent = path.dirname(parent)
  }
}
function sourceFile(file: string): void {
  safeDirectory(path.dirname(file))
  regular(file)
  for (const suffix of ['-wal', '-shm', '-journal']) if (fs.existsSync(file + suffix)) regular(file + suffix)
}
const sqliteSuffixes = ['', '-wal', '-shm', '-journal'] as const
function sourceIdentity(file: string): Record<string, string> {
  sourceFile(file)
  return Object.fromEntries(sqliteSuffixes.filter(suffix => fs.existsSync(file + suffix)).map(suffix =>
    [suffix, createHash('sha256').update(fs.readFileSync(file + suffix)).digest('hex')]))
}
function physicalSnapshot(source: string) {
  const identity = sourceIdentity(source)
  const base = path.join(fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir()), 'VibeCodingScratch', 'ai-novel-writer')
  safeDirectory(base, true)
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'sqlite-read-')), file = path.join(root, 'snapshot.db')
  const unchanged = () => {
    if (JSON.stringify(sourceIdentity(source)) !== JSON.stringify(identity)) throw new Error('PROJECT_MIGRATION_SOURCE_CHANGED')
  }
  try {
    fs.writeFileSync(path.join(root, '.vibe-owner.json'), JSON.stringify({
      owner: 'AI-Novel-Writer SQLite snapshot', sourceProject: path.resolve('.'), createdAt: new Date().toISOString(), ttlHours: 24,
      reason: 'Private physical SQLite read snapshot; rebuilt from source, never a recovery authority.',
      cleanupCommand: `Remove-Item -LiteralPath '${root.replaceAll("'", "''")}' -Recurse -Force`,
    }), { flag: 'wx' })
    for (const suffix of Object.keys(identity)) fs.copyFileSync(source + suffix, file + suffix, fs.constants.COPYFILE_EXCL)
    if (JSON.stringify(sourceIdentity(file)) !== JSON.stringify(identity)) throw new Error('PROJECT_MIGRATION_SOURCE_CHANGED')
    unchanged()
    return { file, identity, unchanged, close: () => fs.rmSync(root, { recursive: true, force: true }) }
  } catch (error) { fs.rmSync(root, { recursive: true, force: true }); throw error }
}
type DomainColumns = { name: string; columns: string[] }[]
const quoteIdentifier = (value: string) => '"' + value.replaceAll('"', '""') + '"'
const M05_ASSET_TABLES = ['character_avatar_assets', 'character_avatar_unresolved'] as const
function domainColumns(db: BetterSqlite3.Database, preIdentity = false, preAsset = false, preRecycle = preIdentity,
  preContinuity = preRecycle, preAnnotation = preContinuity, preAiSources = preAnnotation, preBlueprintBridge = preAiSources): DomainColumns {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  const postLegacyTables = [...M02_AUXILIARY_TABLES, ...M03_REVIEW_CYCLE_TABLES, ...M05_ASSET_TABLES] as readonly string[]
  return tables.filter(({ name }) => (!preAnnotation || name !== 'annotation_history')
    && (!preIdentity || !postLegacyTables.includes(name))
    && (!preAsset || !(M05_ASSET_TABLES as readonly string[]).includes(name))
    && (!preContinuity || !(M08_TABLES as readonly string[]).includes(name))).map(({ name }) => ({ name,
    columns: (db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all() as { name: string }[]).map(column => column.name)
      .filter(column => !preIdentity || name !== 'characters' || !(M02_ADDED_CHARACTER_COLUMNS as readonly string[]).includes(column))
      .filter(column => !preRecycle || logicalTableName(name) !== 'drafts' || !(M07_DRAFT_COLUMNS as readonly string[]).includes(column))
      .filter(column => !preContinuity || name !== 'consistency_exemptions' || !(M08_EXEMPTION_COLUMNS as readonly string[]).includes(column))
      .filter(column => !preAiSources || name !== 'project_core' || !(M10_PROJECT_CORE_COLUMNS as readonly string[]).includes(column))
      .filter(column => !preBlueprintBridge || name !== 'blueprints' || !(M12_BLUEPRINT_COLUMNS as readonly string[]).includes(column)),
  }))
}
function domain(db: BetterSqlite3.Database, selection = domainColumns(db)): ProjectSqliteEvidence['domain'] {
  const tableCounts: Record<string, number> = {}, digest = createHash('sha256')
  for (const { name, columns } of selection) {
    const encoded: string[] = []
    for (const row of db.prepare(`SELECT ${columns.map(quoteIdentifier).join(',')} FROM ${quoteIdentifier(name)}`).safeIntegers().raw().iterate()) {
      encoded.push(JSON.stringify(row, (_key, value: unknown) => typeof value === 'bigint' ? { integer: value.toString() } : value))
    }
    if (!encoded.length) continue
    encoded.sort()
    tableCounts[logicalTableName(name)] = encoded.length
    digest.update(`[${JSON.stringify(logicalTableName(name))},[`)
    encoded.forEach((row, index) => digest.update((index ? ',' : '') + JSON.stringify(row)))
    digest.update(']]')
  }
  return { tableCounts, authorContentHash: digest.digest('hex') }
}
export type ReviewCycleEvidence = 'strict' | 'no-new-failures'
const priorFailures = (db: BetterSqlite3.Database, evidence: ReviewCycleEvidence | undefined) =>
  evidence === 'no-new-failures' ? priorReviewCycleFailures(db) : undefined
function inspect(db: BetterSqlite3.Database, registry: MigrationRegistry, targetVersion?: number, accepted?: AcceptedReviewCycleFailures,
  variants = ALL_DOMAIN_VARIANTS): ProjectSqliteEvidence {
  const adapter = new SqliteSchemaAdapter(db, accepted)
  const result = targetVersion === undefined ? probeSchema(adapter, registry) : verifySchema(adapter, registry, targetVersion)
  const want = (variant: DomainVariant, since: number) => result.version >= since && variants.includes(variant)
  return { schemaVersion: result.version, fingerprint: result.fingerprint, domain: domain(db),
    ...(want('preIdentityDomain', 3) ? { preIdentityDomain: domain(db, domainColumns(db, true)) } : {}),
    ...(want('preAssetDomain', 6) ? { preAssetDomain: domain(db, domainColumns(db, false, true)) } : {}),
    ...(want('preRecycleDomain', 8) ? { preRecycleDomain: domain(db, domainColumns(db, false, false, true)) } : {}),
    ...(want('preContinuityDomain', 9) ? { preContinuityDomain: domain(db, domainColumns(db, false, false, false, true)) } : {}),
    ...(want('preAnnotationDomain', 10) ? { preAnnotationDomain: domain(db, domainColumns(db, false, false, false, false, true)) } : {}),
    ...(want('preAiSourcesDomain', 11) ? { preAiSourcesDomain: domain(db, domainColumns(db, false, false, false, false, false, true)) } : {}),
    ...(want('preBlueprintBridgeDomain', 13) ? { preBlueprintBridgeDomain: domain(db, domainColumns(db, false, false, false, false, false, false, true)) } : {}) }
}
function qualifiedLegacySource(db: BetterSqlite3.Database): string | null {
  const adapter = new SqliteSchemaAdapter(db)
  const fingerprint = adapter.readSchemaFingerprint()
  return adapter.readUserVersion() === 0 && QUALIFIED_LEGACY_SCHEMAS.includes(fingerprint)
    && adapter.integrityCheck() && adapter.foreignKeyCheck() ? fingerprint : null
}
function inspectSource(db: BetterSqlite3.Database, registry: MigrationRegistry, allowLegacy: boolean, variants?: readonly DomainVariant[]): ProjectSqliteEvidence {
  const fingerprint = allowLegacy && qualifiedLegacySource(db)
  return fingerprint
    ? { schemaVersion: 0, fingerprint, domain: domain(db) }
    : inspect(db, registry, undefined, undefined, variants)
}
function copyQualifiedLegacy(source: BetterSqlite3.Database, staging: BetterSqlite3.Database, sourceColumns: DomainColumns, fingerprint: string): void {
  initializeLegacyBaselineSchema(staging)
  const v092 = fingerprint === QUALIFIED_V092_LAZY_SCHEMA
  if (QUALIFIED_LAZY_SCHEMAS.includes(fingerprint)) ensureBaselineBlueprintTables(staging)
  const targetColumns = domainColumns(staging)
  const columnSets = (tables: DomainColumns) => tables.map(({ name, columns }) => [name, [...columns].sort()])
  const missingColumns = v092 ? { ...V100_MISSING_COLUMNS,
    reviews: V092_MISSING_REVIEW_COLUMNS, revisions: V092_MISSING_REVIEW_COLUMNS } : V100_MISSING_COLUMNS
  const expectedColumns = QUALIFIED_PRE_V110_SCHEMAS.includes(fingerprint) ? targetColumns
    .filter(({ name }) => name !== 'continuity_projection_meta' && (!v092 || name !== 'recovery_candidates'))
    .map(({ name, columns }) => ({ name, columns: columns.filter(column => !missingColumns[name]?.includes(column)) })) : targetColumns
  const earlyV110 = fingerprint === QUALIFIED_EARLY_V110_SCHEMA
  const expectedEarlyTables = [...EARLY_V110_TABLES].sort()
  const actualEarlyTables = sourceColumns.map(({ name }) => name)
  const targetByName = new Map(targetColumns.map(({ name, columns }) => [name, new Set(columns)]))
  if (earlyV110
    ? (JSON.stringify(actualEarlyTables) !== JSON.stringify(expectedEarlyTables)
      || sourceColumns.some(({ name, columns }) => columns.some(column => !targetByName.get(name)?.has(column))))
    : JSON.stringify(columnSets(sourceColumns)) !== JSON.stringify(columnSets(expectedColumns))) {
    throw new Error('PROJECT_MIGRATION_LEGACY_SCHEMA_MISMATCH')
  }
  staging.transaction(() => {
    staging.pragma('defer_foreign_keys = ON')
    staging.exec('DELETE FROM character_roster_meta; DELETE FROM continuity_projection_meta; DELETE FROM text_metric_versions')
    for (const { name, columns } of sourceColumns) {
      const table = quoteIdentifier(name), names = columns.map(quoteIdentifier)
      const read = source.prepare(`SELECT rowid,${names.join(',')} FROM ${table} ORDER BY rowid`).safeIntegers().raw()
      const write = staging.prepare(`INSERT INTO ${table}(rowid,${names.join(',')}) VALUES(${Array(columns.length + 1).fill('?').join(',')})`)
      for (const row of read.iterate() as IterableIterator<unknown[]>) write.run(...row)
      const rowids = (db: BetterSqlite3.Database) => {
        const digest = createHash('sha256')
        for (const id of db.prepare(`SELECT rowid FROM ${table} ORDER BY rowid`).safeIntegers().pluck().iterate()) {
          digest.update(`${id}\n`)
        }
        return digest.digest('hex')
      }
      if (rowids(source) !== rowids(staging)) throw new Error('PROJECT_MIGRATION_SQLITE_CONTENT_CHANGED')
    }
    staging.exec('DELETE FROM sqlite_sequence')
    const insertSequence = staging.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)')
    for (const row of source.prepare('SELECT name,seq FROM sqlite_sequence').safeIntegers().iterate() as IterableIterator<{ name: string; seq: bigint }>) {
      insertSequence.run(row.name, row.seq)
    }
    if ((staging.pragma('foreign_key_check') as unknown[]).length) throw new Error('PROJECT_MIGRATION_SQLITE_CONTENT_CHANGED')
  })()
}
export function probeProjectSqlite(options: { databasePath: string; registry?: MigrationRegistry; variants?: readonly DomainVariant[] }): ProjectSqliteEvidence {
  const snapshot = physicalSnapshot(options.databasePath)
  try {
    const db = new Database(snapshot.file, { readonly: true, fileMustExist: true })
    db.pragma('foreign_keys = ON')
    try {
      const result = inspectSource(db, options.registry ?? getDesktopMigrationRegistry(), !options.registry, options.variants); snapshot.unchanged(); return result
    } finally { db.close() }
  } finally { snapshot.close() }
}
export function verifyProjectSqlite(options: {
  databasePath: string; registry?: MigrationRegistry; targetVersion?: number; evidence?: ReviewCycleEvidence
}): ProjectSqliteEvidence {
  const snapshot = physicalSnapshot(options.databasePath)
  try {
    const db = new Database(snapshot.file, { readonly: true, fileMustExist: true })
    db.pragma('foreign_keys = ON')
    try {
      const result = inspect(db, options.registry ?? getDesktopMigrationRegistry(), options.targetVersion ?? CURRENT_DESKTOP_SCHEMA_VERSION,
        priorFailures(db, options.evidence)?.accepted)
      snapshot.unchanged(); return result
    } finally { db.close() }
  } finally { snapshot.close() }
}
export async function backupProjectSqlite(options: {
  sourceDatabasePath: string; targetDatabasePath: string; registry?: MigrationRegistry; targetVersion?: number; evidence?: ReviewCycleEvidence
}): Promise<ProjectSqliteEvidence> {
  const sourcePath = path.resolve(options.sourceDatabasePath), targetPath = path.resolve(options.targetDatabasePath)
  if (sourcePath === targetPath || fs.existsSync(targetPath)) throw new Error('PROJECT_MIGRATION_TARGET_EXISTS')
  safeDirectory(path.dirname(targetPath))
  sourceFile(sourcePath)
  const registry = options.registry ?? getDesktopMigrationRegistry()
  const targetVersion = options.targetVersion ?? CURRENT_DESKTOP_SCHEMA_VERSION
  const snapshot = physicalSnapshot(sourcePath)
  let source: BetterSqlite3.Database | undefined
  try {
    source = new Database(snapshot.file, { readonly: true, fileMustExist: true })
    source.pragma('foreign_keys = ON')
    const columnsBefore = domainColumns(source)
    const before = inspectSource(source, registry, !options.registry, [])
    const legacySchema = !options.registry && QUALIFIED_LEGACY_SCHEMAS.includes(before.fingerprint)
    const accepted = priorFailures(source, options.evidence)?.accepted
    const fd = fs.openSync(targetPath, 'wx', 0o600); fs.closeSync(fd)
    if (!legacySchema) await source.backup(targetPath)
    regular(targetPath)
    const staging = new Database(targetPath, { fileMustExist: true })
    try {
      staging.pragma('foreign_keys = ON')
      if (legacySchema) {
        copyQualifiedLegacy(source, staging, columnsBefore, before.fingerprint)
        inspect(staging, registry, 0)
      }
      if (before.schemaVersion !== targetVersion) migrateSchema(new SqliteSchemaAdapter(staging, accepted), registry, targetVersion)
      if (JSON.stringify(before.domain) !== JSON.stringify(domain(staging, columnsBefore))) throw new Error('PROJECT_MIGRATION_SQLITE_CONTENT_CHANGED')
      if (legacySchema) {
        initializeCharacterRosterMetadata(staging)
        staging.exec("INSERT OR IGNORE INTO continuity_projection_meta (id) VALUES ('main')")
      }
      const after = inspect(staging, registry, targetVersion, accepted)
      snapshot.unchanged()
      staging.pragma('wal_checkpoint(TRUNCATE)')
      const fd = fs.openSync(targetPath, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      return after
    } finally { staging.close() }
  } finally { source?.close(); snapshot.close() }
}

export async function snapshotProjectSqlite(options: {
  sourceDatabasePath: string
  targetDatabasePath: string
  sourceIdentity: Pick<fs.BigIntStats, 'dev' | 'ino'>
}): Promise<void> {
  const sourcePath = path.resolve(options.sourceDatabasePath), targetPath = path.resolve(options.targetDatabasePath)
  const assertPinned = () => {
    sourceFile(sourcePath)
    const info = fs.lstatSync(sourcePath, { bigint: true })
    if (info.dev !== options.sourceIdentity.dev || info.ino !== options.sourceIdentity.ino) throw new Error('PROJECT_MIGRATION_SOURCE_CHANGED')
  }
  assertPinned()
  const fd = fs.openSync(targetPath, 'wx', 0o600); fs.closeSync(fd)
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true })
  try {
    await source.backup(targetPath, { progress: () => 0x7fffffff })
    assertPinned()
  } finally { source.close() }
  regular(targetPath)
}

export interface SqliteContentIdentity { database: string; wal: string }
const EMPTY_SHA256 = createHash('sha256').digest('hex')
const contentIdentity = (hashes: Record<string, string>): SqliteContentIdentity =>
  ({ database: hashes[''], wal: hashes['-wal'] ?? EMPTY_SHA256 })
export function readSqliteContentIdentity(file: string): SqliteContentIdentity { return contentIdentity(sourceIdentity(file)) }

function currentSnapshotIdentity(databasePath: string): SqliteContentIdentity | undefined {
  const snapshot = physicalSnapshot(databasePath)
  try {
    const db = new Database(snapshot.file, { readonly: true, fileMustExist: true })
    try {
      if (new SqliteSchemaAdapter(db).readUserVersion() !== CURRENT_DESKTOP_SCHEMA_VERSION) {
        if (db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get() === undefined) throw new Error('PROJECT_OPEN_EMPTY')
        return undefined
      }
      snapshot.unchanged()
      return contentIdentity(snapshot.identity)
    } finally { db.close() }
  } finally { snapshot.close() }
}

export function verifyOpenedSchema(db: BetterSqlite3.Database): void {
  const probe = probeSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry())
  if (probe.version !== CURRENT_DESKTOP_SCHEMA_VERSION) throw new SchemaMigrationError('SCHEMA_VERSION_MISMATCH')
  if (!verifyM02CharacterRows(db) || !verifyM07ChapterRecycle(db)) {
    throw new SchemaMigrationError('MIGRATION_VERIFICATION_FAILED')
  }
}

function verifyLiveSchema(databasePath: string): void {
  const reader = new Database(databasePath, { readonly: true, fileMustExist: true })
  try {
    reader.pragma('foreign_keys = ON')
    verifyOpenedSchema(reader)
  } finally { reader.close() }
}

export function openProjectSqlite(options: { databasePath: string }): SqliteContentIdentity {
  if (!fs.existsSync(options.databasePath)) throw new Error('PROJECT_OPEN_EMPTY')
  let identity = currentSnapshotIdentity(options.databasePath)
  if (!identity) {
    upgradeProjectSqlite({ databasePath: options.databasePath, evidence: 'no-new-failures' })
    identity = currentSnapshotIdentity(options.databasePath)
    if (!identity) throw new SchemaMigrationError('SCHEMA_VERSION_MISMATCH')
  }
  verifyLiveSchema(options.databasePath)
  return identity
}

export function upgradeProjectSqlite(options: { databasePath: string; registry?: MigrationRegistry; evidence?: ReviewCycleEvidence }): ProjectSqliteEvidence {
  const registry = options.registry ?? getDesktopMigrationRegistry()
  const before = probeProjectSqlite({ databasePath: options.databasePath, registry, variants: [] })
  if (before.schemaVersion === CURRENT_DESKTOP_SCHEMA_VERSION) return verifyProjectSqlite({ ...options, registry })
  if (before.schemaVersion < 1) throw new Error('CANONICAL_SCHEMA_UPGRADE_UNSUPPORTED')
  sourceFile(options.databasePath)
  const database = new Database(options.databasePath, { fileMustExist: true })
  try {
    database.pragma('foreign_keys = ON')
    const prior = priorFailures(database, options.evidence), accepted = prior?.accepted
    const current = inspect(database, registry, before.schemaVersion, accepted, [])
    prior?.freezeIfUnread()
    if (current.fingerprint !== before.fingerprint || JSON.stringify(current.domain) !== JSON.stringify(before.domain)) throw new Error('PROJECT_MIGRATION_SOURCE_CHANGED')
    return database.transaction(() => {
      const columnsBefore = domainColumns(database)
      migrateSchema(new SqliteSchemaAdapter(database, accepted), registry, CURRENT_DESKTOP_SCHEMA_VERSION)
      const after = inspect(database, registry, CURRENT_DESKTOP_SCHEMA_VERSION, accepted, [])
      const unchanged = isDeepStrictEqual(columnsBefore, domainColumns(database)) ? after.domain : domain(database, columnsBefore)
      if (JSON.stringify(before.domain) !== JSON.stringify(unchanged)) throw new Error('PROJECT_MIGRATION_SQLITE_CONTENT_CHANGED')
      return after
    }).immediate()
  } finally { database.close() }
}
