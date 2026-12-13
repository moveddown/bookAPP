import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
  },
}))

import { closeProjectDatabase } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { DraftRepository } from '../../repositories/draft-repository'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { FinalizationService } from '../../services/finalization-service'
import { projectAccess } from '../../services/project-access'
import { WritingStatsLedger, installWritingStatsLedger } from '../../services/writing-stats-ledger'
import { registerDatabaseController } from '../db-controller'
import { registerFinalizationController } from '../finalization-controller'

let parentDirectory = ''
let statsPath = ''
let session = { projectId: '', leaseId: '', projectPath: '' }

beforeAll(() => {
  registerDatabaseController()
  registerFinalizationController()
})

function openProject(name: string) {
  const lease = projectAccess.beginSession(projectAccess.createProject(parentDirectory, name))
  session = { projectId: lease.projectId, leaseId: lease.leaseId, projectPath: lease.rootPath }
  initProjectDatabase(lease.rootPath)
}

beforeEach(() => {
  parentDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-writing-stats-ipc-'))
  statsPath = path.join(parentDirectory, 'writing-stats.json')
  installWritingStatsLedger(new WritingStatsLedger(statsPath))
  openProject('novel')
})

afterEach(() => {
  installWritingStatsLedger(null)
  closeProjectDatabase()
  projectAccess.invalidateCurrentSession()
  fs.rmSync(parentDirectory, { recursive: true, force: true })
})

const text = (units: number) => '字'.repeat(units)
const today = () => new WritingStatsLedger(statsPath).snapshot().recent.at(-1)!
const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args, session.projectPath, session)

describe('保存与生成通道把字数记进今日统计', () => {
  it('作者保存正文按净变化记手写字数', async () => {
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(1000), wordCount: 1000 })
    await expect(call('db:draft-update-content', draftId, text(1500), 1500)).resolves.toEqual({ success: true })
    expect(today()).toMatchObject({ author: 500, ai: 0 })
    await call('db:draft-update-content', draftId, text(1400), 1)
    expect(today()).toMatchObject({ author: 400, ai: 0 })
  })

  it('编辑器批注改写按已存正文到改写后的净变化记手写，正文已变时被拒也不计', async () => {
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(100), wordCount: 100 })
    const annotations = [{ id: 'one', from: 0, to: 1, selectedText: '字', instruction: '扩写' }]
    const commit = (expectedSaved: string, after: string) => call('db:annotation-commit', { draftId, expectedSaved, before: text(100), after, annotations })
    await expect(commit(text(100), text(130))).resolves.toEqual({ success: true })
    expect(today()).toMatchObject({ author: 30, ai: 0 })
    await expect(commit(text(100), text(200))).resolves.toEqual({ success: false, failure: { code: 'SOURCE_DRAFT_CHANGED' } })
    expect(today()).toMatchObject({ author: 30, ai: 0 })
  })

  it('AI 整章草稿落库记 AI 字数，两个作品的同号草稿各计一次', async () => {
    const created = await call('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: text(3000), wordCount: 3000 }) as { id: number }
    expect(today()).toMatchObject({ author: 0, ai: 3000 })
    closeProjectDatabase()
    projectAccess.invalidateCurrentSession()
    openProject('second')
    const second = await call('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: text(100), wordCount: 100 }) as { id: number }
    expect(second.id).toBe(created.id)
    expect(today()).toMatchObject({ author: 0, ai: 3100 })
  })

  it('修稿合并记合并前后差，重复提交同一合并不再计', async () => {
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(3000), wordCount: 3000 })
    const revision = RevisionRepository.replacePending({
      baseDraftId: draftId,
      revisionType: 'refine',
      content: text(3200),
      wordCount: 3200,
      expectedSource: { id: draftId, chapterNumber: 1, version: 1, status: 'draft', content: text(3000) },
    })
    const merge = { revisionId: revision.id, targetDraftId: draftId, expectedDraftContent: text(3000), mergedContent: text(3200), wordCount: 3200 }
    await expect(call('db:revision-merge', merge)).resolves.toMatchObject({ success: true, receipt: { idempotent: false } })
    await expect(call('db:revision-merge', merge)).resolves.toMatchObject({ success: true, receipt: { idempotent: true } })
    expect(today()).toMatchObject({ author: 0, ai: 200 })
  })

  it('历史回滚、导入小说、重开定稿不改今日统计', async () => {
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(800), wordCount: 800 })
    await call('db:draft-create', { chapterNumber: 1, version: 2, source: 'rewrite', content: text(800), wordCount: 800 })
    await expect(call('db:draft-import-finalized-batch', {
      operationId: randomUUID(),
      chapters: [{ chapterNumber: 2, title: '潮门', content: text(600), wordCount: 600 }],
    })).resolves.toMatchObject({ success: true })
    FinalizationRepository.commit({
      finalizationId: randomUUID(),
      draftId,
      chapterNumber: 1,
      chapterTitle: '雾钟',
      content: text(800),
      contentHash: createHash('sha256').update(text(800), 'utf8').digest('hex'),
      contentRevision: 1,
      targetFileName: `第1章 雾钟 ${draftId}.txt`,
    })
    expect(FinalizationRepository.reopen({ chapterNumber: 1 })).toMatchObject({ success: true })
    expect(today()).toMatchObject({ author: 0, ai: 0 })
    expect(fs.existsSync(statsPath)).toBe(false)
  })

  describe('没保存就点定稿', () => {
    const finalizeAs = (draftId: number, content: string, chapterNumber = 1) => {
      const projectSession = { ...session }
      return handlers.get('finalization:commit')!({}, {
        tabId: 'tab-1', projectPath: session.projectPath, projectSession, draftId, chapterNumber, chapterTitle: '雾钟', content, contentRevision: 0,
      }, projectSession) as Promise<{ committed: boolean; finalizationId?: string }>
    }

    it('首次提交按已存正文到定稿正文的净变化记手写，同一次定稿重提或重试发布不再计', async () => {
      const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(1000), wordCount: 1000 })
      await call('db:draft-update-content', draftId, text(1200), 1200)
      const first = await finalizeAs(draftId, text(1500))
      expect(first.committed).toBe(true)
      expect(today()).toMatchObject({ author: 500, ai: 0 })
      await expect(finalizeAs(draftId, text(1500))).resolves.toMatchObject({ committed: true })
      await handlers.get('finalization:retry')!({}, first.finalizationId, { ...session })
      expect(today()).toMatchObject({ author: 500, ai: 0 })
    })

    it('首次发布实体稿失败、之后重试发布成功，手写只记一次', async () => {
      const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(1000), wordCount: 1000 })
      let down = true
      const service = new FinalizationService({ publisher: { publish: async () => { if (down) throw new Error('MANUSCRIPT_WRITE_FAILED') } } })
      const first = await service.finalize({ projectRoot: session.projectPath, draftId, chapterNumber: 1, chapterTitle: '雾钟', content: text(1400), contentRevision: 0 })
      expect(first).toMatchObject({ committed: true, success: false })
      expect(today()).toMatchObject({ author: 400, ai: 0 })
      down = false
      await expect(service.retry({ projectRoot: session.projectPath, finalizationId: first.finalizationId! })).resolves.toMatchObject({ committed: true, success: true })
      await expect(service.finalize({ projectRoot: session.projectPath, draftId, chapterNumber: 1, chapterTitle: '雾钟', content: text(1400), contentRevision: 0 })).resolves.toMatchObject({ success: true })
      expect(today()).toMatchObject({ author: 400, ai: 0 })
    })

    it('定稿正文比已存的少时按净减记', async () => {
      const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(1000), wordCount: 1000 })
      await call('db:draft-update-content', draftId, text(1500), 1500)
      await expect(finalizeAs(draftId, text(1300))).resolves.toMatchObject({ committed: true })
      expect(today()).toMatchObject({ author: 300, ai: 0 })
    })

    it('已存正文与定稿正文相同、或定稿没提交时不记', async () => {
      const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(800), wordCount: 800 })
      await expect(finalizeAs(draftId, text(900), 2)).resolves.toMatchObject({ committed: false })
      await expect(finalizeAs(draftId, text(800))).resolves.toMatchObject({ committed: true })
      expect(fs.existsSync(statsPath)).toBe(false)
    })
  })

  it('统计文件写不进去时正文照常保存', async () => {
    const blocker = path.join(parentDirectory, 'blocker')
    fs.writeFileSync(blocker, '')
    installWritingStatsLedger(new WritingStatsLedger(path.join(blocker, 'writing-stats.json')))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const draftId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: text(10), wordCount: 10 })
    await expect(call('db:draft-update-content', draftId, text(20), 20)).resolves.toEqual({ success: true })
    expect(DraftRepository.getFull(draftId)?.content).toBe(text(20))
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
