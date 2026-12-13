import { getProjectDb } from '../database'

export class ContentRepository {
    static create(body: string, db = getProjectDb()): number {
        if (!db) throw new Error('PROJECT_NOT_OPEN')

        const result = db.prepare(`
      INSERT INTO contents (body) VALUES (?)
    `).run(body)

        return Number(result.lastInsertRowid)
    }

    static getBody(id: number, db = getProjectDb()): string | null {
        if (!db) return null

        const row = db.prepare(`
      SELECT body FROM contents WHERE id = ?
    `).get(id) as { body: string } | undefined

        return row?.body ?? null
    }

    static updateBody(id: number, body: string): void {
        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      UPDATE contents SET body = ? WHERE id = ?
    `).run(body, id)
    }

    static delete(id: number): void {
        const db = getProjectDb()
        if (!db) return

        db.prepare('DELETE FROM contents WHERE id = ?').run(id)
    }
}
