import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import type BetterSqlite3 from 'better-sqlite3'

import { getProjectDb } from '../../database'
import { BlueprintRepository, type BlueprintData } from '../blueprint-repository'
import { parseBlueprintSemanticResponseText } from '../../../src/shared/blueprint-semantic-contract'

vi.mock('../../database', () => ({
  getProjectDb: vi.fn(),
}))

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

const blueprint: BlueprintData = {
  chapterNumber: 1,
  title: '启程',
  role: '建置',
  purpose: '引出主角目标',
  keyEvents: '主角发现异常',
  characters: ['主角'],
  suspenseHook: '门外传来敲门声',
  userGuidance: '',
  notes: '',
  notesUpdatedAt: '',
}

function blueprintFor(chapterNumber: number): BlueprintData {
  return {
    ...blueprint,
    chapterNumber,
    title: `第${chapterNumber}章`,
    purpose: `推进第${chapterNumber}章`,
    keyEvents: `第${chapterNumber}章发生关键事件`,
  }
}

function createBlueprintDb(filename: string | Buffer = ':memory:'): BetterSqlite3.Database {
  const db = new Database(filename)
  db.exec(`
    CREATE TABLE IF NOT EXISTS blueprints (
      chapter_number INTEGER PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      role TEXT DEFAULT '',
      purpose TEXT DEFAULT '',
      key_events TEXT DEFAULT '',
      characters TEXT DEFAULT '[]',
      suspense_hook TEXT DEFAULT '',
      user_guidance TEXT DEFAULT '',
      start_state TEXT NOT NULL DEFAULT '',
      end_state TEXT NOT NULL DEFAULT '',
      must_avoid TEXT NOT NULL DEFAULT '',
      pov_character TEXT NOT NULL DEFAULT '',
      notes TEXT DEFAULT '',
      notes_updated_at TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS project_core (
      id TEXT PRIMARY KEY,
      characters_arch TEXT DEFAULT ''
    );
    INSERT OR IGNORE INTO project_core (id, characters_arch) VALUES ('main', '');
    CREATE TABLE IF NOT EXISTS characters (
      name TEXT PRIMARY KEY,
      role TEXT DEFAULT 'supporting',
      gender TEXT DEFAULT '', age TEXT DEFAULT '', appearance TEXT DEFAULT '',
      personality TEXT DEFAULT '', background TEXT DEFAULT '', abilities TEXT DEFAULT '',
      motivation TEXT DEFAULT '', relationships TEXT DEFAULT '', arc TEXT DEFAULT '', notes TEXT DEFAULT '',
      cs_location TEXT DEFAULT '', cs_power_level TEXT DEFAULT '', cs_physical_state TEXT DEFAULT '',
      cs_mental_state TEXT DEFAULT '', cs_key_items TEXT DEFAULT '', cs_recent_events TEXT DEFAULT '',
      cs_updated_at_chapter INTEGER DEFAULT NULL,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
  `)
  return db
}

beforeEach(() => {
  vi.mocked(getProjectDb).mockReturnValue(null)
})

describe('BlueprintRepository without an opened project DB', () => {
  it('throws for getAll', () => {
    expect(() => BlueprintRepository.getAll()).toThrow('PROJECT_NOT_OPEN')
  })

  it('throws for getByChapter', () => {
    expect(() => BlueprintRepository.getByChapter(1)).toThrow('PROJECT_NOT_OPEN')
  })

  it('throws for count', () => {
    expect(() => BlueprintRepository.count()).toThrow('PROJECT_NOT_OPEN')
  })

  it('throws for upsert', () => {
    expect(() => BlueprintRepository.upsert(blueprint)).toThrow('PROJECT_NOT_OPEN')
  })

  it('throws for upsertMany', () => {
    expect(() => BlueprintRepository.upsertMany([blueprint])).toThrow('PROJECT_NOT_OPEN')
  })
})

describe('BlueprintRepository reads rows with NULL columns', () => {
  it('returns empty text and no characters for NULL columns or unparsable characters, and keeps stored values', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    db.prepare(`
      INSERT INTO blueprints (chapter_number, title, role, purpose, key_events, characters,
        suspense_hook, user_guidance, notes, notes_updated_at)
      VALUES (1, '旧港', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
             (2, '北堤', '发展', '推进', '事件', '["林岚"]', '钩子', '只写雨夜', '要点', '2026-10-01 08:00:00'),
             (3, '灯塔', '', '', '', '林岚', '', '', '', '')
    `).run()
    const nullRow = {
      chapterNumber: 1, title: '旧港', role: '', purpose: '', keyEvents: '', characters: [],
      suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
    }
    const filledRow = {
      chapterNumber: 2, title: '北堤', role: '发展', purpose: '推进', keyEvents: '事件', characters: ['林岚'],
      suspenseHook: '钩子', userGuidance: '只写雨夜', notes: '要点', notesUpdatedAt: '2026-10-01 08:00:00',
    }

    const unparsedCharactersRow = {
      chapterNumber: 3, title: '灯塔', role: '', purpose: '', keyEvents: '', characters: [],
      suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
    }

    expect(BlueprintRepository.getAll()).toEqual([nullRow, filledRow, unparsedCharactersRow])
    expect(BlueprintRepository.getByChapter(1)).toEqual(nullRow)
  })
})

describe('BlueprintRepository range commit', () => {
  it('guards a new formal effect inside its transaction and keeps acknowledged replay read-only', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const request = { mode: 'replace-range' as const, operationId: 'main-guarded', startChapter: 1, endChapter: 1, blueprints: [blueprintFor(1)] }
    try {
      const refuse = () => { expect(db.inTransaction).toBe(true); throw new Error('GENERATION_SOURCE_CHANGED') }
      expect(() => BlueprintRepository.commitRange(request, refuse)).toThrow('GENERATION_SOURCE_CHANGED')
      expect(BlueprintRepository.count()).toBe(0)
      expect(db.prepare('SELECT COUNT(*) FROM blueprint_commit_operations').pluck().get()).toBe(0)
      const allow = vi.fn(() => expect(db.inTransaction).toBe(true))
      expect(BlueprintRepository.commitRange(request, allow).idempotent).toBe(false)
      db.prepare("UPDATE blueprints SET title='作者后来编辑的标题' WHERE chapter_number=1").run()
      const replay = BlueprintRepository.commitRange(request, refuse)
      expect(replay.idempotent).toBe(true)
      expect(replay.snapshot[0].title).toBe('作者后来编辑的标题')
      expect(allow).toHaveBeenCalledTimes(1)
    } finally { db.close() }
  })
  it('commits one exact logical range and returns its transaction readback receipt', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)

    try {
      const receipt = BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-run-1',
        startChapter: 1,
        endChapter: 3,
        blueprints: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
      })

      expect(receipt).toMatchObject({
        mode: 'replace-range',
        operationId: 'directory-run-1',
        startChapter: 1,
        endChapter: 3,
        chapterNumbers: [1, 2, 3],
        snapshot: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
        characterSyncInput: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
        idempotent: false,
        characterSyncOperation: {
          operationId: 'blueprint-sync-directory-run-1',
          blueprintCommitOperationId: 'directory-run-1',
          status: 'pending',
          startChapter: 1,
          endChapter: 3,
          characterSyncInput: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
        },
      })
      expect(receipt.payloadHash).toMatch(/^[a-f0-9]{64}$/u)
      expect(BlueprintRepository.getAll()).toEqual(receipt.snapshot)
    } finally {
      db.close()
    }
  })

  it('keeps existing author guidance and chapter notes when a range is regenerated', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const authored = { userGuidance: '第一章务必压住主角的情绪', notes: '定稿要点：主角收到了信', notesUpdatedAt: '2026-10-20 08:00:00' }
    const regenerated = (chapterNumber: number) => ({ ...blueprintFor(chapterNumber), title: `新第${chapterNumber}章`, keyEvents: `重写后的第${chapterNumber}章事件` })

    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), ...authored })
      BlueprintRepository.upsert({ ...blueprintFor(2), userGuidance: '旧的作者指导' })
      const request = {
        mode: 'full' as const,
        operationId: 'directory-regenerate-front',
        startChapter: 1,
        endChapter: 3,
        blueprints: [regenerated(1), { ...regenerated(2), userGuidance: '恢复稿里作者新填的指导' }, regenerated(3)],
      }
      const expected = [
        { ...regenerated(1), ...authored },
        { ...regenerated(2), userGuidance: '恢复稿里作者新填的指导' },
        regenerated(3),
      ]

      const receipt = BlueprintRepository.commitRange(request)

      expect(BlueprintRepository.getAll()).toEqual(expected)
      expect(receipt.snapshot).toEqual(expected)
      expect(receipt.characterSyncInput).toEqual(expected)
      expect(BlueprintRepository.getCommittedRangeOperation(request.operationId)?.characterSyncInput).toEqual(expected)
      const replay = BlueprintRepository.commitRange(request)
      expect(replay).toMatchObject({ idempotent: true, payloadHash: receipt.payloadHash, snapshot: expected, characterSyncInput: expected })
    } finally {
      db.close()
    }
  })

  it('normalizes NULL author fields to empty strings while keeping non-empty ones on regeneration', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)

    try {
      db.prepare(`
        INSERT INTO blueprints (chapter_number, title, user_guidance, notes, notes_updated_at)
        VALUES (1, '旧标题', NULL, '定稿要点', NULL)
      `).run()
      const regenerated = { ...blueprintFor(1), title: '新标题' }

      const receipt = BlueprintRepository.commitRange({
        mode: 'replace-range', operationId: 'directory-regenerate-null-fields', startChapter: 1, endChapter: 1, blueprints: [regenerated],
      })

      const expected = { ...regenerated, userGuidance: '', notes: '定稿要点', notesUpdatedAt: '' }
      expect(BlueprintRepository.getAll()).toEqual([expected])
      expect(receipt.characterSyncInput).toEqual([expected])
    } finally {
      db.close()
    }
  })

  it('treats omitted author fields as empty and keeps chapter notes paired with their timestamp', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const stored = { userGuidance: '保留的指导', notes: '定稿后生成的要点', notesUpdatedAt: '2026-10-20 08:00:00' }

    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), ...stored })
      BlueprintRepository.upsert({ ...blueprintFor(2), ...stored })
      const omitted: Partial<BlueprintData> = blueprintFor(1)
      delete omitted.userGuidance
      delete omitted.notes
      delete omitted.notesUpdatedAt
      const handWritten = { ...blueprintFor(2), notes: '作者在恢复稿里手写的要点' }
      const fresh: Partial<BlueprintData> = blueprintFor(3)
      delete fresh.userGuidance

      BlueprintRepository.commitRange({
        mode: 'replace-range', operationId: 'directory-regenerate-omitted-fields', startChapter: 1, endChapter: 3,
        blueprints: [omitted as BlueprintData, handWritten, fresh as BlueprintData],
      })

      expect(BlueprintRepository.getAll()).toEqual([
        { ...blueprintFor(1), ...stored },
        { ...handWritten, userGuidance: stored.userGuidance, notesUpdatedAt: '' },
        blueprintFor(3),
      ])
    } finally {
      db.close()
    }
  })

  it('keeps existing chapter notes when a payload carries only a notes timestamp', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const stored = { notes: '作者手写的要点', notesUpdatedAt: '2026-10-20 08:00:00' }

    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), ...stored })

      BlueprintRepository.commitRange({
        mode: 'replace-range', operationId: 'directory-regenerate-timestamp-only', startChapter: 1, endChapter: 1,
        blueprints: [{ ...blueprintFor(1), notesUpdatedAt: '2026-10-25 09:00:00' }],
      })

      expect(BlueprintRepository.getAll()).toEqual([{ ...blueprintFor(1), ...stored }])
    } finally {
      db.close()
    }
  })

  it('preserves parsed full names, candidates, and relationship text across SQLite restart', () => {
    let db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const longName = '亚历山德拉'.repeat(7) + '完整姓名尾部'
    const longRelation = '双方因旧日的承诺继续合作，但仍在追查失踪的证人。'.repeat(5) + '尾部事实：她已经撤销授权。'

    try {
      const parsed = parseBlueprintSemanticResponseText(JSON.stringify({ blueprints: [{
        ...blueprintFor(1),
        characters: [longName, '周砚'],
        newCharacterCandidates: [{ name: longName, role: 'supporting' }],
        relationships: [{ from: longName, to: '周砚', relation: longRelation }],
      }] }), [1])
      BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-full-character-facts',
        startChapter: 1,
        endChapter: 1,
        blueprints: parsed.map(item => ({ ...item, userGuidance: '', notes: '', notesUpdatedAt: '' })),
      })
      const image = db.serialize()
      db.close()
      db = createBlueprintDb(image)
      vi.mocked(getProjectDb).mockReturnValue(db)

      expect(BlueprintRepository.getCommittedRangeOperation('directory-full-character-facts')).toMatchObject({
        snapshot: [{
          characters: [longName, '周砚'],
          newCharacterCandidates: [{ name: longName, role: 'supporting' }],
          relationshipHints: [{ from: longName, to: '周砚', relation: longRelation }],
        }],
      })
    } finally {
      if (db.open) db.close()
    }
  })

  it('rolls back the whole logical range when transaction readback does not match', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    db.prepare(`
      CREATE TRIGGER rewrite_second_blueprint
      AFTER INSERT ON blueprints
      WHEN NEW.chapter_number = 2
      BEGIN
        UPDATE blueprints SET title = '数据库改写' WHERE chapter_number = 2;
      END
    `).run()

    try {
      expect(() => BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-run-rollback',
        startChapter: 1,
        endChapter: 3,
        blueprints: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
      })).toThrow('BLUEPRINT_COMMIT_READ_BACK_FAILED')
      expect(BlueprintRepository.getAll()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('rejects missing, duplicate, and out-of-range coverage before opening a transaction', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)

    try {
      for (const blueprints of [
        [blueprintFor(1), blueprintFor(3)],
        [blueprintFor(1), blueprintFor(2), blueprintFor(2)],
        [blueprintFor(1), blueprintFor(2), blueprintFor(4)],
      ]) {
        expect(() => BlueprintRepository.commitRange({
          mode: 'replace-range',
          operationId: 'directory-run-invalid',
          startChapter: 1,
          endChapter: 3,
          blueprints,
        })).toThrow('BLUEPRINT_COMMIT_RANGE_INCOMPLETE')
      }
      expect(BlueprintRepository.getAll()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('rejects a non-positive chapter range before any write', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)

    try {
      expect(() => BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-run-invalid-range',
        startChapter: 0,
        endChapter: 1,
        blueprints: [blueprintFor(0), blueprintFor(1)],
      })).toThrow('BLUEPRINT_COMMIT_RANGE_INVALID')
      expect(BlueprintRepository.getAll()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('full mode removes old blueprints outside the newly committed complete range', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    BlueprintRepository.upsertMany([1, 2, 3, 4, 5].map(blueprintFor))

    try {
      const receipt = BlueprintRepository.commitRange({
        mode: 'full',
        operationId: 'directory-full-3',
        startChapter: 1,
        endChapter: 3,
        blueprints: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
      })

      expect(receipt.mode).toBe('full')
      expect(BlueprintRepository.getAll().map(item => item.chapterNumber)).toEqual([1, 2, 3])
    } finally {
      db.close()
    }
  })

  it('rolls back full-mode outside-range deletion when readback validation fails', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const original = [1, 2, 3, 4, 5].map(chapterFor => ({
      ...blueprintFor(chapterFor),
      title: `原第${chapterFor}章`,
    }))
    BlueprintRepository.upsertMany(original)
    db.prepare(`
      CREATE TRIGGER rewrite_full_second_blueprint
      AFTER UPDATE ON blueprints
      WHEN NEW.chapter_number = 2
      BEGIN
        UPDATE blueprints SET title = '数据库改写' WHERE chapter_number = 2;
      END
    `).run()

    try {
      expect(() => BlueprintRepository.commitRange({
        mode: 'full',
        operationId: 'directory-full-rollback',
        startChapter: 1,
        endChapter: 3,
        blueprints: [blueprintFor(1), blueprintFor(2), blueprintFor(3)],
      })).toThrow('BLUEPRINT_COMMIT_READ_BACK_FAILED')
      expect(BlueprintRepository.getAll()).toEqual(original)
    } finally {
      db.close()
    }
  })

  it('replace-range mode changes only the exact range and preserves outside chapters', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    BlueprintRepository.upsertMany([1, 2, 3, 4, 5].map(blueprintFor))
    const replacements = [2, 3].map(chapterNumber => blueprintFor(chapterNumber))
      .map(item => ({ ...item, title: `${item.title}（替换）` }))

    try {
      BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-range-2-3',
        startChapter: 2,
        endChapter: 3,
        blueprints: replacements,
      })

      expect(BlueprintRepository.getAll().map(item => item.title)).toEqual([
        '第1章',
        '第2章（替换）',
        '第3章（替换）',
        '第4章',
        '第5章',
      ])
    } finally {
      db.close()
    }
  })

  it('replays the same operation and payload idempotently but rejects payload reuse', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    const request = {
      mode: 'replace-range' as const,
      operationId: 'directory-replay',
      startChapter: 1,
      endChapter: 2,
      blueprints: [
        blueprintFor(1),
        { ...blueprintFor(2), relationshipHints: [{ from: '甲', to: '乙', relation: '同盟' }] },
      ],
    }

    try {
      const first = BlueprintRepository.commitRange(request)
      const replay = BlueprintRepository.commitRange(request)

      expect(first.idempotent).toBe(false)
      expect(replay).toMatchObject({
        operationId: request.operationId,
        payloadHash: first.payloadHash,
        idempotent: true,
        chapterNumbers: [1, 2],
        characterSyncInput: request.blueprints,
      })
      expect(() => BlueprintRepository.commitRange({
        ...request,
        blueprints: [blueprintFor(1), { ...blueprintFor(2), title: '冲突载荷' }],
      })).toThrow('BLUEPRINT_OPERATION_CONFLICT')
    } finally {
      db.close()
    }
  })

  it('persists a pending character-sync operation across restart', () => {
    let db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)

    try {
      const committed = BlueprintRepository.commitRange({
        mode: 'replace-range',
        operationId: 'directory-restart',
        startChapter: 1,
        endChapter: 2,
        blueprints: [
          blueprintFor(1),
          {
            ...blueprintFor(2),
            characters: ['主角', '周砚'],
            newCharacterCandidates: [{ name: '周砚', role: 'supporting' }],
            relationshipHints: [{ from: '主角', to: '周砚', relation: '同盟' }],
          },
        ],
      })
      const firstRestartImage = db.serialize()
      db.close()

      db = createBlueprintDb(firstRestartImage)
      vi.mocked(getProjectDb).mockReturnValue(db)
      expect(BlueprintRepository.listPendingCharacterSyncOperations()).toEqual([
        expect.objectContaining({
          operationId: committed.characterSyncOperation.operationId,
          blueprintCommitOperationId: committed.operationId,
          status: 'pending',
          characterSyncInput: committed.characterSyncInput,
        }),
      ])
    } finally {
      if (db.open) db.close()
    }
  })

  it('rejects an unknown sync operation instead of manufacturing a completion receipt', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      expect(() => BlueprintRepository.completeCharacterSyncOperation('blueprint-sync-forged'))
        .toThrow('BLUEPRINT_CHARACTER_SYNC_OPERATION_MISSING')
    } finally {
      db.close()
    }
  })

  it('clears durable sync work together with the blueprint facts it belongs to', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      const receipt = BlueprintRepository.commitRange({
        mode: 'full',
        operationId: 'directory-before-clear',
        startChapter: 1,
        endChapter: 1,
        blueprints: [blueprintFor(1)],
      })

      BlueprintRepository.clearAll()

      expect(BlueprintRepository.getAll()).toEqual([])
      expect(BlueprintRepository.listPendingCharacterSyncOperations()).toEqual([])
      expect(BlueprintRepository.getCharacterSyncOperation(
        receipt.characterSyncOperation.operationId,
      )).toBeNull()
    } finally {
      db.close()
    }
  })

  describe('回执里的关系提示', () => {
    const HINTS = [{ from: '林晚', to: '沈舟', relation: '亲密同伴' }]
    const commit = (operationId: string, chapters: BlueprintData[]) => BlueprintRepository.commitRange({
      mode: 'replace-range', operationId, startChapter: chapters[0].chapterNumber, endChapter: chapters[chapters.length - 1].chapterNumber, blueprints: chapters,
    })
    const withHints = (chapterNumber: number) => ({ ...blueprintFor(chapterNumber), relationshipHints: HINTS })
    let db: BetterSqlite3.Database
    beforeEach(() => {
      db = createBlueprintDb()
      vi.mocked(getProjectDb).mockReturnValue(db)
    })
    const hintsFor = (...chapters: number[]) => BlueprintRepository.committedRelationshipHints(
      BlueprintRepository.getAll().filter(row => chapters.includes(row.chapterNumber)),
    )

    it('被检查的内容和回执不同就没有提示，即使这一章的数据库行没变', () => {
      commit('first', [withHints(1)])
      expect(BlueprintRepository.committedRelationshipHints([{ ...blueprintFor(1), characters: ['别的人'] }])).toEqual({})
    })

    it('按章返回覆盖该章的回执里的提示，没有提示的章不出现', () => {
      commit('first', [withHints(1), blueprintFor(2)])
      expect(hintsFor(1, 2, 3)).toEqual({ 1: HINTS })
    })

    it('作者改过这一章后这一章没有提示，同一份回执的其他章不受影响', () => {
      commit('first', [withHints(1), withHints(2)])
      BlueprintRepository.upsert({ ...blueprintFor(2), keyEvents: '作者改了这一章' })
      expect(hintsFor(1, 2)).toEqual({ 1: HINTS })
    })

    it('原样保存不算改过，定稿写入的章节要点也不算', () => {
      commit('first', [withHints(1)])
      BlueprintRepository.upsert(blueprintFor(1))
      BlueprintRepository.updateNotes(1, '定稿后的要点')
      expect(hintsFor(1)).toEqual({ 1: HINTS })
    })

    it('只认最近一次回执：同一秒内后提交的回执没有提示，就不再用前一次的', () => {
      commit('first', [withHints(1)])
      commit('second', [blueprintFor(1)])
      expect(hintsFor(1)).toEqual({})
    })

    const importFill = (operationId: string, chapters: BlueprintData[]) => BlueprintRepository.commitRange({
      mode: 'replace-range', operationId, startChapter: chapters[0].chapterNumber, endChapter: chapters[chapters.length - 1].chapterNumber, blueprints: chapters,
    }, undefined, undefined, 'fill-empty')

    it('导入只补空白：保留下来的章提示还在，导入新写的章按新回执', () => {
      commit('first', [withHints(1)])
      importFill('import', [{ ...blueprintFor(1), keyEvents: '导入反推的内容' }, { ...blueprintFor(2), keyEvents: '导入反推的内容' }])
      expect(BlueprintRepository.getByChapter(1)?.keyEvents).toBe(blueprintFor(1).keyEvents)
      expect(hintsFor(1, 2)).toEqual({ 1: HINTS })
    })

    it('导入保留过的章，之后被重新规划且没有提示：不再用导入之前的提示', () => {
      commit('first', [withHints(1)])
      importFill('import', [blueprintFor(1)])
      commit('replan', [blueprintFor(1)])
      expect(hintsFor(1)).toEqual({})
    })

    it('回执损坏时没有提示，也不报错；另一份完好的回执照常', () => {
      commit('broken', [withHints(1)])
      commit('good', [withHints(2)])
      db.prepare("UPDATE blueprint_commit_operations SET character_sync_input='{not json' WHERE operation_id='broken'").run()
      expect(hintsFor(1, 2)).toEqual({ 2: HINTS })
      db.prepare(`UPDATE blueprint_commit_operations SET character_sync_input='[null,{"chapterNumber":1}]' WHERE operation_id='broken'`).run()
      expect(hintsFor(1, 2)).toEqual({ 2: HINTS })
    })

    it('旧项目没有回执时为空', () => {
      BlueprintRepository.listPendingCharacterSyncOperations()
      BlueprintRepository.upsert(blueprintFor(1))
      expect(hintsFor(1)).toEqual({})
    })
  })
})

describe('BlueprintRepository chapter bridge fields', () => {
  const bridge = {
    startState: '林舟刚逃出地牢，左臂受伤',
    endState: '林舟与苏晚在渡口会合',
    mustAvoid: '不要揭示苏晚的真实身份',
    povCharacter: '林舟',
  }

  it('saves, reads back, and clears the four fields per chapter', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      BlueprintRepository.upsertMany([{ ...blueprintFor(1), ...bridge }, blueprintFor(2)])

      expect(BlueprintRepository.getByChapter(1)).toEqual({ ...blueprintFor(1), ...bridge })
      expect(BlueprintRepository.getByChapter(2)).toEqual(blueprintFor(2))

      BlueprintRepository.upsert({ ...blueprintFor(1), ...bridge, mustAvoid: '', povCharacter: '' })
      expect(BlueprintRepository.getByChapter(1)).toEqual({ ...blueprintFor(1), startState: bridge.startState, endState: bridge.endState })
    } finally {
      db.close()
    }
  })

  it('stores a field holding only whitespace as empty', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), startState: '  ', mustAvoid: '\n', povCharacter: bridge.povCharacter })
      expect(db.prepare('SELECT start_state, end_state, must_avoid, pov_character FROM blueprints WHERE chapter_number = 1').get())
        .toEqual({ start_state: '', end_state: '', must_avoid: '', pov_character: bridge.povCharacter })
    } finally {
      db.close()
    }
  })

  it('keeps every filled field when the AI regenerates the range and fills only the empty ones from the request', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), ...bridge })
      BlueprintRepository.upsert({ ...blueprintFor(2), endState: '作者写的终点' })
      const regenerated = (chapterNumber: number) => ({ ...blueprintFor(chapterNumber), title: `新第${chapterNumber}章` })

      BlueprintRepository.commitRange({
        mode: 'full', operationId: 'regenerate-bridge', startChapter: 1, endChapter: 3,
        blueprints: [
          { ...regenerated(1), startState: '', endState: 'AI 写的终点' },
          { ...regenerated(2), startState: 'AI 写的起点', endState: 'AI 改写的终点' },
          { ...regenerated(3), mustAvoid: 'AI 写的禁区' },
        ],
      })

      expect(BlueprintRepository.getAll()).toEqual([
        { ...regenerated(1), ...bridge },
        { ...regenerated(2), startState: 'AI 写的起点', endState: '作者写的终点' },
        { ...regenerated(3), mustAvoid: 'AI 写的禁区' },
      ])
    } finally {
      db.close()
    }
  })

  it('replaces a stored bridge field only where the caller marks it as edited by the author, never on the request recovery flag alone', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      BlueprintRepository.upsert({ ...blueprintFor(1), ...bridge })
      BlueprintRepository.upsert({ ...blueprintFor(2), ...bridge })
      const submitted = { startState: '', endState: '作者改过的终点', mustAvoid: '作者改过的禁区', povCharacter: '模型的视角' }

      BlueprintRepository.commitRange({
        mode: 'replace-range', operationId: 'author-recovery-bridge', startChapter: 1, endChapter: 2,
        authorRecovery: { sourceHandle: {} as never, leaseEpoch: 'epoch' },
        blueprints: [{ ...blueprintFor(1), ...submitted }, { ...blueprintFor(2), ...submitted }],
      }, undefined, db, 'replace', new Map([[1, { startState: 'author', endState: 'author', mustAvoid: 'author', povCharacter: 'model' }]]))

      expect(BlueprintRepository.getAll()).toEqual([
        { ...blueprintFor(1), ...bridge, endState: '作者改过的终点', mustAvoid: '作者改过的禁区' },
        { ...blueprintFor(2), ...bridge },
      ])
    } finally {
      db.close()
    }
  })

  it('replays an operation recorded before the upgrade when the same request now carries empty fields', () => {
    const db = createBlueprintDb()
    vi.mocked(getProjectDb).mockReturnValue(db)
    try {
      const recorded = BlueprintRepository.commitRange({
        mode: 'full', operationId: 'before-upgrade', startChapter: 1, endChapter: 1, blueprints: [blueprintFor(1)],
      })
      const replay = BlueprintRepository.commitRange({
        mode: 'full', operationId: 'before-upgrade', startChapter: 1, endChapter: 1,
        blueprints: [{ ...blueprintFor(1), startState: '', endState: '', mustAvoid: '', povCharacter: '' }],
      })

      expect(replay).toMatchObject({ idempotent: true, payloadHash: recorded.payloadHash })
      expect(() => BlueprintRepository.commitRange({
        mode: 'full', operationId: 'before-upgrade', startChapter: 1, endChapter: 1,
        blueprints: [{ ...blueprintFor(1), mustAvoid: '反派不露面' }],
      })).toThrow('BLUEPRINT_OPERATION_CONFLICT')
    } finally {
      db.close()
    }
  })
})
