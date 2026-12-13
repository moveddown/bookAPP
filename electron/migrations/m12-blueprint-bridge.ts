import type Database from 'better-sqlite3'
import type { MigrationImplementation, SchemaReader } from './registry'

export const M12_BLUEPRINT_COLUMNS = Object.freeze(['start_state', 'end_state', 'must_avoid', 'pov_character'] as const)

export const M12_BLUEPRINT_BRIDGE_SQL = `
ALTER TABLE blueprints ADD COLUMN start_state TEXT NOT NULL DEFAULT '';
ALTER TABLE blueprints ADD COLUMN end_state TEXT NOT NULL DEFAULT '';
ALTER TABLE blueprints ADD COLUMN must_avoid TEXT NOT NULL DEFAULT '';
ALTER TABLE blueprints ADD COLUMN pov_character TEXT NOT NULL DEFAULT '';
`

export function applyM12BlueprintBridge(db: Database.Database): void {
  if (!db.inTransaction) throw new Error('M12_MIGRATION_TRANSACTION_REQUIRED')
  db.exec(M12_BLUEPRINT_BRIDGE_SQL)
}

export function createM12Migration(deps: { database(reader: SchemaReader): Database.Database; verifyKnownSchema(reader: SchemaReader): boolean }): MigrationImplementation {
  return { id: 'M12', from: 12, to: 13, owner: 'blueprint-bridge',
    migrate: reader => applyM12BlueprintBridge(deps.database(reader)), verify: reader => deps.verifyKnownSchema(reader) }
}
