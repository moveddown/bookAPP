import type BetterSqlite3 from 'better-sqlite3'

export function nextDraftVersion(db: BetterSqlite3.Database, chapterNumber: number): number {
  const max = db.prepare('SELECT MAX(version) FROM drafts_all WHERE chapter_number = ?').pluck().get(chapterNumber) as number | null
  return (max ?? 0) + 1
}
