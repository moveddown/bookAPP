import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { initializeLegacyBaselineSchema } from '../baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../desktop-registry'
import { M12_BLUEPRINT_COLUMNS } from '../m12-blueprint-bridge'
import { migrateSchema } from '../runner'
import { SqliteSchemaAdapter } from '../sqlite-schema-adapter'
import { openProjectSqlite } from '../../services/sqlite-project-migration'
import fieldPolicy from '../../services/portable-project-field-policy.json'
import { BLUEPRINT_BRIDGE_FIELDS } from '../../../src/shared/blueprint-bridge-fields'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function schema12Book(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm12-'))
  roots.push(root)
  const file = path.join(root, 'project.db')
  const db = new Database(file)
  try {
    db.pragma('foreign_keys=ON')
    db.transaction(() => initializeLegacyBaselineSchema(db))()
    migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), 12)
    db.prepare(`INSERT INTO blueprints(chapter_number,title,role,purpose,key_events,characters,suspense_hook,user_guidance,notes,notes_updated_at)
      VALUES(1,'渡口','发展','会合','林舟找到船票','["林舟","苏晚"]','背面的名字','克制','要点','2026-11-01 08:00:00'),
            (2,'南下','高潮','','','[]','','','','')`).run()
  } finally { db.close() }
  return file
}

describe('M12 blueprint bridge columns', () => {
  it('upgrades a schema 12 book on open: the four fields are empty and every other blueprint value is unchanged', () => {
    const file = schema12Book()
    const before = new Database(file, { readonly: true })
    const rows = before.prepare('SELECT * FROM blueprints ORDER BY chapter_number').all() as Record<string, unknown>[]
    before.close()

    openProjectSqlite({ databasePath: file })

    const after = new Database(file, { readonly: true })
    try {
      expect(after.pragma('user_version', { simple: true })).toBe(CURRENT_DESKTOP_SCHEMA_VERSION)
      expect(after.prepare('SELECT * FROM blueprints ORDER BY chapter_number').all()).toEqual(rows.map(row => ({
        ...row, start_state: '', end_state: '', must_avoid: '', pov_character: '',
      })))
    } finally { after.close() }
  })

  it('adds exactly the columns the field registry and the portable policy name', () => {
    expect([...M12_BLUEPRINT_COLUMNS].sort()).toEqual(BLUEPRINT_BRIDGE_FIELDS.map(field => field.column).sort())
    expect(fieldPolicy.m12Fields).toEqual(M12_BLUEPRINT_COLUMNS.map(column => `blueprints.${column}`))
  })
})
