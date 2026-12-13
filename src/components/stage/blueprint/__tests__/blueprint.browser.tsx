import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TrashedChapter } from '../../../../shared/chapter-deletion'
import type { AuthoritativeChapterSequence } from '../../../../shared/chapter-sequence'
import type { ContinuityNode } from '../../../../shared/character-continuity'
import type { ConsistencyExemption } from '../../../../shared/consistency-preflight'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { continuityCheckChapter, continuityFindingKey } from '../../../../shared/blueprint-continuity-check'
import { globalEventBus } from '../../../../shared/event-bus'
import { translate } from '../../../../i18n/core'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { disposeProjectService, initProjectService } from '../../../../services/project-service'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { editorSaveHandler, useEditorStore } from '../../../../stores/editor-store'
import { EMPTY_CARD, useCharacterStore } from '../../../../stores/character-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import RunSheet from '../../run/RunSheet'
import StageBlueprint from '../StageBlueprint'

const writableOverride = vi.hoisted(() => ({ value: null as number[] | null }))
vi.mock('/src/services/authoritative-chapter-sequence.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../services/authoritative-chapter-sequence')>()
  return {
    ...actual,
    readWritableChapters: async (...args: Parameters<typeof actual.readWritableChapters>) => {
      const chapters = await actual.readWritableChapters(...args)
      return writableOverride.value ? { ...chapters, writable: writableOverride.value } : chapters
    },
  }
})

const PROJECT_PATH = 'C:\\novels\\stage-blueprint'
const SESSION = { projectId: 'stage-blueprint', leaseId: 'stage-blueprint-lease', projectPath: PROJECT_PATH }
const originalEditor = useEditorStore.getState()
const originalProject = useProjectStore.getState()
const originalStage = useStageStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined
let stored: ChapterBlueprint[]
let nextChapter: number
let projectCore: { premise: string } | null
let invoke: ReturnType<typeof vi.fn>
let authority: AuthoritativeChapterSequence | null
let trashEntries: TrashedChapter[]
let trashListFails: boolean
let exemptions: ConsistencyExemption[]
let nodesFail: boolean
let committedHints: Record<number, unknown>
let hintsFail: boolean
let heldHintReplies: Array<Promise<Record<number, unknown>>>
let exemptionsFail: boolean
let exemptionWritesFail: boolean
let projections: unknown[]

const BROKEN_NODE: ContinuityNode = {
  eventId: 'relation:add:line', subjectId: 'a', subjectName: '林岚', targetId: 'b', targetName: '守塔人', relationshipId: 'line', aspect: 'relation',
  value: '决裂', effectiveChapter: 1, provenance: { kind: 'author', operationId: 'op' }, draftId: null, seq: 1, quote: null,
}

function trashed(chapterNumber: number, restoreMode: TrashedChapter['restoreMode'] = 'into-gap'): TrashedChapter {
  return {
    deletionId: `del-${chapterNumber}`, draftId: chapterNumber * 10, chapterNumber, chapterTitle: '灯室', deletedAt: '2026-11-05T06:00:00.000Z',
    wordCount: 3120, versionCount: 2, cleanup: 'completed', restoreMode,
  }
}

function blueprint(chapterNumber: number, title: string): ChapterBlueprint {
  return {
    chapterNumber, title, role: '发展', purpose: '推进灯塔线索', keyEvents: '钟声提前一刻', characters: ['林岚', '守塔人'],
    suspenseHook: '', userGuidance: chapterNumber === 2 ? '节奏放慢。' : '', notes: '', notesUpdatedAt: '',
  }
}

function project(): ProjectData {
  return {
    id: 'stage-blueprint', sessionLease: 'stage-blueprint-lease', name: '灯塔', path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑', subGenre: '', targetAudience: '成人', totalChapters: 12, wordsPerChapter: 3000, plotStructure: 'three_act',
      narrativePOV: 'third_limited', coreOutline: '灯塔', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
    },
    characterStates: '', createdAt: '', updatedAt: '',
  }
}

function installIpc() {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-get-all') return stored
    if (channel === 'db:draft-authority-sequence') return authority ?? {
      status: 'continuous', lastChapterNumber: nextChapter - 1, nextChapterNumber: nextChapter, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64),
    }
    if (channel === 'generation:find-blueprint-recovery') return null
    if (channel === 'graph-generation:latest-continuity') return null
    if (channel === 'db:consistency-exemption-list') {
      if (exemptionsFail) throw new Error('exemptions unavailable')
      return exemptions
    }
    if (channel === 'db:continuity-list-before') return projections
    if (channel === 'db:blueprint-relationship-hints') {
      if (hintsFail) throw new Error('hints unavailable')
      return heldHintReplies.shift() ?? committedHints
    }
    if (channel === 'db:character-continuity-preflight-nodes') {
      if (nodesFail) throw new Error('nodes unavailable')
      return [BROKEN_NODE]
    }
    if (channel === 'db:consistency-exemption-save') {
      if (exemptionWritesFail) throw new Error('SQLITE_BUSY')
      exemptions = [...exemptions, { stableFactKey: String(args[0]), reason: String(args[1]), revoked: false, chapterNumber: args[2] as number | null }]
      return { success: true }
    }
    if (channel === 'db:consistency-exemption-revoke') {
      if (exemptionWritesFail) throw new Error('SQLITE_BUSY')
      exemptions = exemptions.map(item => item.stableFactKey === args[0] && item.chapterNumber === args[1] ? { ...item, revoked: true } : item)
      return { success: true }
    }
    if (channel === 'chapter:trash-list') {
      if (trashListFails) throw new Error('trash list unavailable')
      return { success: true, entries: trashEntries, damaged: [] }
    }
    if (channel === 'chapter:trash-restore') {
      trashEntries = []
      authority = null
      return { success: true, outcome: 'restored', chapterNumber: 3, draftId: 30, finalizationId: 'fin-3', publicationStatus: 'published' }
    }
    if (channel === 'db:draft-list-all') return []
    if (channel === 'db:blueprint-clear-all') {
      stored = []
      return { success: true }
    }
    if (channel === 'db:blueprint-delete') {
      stored = stored.filter(item => item.chapterNumber !== args[0])
      return { success: true }
    }
    if (channel === 'db:blueprint-upsert' || channel === 'db:blueprint-upsert-many') return { success: true }
    if (channel === 'fs:list-dir') return []
    if (channel === 'config:get') return { blueprintTargetUnits: 800 }
    if (channel === 'config:set') return { success: true }
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'db:project-core-get') return projectCore
    if (channel === 'db:character-get-all') return [{ id: 1 }]
    if (channel === 'db:character-roster-read') return {
      revision: 1, identityRevision: 1, status: 'ready',
      entries: [{ ...EMPTY_CARD, characterId: 'z', name: '路人', relationships: [] }, { ...EMPTY_CARD, characterId: 'a', name: '林岚', relationships: [] }],
    }
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
}

const calls = (channel: string) => invoke.mock.calls.filter(call => call[0] === channel)

async function renderPage(initialChapterNumber?: number) {
  await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} initialChapterNumber={initialChapterNumber} /></div>))
  await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
}

async function refreshBlueprints() {
  const before = calls('db:blueprint-get-all').length
  await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH,
    projectSession: SESSION }))
  await vi.waitFor(() => expect(calls('db:blueprint-get-all').length).toBeGreaterThan(before))
  await vi.waitFor(() => expect(calls('db:draft-authority-sequence').length).toBe(calls('db:blueprint-get-all').length))
}

beforeEach(async () => {
  await page.viewport(1280, 900)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([1280, 900]))
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  stored = [blueprint(1, '旧港'), blueprint(2, '北堤'), blueprint(3, '灯室')]
  nextChapter = 2
  projectCore = null
  authority = null
  trashEntries = []
  trashListFails = false
  exemptions = []
  nodesFail = false
  committedHints = {}
  hintsFail = false
  heldHintReplies = []
  exemptionsFail = false
  exemptionWritesFail = false
  projections = []
  writableOverride.value = null
  useLocaleStore.setState({ locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: project() })
  useStageStore.setState({ writeRequest: null, work: null })
  setActiveProjectSessionContext(SESSION)
  installIpc()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  const toasts = document.querySelectorAll<HTMLButtonElement>('.pi-toast:not([data-exiting]) button[aria-label="关闭通知"]')
  for (const close of toasts) await act(async () => close.click())
  if (toasts.length) await vi.waitFor(() => expect(document.querySelector('.pi-toast')).toBeNull())
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(originalEditor)
  useProjectStore.setState(originalProject)
  useStageStore.setState(originalStage)
})

describe('蓝图阶段', () => {
  it('打开蓝图页只向主进程要一次章节蓝图恢复稿，不逐个读取生成运行（#536）', async () => {
    await renderPage()
    await vi.waitFor(() => expect(calls('generation:find-blueprint-recovery')).toHaveLength(1))
    expect([...calls('generation:list'), ...calls('generation:read-context')]).toEqual([])
  })
  it('主按钮是写下一章的拆分按钮，点箭头只出现小弹层', async () => {
    await renderPage()
    await expect.element(page.getByRole('button', { name: '写第 2 章' })).toBeVisible()
    expect(page.getByRole('button', { name: '写第 2 章' }).element().className).toContain('pi-btn--primary')
    expect(page.getByRole('button', { name: 'AI 生成蓝图' }).element().className).toContain('pi-btn--secondary')
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' })).toBeVisible()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  })

  it('英文界面里只有一章蓝图时写 1 chapter，不写 1 chapters', async () => {
    stored = [blueprint(1, '旧港')]
    await renderPage()
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    expect(document.querySelector('.stage-bp-plan-top')?.textContent).toBe('1 chapter')
  })

  it('清空全部蓝图在危险分组里，确认前不清空，确认后列表为空并出现空状态', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '更多蓝图操作' }).click())
    const dangerGroup = page.getByRole('group', { name: '危险' })
    await act(async () => dangerGroup.getByRole('menuitem', { name: '清空全部蓝图…' }).click())
    const confirm = page.getByRole('dialog', { name: '清空全部蓝图？' })
    await expect.element(confirm).toHaveTextContent('将删除全部 3 章蓝图')
    expect(calls('db:blueprint-clear-all')).toHaveLength(0)

    await act(async () => confirm.getByRole('button', { name: '取消' }).click())
    expect(calls('db:blueprint-clear-all')).toHaveLength(0)
    await expect.element(page.getByRole('button', { name: /^1\D/ })).toBeVisible()

    await act(async () => page.getByRole('button', { name: '更多蓝图操作' }).click())
    await act(async () => page.getByRole('menuitem', { name: '清空全部蓝图…' }).click())
    await act(async () => page.getByRole('dialog', { name: '清空全部蓝图？' }).getByRole('button', { name: '清空全部' }).click())
    await vi.waitFor(() => expect(calls('db:blueprint-clear-all')).toHaveLength(1))
    await expect.element(page.getByRole('heading', { name: '还没有章节蓝图' })).toBeVisible()
    expect(page.getByRole('complementary', { name: '章节规划' }).query()).toBeNull()
  })

  it('删掉第 1 章定稿后整本照常可写：缺口章与下一章都有写作入口，批量、生成蓝图、新建章节都可用（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()

    await expect.element(page.getByRole('button', { name: '写第 3 章' })).toBeVisible()
    const notice = page.getByText('第 1 章的正文已删除').element().closest('.pi-notice')
    expect(notice?.textContent).toContain('后面的章节都还在，照常可写')
    await vi.waitFor(() => expect(page.getByText('第 1 章的正文已删除').element().closest('.pi-notice')?.textContent).toContain('删掉的正文找不回来'))
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()
    expect(page.getByRole('button', { name: '清除误导入正文…' }).query()).toBeNull()
    await expect.element(page.getByRole('button', { name: '批量创作' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'AI 生成蓝图' })).toBeEnabled()
    await act(async () => page.getByRole('button', { name: '更多蓝图操作' }).click())
    await expect.element(page.getByRole('menuitem', { name: '新建章节' })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('回收站读不出来时不说删掉的正文找不回来，缺口章照常可写（#592）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(1)]
    trashListFails = true
    await renderPage()

    await vi.waitFor(() => expect(calls('chapter:trash-list').length).toBeGreaterThan(0))
    const notice = page.getByText('第 1 章的正文已删除')
    await expect.element(notice).toBeVisible()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const body = notice.element().closest('.pi-notice')?.textContent
    expect(body).toContain('后面的章节都还在，照常可写')
    expect(body).not.toContain('找不回来')
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()

    trashListFails = false
    await act(async () => globalEventBus.emit('CHAPTER_DELETION_UPDATED', { projectPath: PROJECT_PATH, projectSession: SESSION }))
    await expect.element(page.getByText('第 1 章已删除，正文在回收站里')).toBeVisible()
  })

  it('读到过空回收站后删了一章、重读回收站失败：不拿旧的空列表下「找不回来」的结论（#592）', async () => {
    await renderPage()
    await vi.waitFor(() => expect(calls('chapter:trash-list').length).toBeGreaterThan(0))

    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(1)]
    trashListFails = true
    const trashReads = calls('chapter:trash-list').length
    await act(async () => globalEventBus.emit('CHAPTER_DELETION_UPDATED', { projectPath: PROJECT_PATH, projectSession: SESSION }))
    await vi.waitFor(() => expect(calls('chapter:trash-list').length).toBeGreaterThan(trashReads))
    await refreshBlueprints()
    const notice = page.getByText('第 1 章的正文已删除')
    await expect.element(notice).toBeVisible()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(notice.element().closest('.pi-notice')?.textContent).not.toContain('找不回来')
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()
  })

  it('缺口段首章没写、后一章在回收站里：卡片指明那一章，恢复它，写作仍从段首开始（#592）', async () => {
    stored = Array.from({ length: 5 }, (_, index) => blueprint(index + 1, `第${index + 1}章`))
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 2, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(3)]
    await renderPage()

    const notice = page.getByText('第 2～3 章已删除，第 3 章的正文在回收站里')
    await expect.element(notice).toBeVisible()
    const body = notice.element().closest('.pi-notice')?.textContent
    expect(body).toContain('点「恢复」放回这一章')
    expect(body).not.toContain('重写')
    expect(body).not.toContain('找不回来')
    await expect.element(page.getByRole('button', { name: '写第 2 章' })).toBeVisible()
    expect(page.getByRole('button', { name: '重写第 2 章' }).query()).toBeNull()
    expect(page.getByRole('button', { name: '重写第 3 章' }).query()).toBeNull()

    await act(async () => page.getByRole('button', { name: '恢复', exact: true }).click())
    await vi.waitFor(() => expect(calls('chapter:trash-restore')).toHaveLength(1))
    expect(calls('chapter:trash-restore')[0][1]).toMatchObject({ deletionId: 'del-3', expectedMode: 'into-gap' })
  })

  it('删掉的第 3 章在回收站里：「写第 13 章」「批量创作」「恢复」「重写第 3 章」同时出现，点恢复按列表给的方式放回并重读（#564）', async () => {
    stored = Array.from({ length: 13 }, (_, index) => blueprint(index + 1, `第${index + 1}章`))
    authority = {
      status: 'gapped', lastChapterNumber: 12, nextChapterNumber: 13, gaps: [{ from: 3, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(3)]
    await renderPage()

    const notice = page.getByText('第 3 章已删除，正文在回收站里')
    await expect.element(notice).toBeVisible()
    expect(notice.element().closest('.pi-notice')?.textContent).toContain('点「恢复」放回这一章')
    await expect.element(page.getByRole('button', { name: '写第 13 章' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '批量创作' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '重写第 3 章' })).toBeVisible()
    const restore = page.getByRole('button', { name: '恢复', exact: true })
    await expect.element(restore).toBeVisible()

    const sequenceReads = calls('db:draft-authority-sequence').length
    await act(async () => restore.click())
    await vi.waitFor(() => expect(calls('chapter:trash-restore')).toHaveLength(1))
    expect(calls('chapter:trash-restore')[0][1]).toEqual({ deletionId: 'del-3', draftId: 30, expectedMode: 'into-gap' })
    await vi.waitFor(() => expect(calls('db:draft-authority-sequence').length).toBeGreaterThan(sequenceReads))
    await vi.waitFor(() => expect(page.getByText('第 3 章已删除，正文在回收站里').query()).toBeNull())
  })

  it('回收站里的第 3 章连蓝图也没了：没有「重写第 3 章」按钮，卡片也不说「或者重写它」（#592）', async () => {
    stored = [1, 2, 4].map(chapterNumber => blueprint(chapterNumber, `第${chapterNumber}章`))
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 3, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(3)]
    await renderPage()

    const notice = page.getByText('第 3 章已删除，正文在回收站里')
    await expect.element(notice).toBeVisible()
    await expect.element(page.getByRole('button', { name: '补上第 3 章蓝图' })).toBeVisible()
    expect(page.getByRole('button', { name: '重写第 3 章' }).query()).toBeNull()
    const body = notice.element().closest('.pi-notice')?.textContent
    expect(body).toContain('点「恢复」放回这一章')
    expect(body).not.toContain('重写')
  })

  it('转移来的作品，回收站这一项只能开新稿：恢复请求带 reopen-as-draft（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(1, 'reopen-as-draft')]
    await renderPage()
    await act(async () => page.getByRole('button', { name: '恢复', exact: true }).click())
    await vi.waitFor(() => expect(calls('chapter:trash-restore')).toHaveLength(1))
    expect(calls('chapter:trash-restore')[0][1]).toMatchObject({ deletionId: 'del-1', expectedMode: 'reopen-as-draft' })
  })

  it('英文界面：回收站里的缺口章写 Restore 与 Rewrite chapter 3（#564）', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    stored = Array.from({ length: 4 }, (_, index) => blueprint(index + 1, `第${index + 1}章`))
    authority = {
      status: 'gapped', lastChapterNumber: 3, nextChapterNumber: 4, gaps: [{ from: 3, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    trashEntries = [trashed(3)]
    await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
    await expect.element(page.getByText('Chapter 3 was deleted; its text is in the trash')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Rewrite chapter 3' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Write chapter 4' })).toBeVisible()
  })

  it('写作请求落在缺口章时留给那一章的单章视图，落在写不了的章时丢掉（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()

    await act(async () => useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 1 } }))
    expect(useStageStore.getState().writeRequest).toMatchObject({ chapterNumber: 1 })
    await act(async () => useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 2 } }))
    await vi.waitFor(() => expect(useStageStore.getState().writeRequest).toBeNull())
  })

  it('哪些章能写只听定稿序列给的可写章，蓝图页不另算（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 3, nextChapterNumber: 4, gaps: [{ from: 1, to: 2, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    writableOverride.value = [1, 2, 4]
    await renderPage()
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()

    await act(async () => useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 2 } }))
    expect(useStageStore.getState().writeRequest).toMatchObject({ chapterNumber: 2 })
    await act(async () => useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 3 } }))
    await vi.waitFor(() => expect(useStageStore.getState().writeRequest).toBeNull())
  })

  it('缺口章的蓝图也删了时，在原位置补一张空白蓝图（#564）', async () => {
    stored = [blueprint(2, '北堤'), blueprint(3, '灯室')]
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()
    expect(page.getByRole('button', { name: '写第 1 章' }).query()).toBeNull()

    await act(async () => page.getByRole('button', { name: '补上第 1 章蓝图' }).click())

    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' })).toBeVisible()
    expect([...document.querySelectorAll('.stage-bp-plan-no')].map(node => node.textContent)).toEqual(['1', '2', '3'])
    expect(page.getByRole('button', { name: '写第 1 章' }).query()).toBeNull()
    expect(page.getByText(/先保存第 1 章蓝图，再写这一章/).query()).not.toBeNull()
    expect(page.getByRole('button', { name: '补上第 1 章蓝图' }).query()).toBeNull()

    await act(async () => page.getByRole('button', { name: '保存此章' }).click())
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()
  })

  it('缺的是连续几章时，提示按几章说，并点明只能先写段首那一章（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 3, nextChapterNumber: 4, gaps: [{ from: 1, to: 2, cause: 'unexplained' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()

    const notice = page.getByText('第 1～2 章还没写，后面却已有正文').element().closest('.pi-notice')
    expect(notice?.textContent).toContain('只是缺这几章时，要从第 1 章起逐章写，前一章定稿后才能写下一章。点「写第 1 章」在原位置重写。')
    expect(notice?.textContent).not.toContain('这一章')
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()
    expect(page.getByRole('button', { name: '写第 2 章' }).query()).toBeNull()
  })

  it('英文界面里删掉连续几章、蓝图也没了时，提示按几章说，并点明先补段首那一章的蓝图（#564）', async () => {
    stored = [blueprint(3, '灯室')]
    authority = {
      status: 'gapped', lastChapterNumber: 3, nextChapterNumber: 4, gaps: [{ from: 1, to: 2, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))

    const notice = page.getByText('Chapters 1–2 were deleted').element().closest('.pi-notice')
    expect(notice?.textContent).toContain('Write them one at a time from Chapter 1; each opens once the one before it is finalized.')
    expect(notice?.textContent).toContain('Chapter 1’s blueprint is gone too. Choose “Add chapter 1 blueprint”')
    expect(notice?.textContent).not.toContain('Its blueprint')
    await expect.element(page.getByRole('button', { name: 'Add chapter 1 blueprint' })).toBeVisible()
  })

  it('没有删除记录的缺口也能写；清除误导入正文放在次级位置，确认框说明它清的是全书（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 2, nextChapterNumber: 3, gaps: [{ from: 1, to: 1, cause: 'unexplained' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()
    await expect.element(page.getByText('第 1 章还没写，后面却已有正文')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '写第 1 章' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '写第 3 章' })).toBeVisible()
    const clear = page.getByRole('button', { name: '清除误导入正文…' })
    expect(clear.element().className).toContain('pi-btn--text')

    await act(async () => clear.click())
    const confirm = page.getByRole('dialog', { name: '清除误导入正文？' })
    await expect.element(confirm).toHaveTextContent('会清空全书所有章节的正文，包括回收站里的，不只是缺的那一章')
    await expect.element(confirm).toHaveTextContent('只是删了某一章的话，请取消，从回收站恢复它')
  })

  it('同一章有两份定稿时仍停写并说明原因', async () => {
    authority = {
      status: 'invalid', lastChapterNumber: 2, gaps: [], duplicateChapterNumbers: [2], authorityFingerprint: 'b'.repeat(64),
    }
    await renderPage()
    await expect.element(page.getByText('暂时无法确定下一章')).toBeVisible()
    expect(page.getByRole('button', { name: /^写第 \d+ 章$/ }).query()).toBeNull()
    await expect.element(page.getByRole('button', { name: 'AI 生成蓝图' })).toBeDisabled()
  })

  it('删除此章在单章的危险分组里，确认后只删这一章', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
    await act(async () => page.getByRole('button', { name: '第 3 章更多操作' }).click())
    await act(async () => page.getByRole('group', { name: '危险' }).getByRole('menuitem', { name: '删除此章…' }).click())
    const confirm = page.getByRole('dialog', { name: '删除第 3 章蓝图？' })
    await expect.element(confirm).toBeVisible()
    expect(calls('db:blueprint-delete')).toHaveLength(0)
    await act(async () => confirm.getByRole('button', { name: '删除此章' }).click())
    await vi.waitFor(() => expect(calls('db:blueprint-delete').map(call => call[1])).toEqual([3]))
    await expect.element(page.getByRole('button', { name: /^3\D/ })).not.toBeInTheDocument()
    await expect.element(page.getByRole('button', { name: /^2\D/ })).toBeVisible()
  })

  it('改字段后由外壳的保存（⌘S 同一入口）存全部，页面里不另显示未保存', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
    await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('北堤夜雨'))
    await act(async () => page.getByLabelText(/作者微操指导/).fill('节奏放慢，只写声音。'))
    expect(container?.textContent).not.toContain('未保存')

    const save = editorSaveHandler({ id: 'chapter-card-editor', type: 'chapter-card', projectKey: PROJECT_PATH })
    expect(save).not.toBeNull()
    await act(async () => { await save!() })
    const [[, saved]] = calls('db:blueprint-upsert-many')
    expect((saved as ChapterBlueprint[]).find(item => item.chapterNumber === 2)).toMatchObject({ title: '北堤夜雨', userGuidance: '节奏放慢，只写声音。' })
  })

  describe('前后衔接与视角', () => {
    const group = () => document.querySelector<HTMLDetailsElement>('.stage-bp-bridge')!
    const toggle = () => act(async () => group().querySelector('summary')!.click())
    const mark = (chapter: number) => page.getByRole('button', { name: new RegExp(`^${chapter}\\D`) }).getByRole('img', { name: '已写前后衔接' })

    it('都没填时收起，列表不加标记；展开填写后上一章的终点可以一键沿用为下一章的起点', async () => {
      await renderPage()
      await act(async () => page.getByRole('button', { name: /^1\D/ }).click())
      expect(group().open).toBe(false)
      await expect.element(mark(1)).not.toBeInTheDocument()

      await toggle()
      await act(async () => page.getByRole('textbox', { name: /^本章终点/ }).fill('林岚在旧港登船'))
      await expect.element(mark(1)).toBeVisible()
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      await toggle()
      await act(async () => page.getByRole('button', { name: '沿用第 1 章的终点' }).click())

      await expect.element(page.getByRole('textbox', { name: /^本章起点/ })).toHaveValue('林岚在旧港登船')
      await expect.element(page.getByRole('button', { name: '沿用第 1 章的终点' })).not.toBeInTheDocument()
      await act(async () => page.getByRole('button', { name: '保存此章' }).click())
      await vi.waitFor(() => expect(calls('db:blueprint-upsert').map(call => call[1])).toMatchObject([{ chapterNumber: 2, startState: '林岚在旧港登船' }]))
    })

    it('上一章没写终点、或本章已写起点时，不出现沿用按钮', async () => {
      stored = [blueprint(1, '旧港'), { ...blueprint(2, '北堤'), startState: '自己写的起点' }, blueprint(3, '灯室')]
      await renderPage()
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      await expect.element(page.getByRole('textbox', { name: /^本章起点/ })).toHaveValue('自己写的起点')
      expect(page.getByRole('button', { name: /沿用第/ }).elements()).toHaveLength(0)
      await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
      await toggle()
      expect(page.getByRole('button', { name: /沿用第/ }).elements()).toHaveLength(0)
    })

    it('中间缺章时不拿更早一章的终点当上一章', async () => {
      stored = [{ ...blueprint(1, '旧港'), endState: '林岚在旧港登船' }, blueprint(3, '灯室')]
      await renderPage()
      await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
      await toggle()
      await expect.element(page.getByRole('textbox', { name: /^本章起点/ })).toBeVisible()
      expect(page.getByRole('button', { name: /沿用第/ }).elements()).toHaveLength(0)
    })

    it('填过的章默认展开，清空内容时不收起；切到别的章再回来值还在', async () => {
      stored = [blueprint(1, '旧港'), { ...blueprint(2, '北堤'), mustAvoid: '守塔人不露面' }, blueprint(3, '灯室')]
      await renderPage()
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      expect(group().open).toBe(true)
      await expect.element(mark(2)).toBeVisible()
      await act(async () => page.getByRole('textbox', { name: /^本章不要写/ }).fill(''))
      expect(group().open).toBe(true)
      await act(async () => page.getByRole('textbox', { name: /^本章不要写/ }).fill('钟声不响'))
      await act(async () => page.getByRole('button', { name: /^1\D/ }).click())
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      await expect.element(page.getByRole('textbox', { name: /^本章不要写/ })).toHaveValue('钟声不响')
    })

    it('视角人物只能选不指定或本章出场人物；旧值不在出场人物里时照样显示并注明', async () => {
      stored = [blueprint(1, '旧港'), { ...blueprint(2, '北堤'), povCharacter: '周砚' }, blueprint(3, '灯室')]
      await renderPage()
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      const pov = page.getByRole('combobox', { name: /^视角人物/ })
      await expect.element(pov).toHaveValue('周砚')
      expect([...(pov.element() as HTMLSelectElement).options].map(option => option.text))
        .toEqual(['不指定（沿用全书视角）', '林岚', '守塔人', '周砚（不在出场人物中）'])
      await act(async () => pov.selectOptions('林岚'))
      expect([...(pov.element() as HTMLSelectElement).options].map(option => option.text)).toEqual(['不指定（沿用全书视角）', '林岚', '守塔人'])
      await act(async () => page.getByRole('button', { name: '保存此章' }).click())
      await vi.waitFor(() => expect(calls('db:blueprint-upsert').map(call => call[1])).toMatchObject([{ chapterNumber: 2, povCharacter: '林岚' }]))
    })

    it.each([
      ['en-US', 'Continuity and point of view', /^Chapter end/],
      ['ja-JP', '前後のつながりと視点', /^この章の終わり/],
    ] as const)('%s 界面的分组标题与字段名', async (interfaceLocale, heading, endLabel) => {
      stored = [blueprint(1, '旧港'), { ...blueprint(2, '北堤'), endState: '登船' }]
      useLocaleStore.setState({ interfaceLocale, locale: 'en-US' })
      try {
        await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} initialChapterNumber={2} /></div>))
        await vi.waitFor(() => expect(group().querySelector('summary')!.textContent).toContain(heading))
        await expect.element(page.getByRole('textbox', { name: endLabel })).toHaveValue('登船')
      } finally {
        useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
      }
    })
  })

  describe('保存后的连续性提示', () => {
    const planned = () => {
      stored = [blueprint(2, '同行'), blueprint(3, '灯室')]
      committedHints = { 2: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
      nextChapter = 2
    }
    const save = (name = '保存此章') => act(async () => page.getByRole('button', { name }).click())

    it('蓝图关系和时间线相反：保存成功，提示写明依据和原文', async () => {
      planned()
      await renderPage()
      await save()
      expect(invoke.mock.calls.some(call => call[0] === 'db:blueprint-upsert' && (call[1] as ChapterBlueprint).chapterNumber === 2)).toBe(true)
      await expect.element(page.getByText('第 2 章蓝图把 林岚 和 守塔人 写成「亲密同伴」，但第 1 章起两人是「决裂」。')).toBeVisible()
      await expect.element(page.getByText('依据：你的设定 · 决裂')).toBeVisible()
      await expect.element(page.getByText('改这一章的蓝图，或确认这是有意安排。')).toBeVisible()
      await expect.element(page.getByRole('button', { name: '写第 2 章' })).toBeEnabled()
    })

    it('一键确认只豁免这一章，不要求打字，可以撤销', async () => {
      planned()
      await renderPage()
      await save()
      await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
      expect(exemptions).toEqual([{ stableFactKey: 'relation:relation:add:line', reason: '作者确认是有意安排', revoked: false, chapterNumber: 2 }])
      await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
      await expect.element(page.getByText('依据：你的设定 · 决裂')).not.toBeInTheDocument()
      await act(async () => page.getByRole('button', { name: '撤销' }).click())
      await expect.element(page.getByText('依据：你的设定 · 决裂')).toBeVisible()
    })

    it('全书豁免放在次级按钮，写入的章号为空', async () => {
      planned()
      await renderPage()
      await save()
      await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
      expect(exemptions).toMatchObject([{ chapterNumber: null, revoked: false }])
      await expect.element(page.getByText('已记下，全书不再提示。')).toBeVisible()
    })

    it('读回执时带上实际被检查的蓝图内容', async () => {
      planned()
      await renderPage()
      await save()
      await vi.waitFor(() => expect(calls('db:blueprint-relationship-hints').length).toBeGreaterThan(0))
      expect(calls('db:blueprint-relationship-hints')[0]?.[1]).toMatchObject([{ chapterNumber: 2, title: '同行' }])
    })

    it('蓝图被别处替换后，旧提示和豁免按钮一起消失', async () => {
      planned()
      await renderPage()
      await save()
      await expect.element(page.getByText('依据：你的设定 · 决裂')).toBeVisible()
      await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH, projectSession: SESSION }))
      await expect.element(page.getByText('依据：你的设定 · 决裂')).not.toBeInTheDocument()
      await expect.element(page.getByRole('button', { name: '这是有意安排' })).not.toBeInTheDocument()
    })

    describe('迟到的预检结果', () => {
      const CONFLICT = { 2: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
      const conflict = (number: number) => page.getByText(new RegExp(`第 ${number} 章蓝图把 林岚 和 守塔人`))
      const chapter = (number: number) => act(async () => page.getByRole('button', { name: new RegExp(`^${number}[^0-9]`) }).click())
      const retitle = (title: string) => act(async () => page.getByRole('textbox', { name: '章节标题' }).fill(title))
      const hold = () => {
        let release!: (hints: Record<number, unknown>) => void
        heldHintReplies.push(new Promise(resolve => { release = resolve }))
        return release
      }
      const requested = (count: number) => vi.waitFor(() => expect(calls('db:blueprint-relationship-hints')).toHaveLength(count))
      const landed = async (count: number) => {
        await vi.waitFor(() => expect(calls('db:continuity-list-before')).toHaveLength(count))
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
      }

      it('蓝图被别处刷新后才返回的结果，不把提示带回来', async () => {
        planned()
        await renderPage()
        const late = hold()
        await save()
        await requested(1)
        await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH, projectSession: SESSION }))
        await act(async () => late(CONFLICT))
        await landed(1)
        await expect.element(conflict(2)).not.toBeInTheDocument()
        await expect.element(page.getByRole('button', { name: '这是有意安排' })).not.toBeInTheDocument()
      })

      it('刷新之后又保存，刷新前的结果仍然写不进去', async () => {
        planned()
        await renderPage()
        const beforeRefresh = hold()
        await save()
        await requested(1)
        await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH, projectSession: SESSION }))
        const afterRefresh = hold()
        await retitle('回潮')
        await save()
        await requested(2)
        await act(async () => beforeRefresh(CONFLICT))
        await landed(1)
        await expect.element(conflict(2)).not.toBeInTheDocument()
        await act(async () => afterRefresh({}))
        await landed(2)
        await expect.element(conflict(2)).not.toBeInTheDocument()
      })

      it('同一章旧结果晚于新结果返回：显示新结果，撤销按新内容重查', async () => {
        planned()
        await renderPage()
        const older = hold()
        await save()
        await requested(1)
        const newer = hold()
        await retitle('回潮')
        await save()
        await requested(2)
        await act(async () => newer(CONFLICT))
        await expect.element(conflict(2)).toBeVisible()
        await act(async () => older({}))
        await landed(2)
        await expect.element(conflict(2)).toBeVisible()
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await requested(3)
        expect(calls('db:blueprint-relationship-hints')[2]?.[1]).toMatchObject([{ chapterNumber: 2, title: '回潮' }])
      })

      it('新的保存还没出结果就撤销豁免：按新内容重查', async () => {
        planned()
        await renderPage()
        await save()
        await expect.element(conflict(2)).toBeVisible()
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        const pendingSave = hold()
        await retitle('回潮')
        await save()
        await requested(2)
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await requested(3)
        expect(calls('db:blueprint-relationship-hints')[2]?.[1]).toMatchObject([{ chapterNumber: 2, title: '回潮' }])
        await act(async () => pendingSave({}))
      })

      it('预检在途时豁免这一章：结果迟到，提示不回来，撤销仍按新内容重查', async () => {
        planned()
        await renderPage()
        await save()
        await expect.element(conflict(2)).toBeVisible()
        const pendingSave = hold()
        await retitle('回潮')
        await save()
        await requested(2)
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        await act(async () => pendingSave(CONFLICT))
        await landed(2)
        await expect.element(conflict(2)).not.toBeInTheDocument()
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await requested(3)
        expect(calls('db:blueprint-relationship-hints')[2]?.[1]).toMatchObject([{ chapterNumber: 2, title: '回潮' }])
      })

      it('全书豁免作废别的章在途的预检', async () => {
        planned()
        await renderPage()
        await save()
        await chapter(3)
        const third = hold()
        await save()
        await requested(2)
        await chapter(2)
        await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
        await expect.element(page.getByText('已记下，全书不再提示。')).toBeVisible()
        await act(async () => third({ 3: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }))
        await landed(2)
        await chapter(3)
        await expect.element(page.getByRole('textbox', { name: '章节标题' })).toHaveValue('灯室')
        await expect.element(conflict(3)).not.toBeInTheDocument()
      })

      it('这一章的豁免不作废别的章在途的预检', async () => {
        planned()
        await renderPage()
        await save()
        await chapter(3)
        const third = hold()
        await save()
        await requested(2)
        await chapter(2)
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        await act(async () => third({ 3: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }))
        await landed(2)
        await chapter(3)
        await expect.element(conflict(3)).toBeVisible()
      })

      it('不同章的预检互不作废', async () => {
        planned()
        await renderPage()
        const second = hold()
        await save()
        await requested(1)
        await chapter(3)
        const third = hold()
        await save()
        await requested(2)
        await act(async () => third({ 3: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }))
        await expect.element(conflict(3)).toBeVisible()
        await act(async () => second(CONFLICT))
        await landed(2)
        await expect.element(conflict(3)).toBeVisible()
        await chapter(2)
        await expect.element(conflict(2)).toBeVisible()
      })
    })

    describe('豁免之后的提示状态', () => {
      const chapter = (number: number) => act(async () => page.getByRole('button', { name: new RegExp(`^${number}[^0-9]`) }).click())
      const conflict = (number: number) => page.getByText(new RegExp(`第 ${number} 章蓝图把 林岚 和 守塔人`))

      it('全书豁免后，别的章已显示过的同一条提示也消失', async () => {
        planned()
        committedHints = { ...committedHints, 3: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
        await renderPage()
        await save()
        await chapter(3)
        await save()
        await expect.element(conflict(3)).toBeVisible()
        await chapter(2)
        await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
        await expect.element(page.getByText('已记下，全书不再提示。')).toBeVisible()
        await chapter(3)
        await expect.element(page.getByRole('textbox', { name: '章节标题' })).toHaveValue('灯室')
        await expect.element(conflict(3)).not.toBeInTheDocument()
      })

      it('撤销全书豁免后，别的章的提示恢复', async () => {
        planned()
        committedHints = { ...committedHints, 3: [{ from: '林岚', to: '守塔人', relation: '亲密同伴' }] }
        await renderPage()
        await save()
        await chapter(3)
        await save()
        await chapter(2)
        await act(async () => page.getByRole('button', { name: '全书都不再提示' }).click())
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await expect.element(conflict(2)).toBeVisible()
        await chapter(3)
        await expect.element(conflict(3)).toBeVisible()
      })

      it('豁免后作者又改了这一章并保存，撤销按最新保存的内容重查', async () => {
        planned()
        await renderPage()
        await save()
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await act(async () => page.getByLabelText(/作者微操指导/).fill('两人在这一章和解。'))
        await save()
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await vi.waitFor(() => expect(exemptions).toMatchObject([{ revoked: true }]))
        await expect.element(page.getByRole('button', { name: '撤销' })).not.toBeInTheDocument()
        await expect.element(conflict(2)).not.toBeInTheDocument()
      })

      const toasts = () => [...document.querySelectorAll('.pi-toast')].map(toast => toast.textContent)

      it('豁免没存上：提示留着，告诉作者再点一次', async () => {
        planned()
        await renderPage()
        await save()
        await expect.element(conflict(2)).toBeVisible()
        exemptionWritesFail = true
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await vi.waitFor(() => expect(toasts()).toContain('没记下，提示还在。再点一次试试。'))
        await expect.element(conflict(2)).toBeVisible()
        await expect.element(page.getByText('已记下，这一章不再提示。')).not.toBeInTheDocument()
      })

      it('撤销没存上：「已记下」留着，告诉作者再点一次', async () => {
        planned()
        await renderPage()
        await save()
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        exemptionWritesFail = true
        await act(async () => page.getByRole('button', { name: '撤销' }).click())
        await vi.waitFor(() => expect(toasts()).toContain('没撤销，这条还是不提示。再点一次试试。'))
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        await expect.element(conflict(2)).not.toBeInTheDocument()
      })

      it('豁免已保存但重查失败：提示不和「已记下」同时显示', async () => {
        planned()
        await renderPage()
        await save()
        await expect.element(conflict(2)).toBeVisible()
        exemptionsFail = true
        await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
        await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
        await expect.element(conflict(2)).not.toBeInTheDocument()
      })
    })

    it('回执读不出来时保存照常，不提示也不报错', async () => {
      planned()
      hintsFail = true
      await renderPage()
      await save()
      await vi.waitFor(() => expect(calls('db:blueprint-relationship-hints').length).toBeGreaterThan(0))
      await expect.element(page.getByText(/依据：/)).not.toBeInTheDocument()
      await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
    })

    it('切到别的章「已记下」就消失，切回来也不再出现', async () => {
      planned()
      await renderPage()
      await save()
      await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
      const noted = page.getByText('已记下，这一章不再提示。')
      await expect.element(noted).toBeVisible()
      await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
      await expect.element(noted).not.toBeInTheDocument()
      await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
      await expect.element(page.getByRole('textbox', { name: '章节标题' })).toHaveValue('同行')
      await expect.element(noted).not.toBeInTheDocument()
      expect(exemptions).toMatchObject([{ chapterNumber: 2, revoked: false }])
    })

    it('按钮把作者带到这个角色：角色名单打开，选中关系所属的人', async () => {
      planned()
      const cards = [{ characterId: 'z', name: '路人' }, { characterId: 'a', name: '林岚' }]
      const original = useCharacterStore.getState()
      useCharacterStore.setState({ characters: cards as never, dataProjectSession: SESSION, loadingProjectSession: null, lastError: null, selectedId: 'z' })
      try {
        await renderPage()
        await save()
        await act(async () => page.getByRole('button', { name: '去看这个角色' }).click())
        expect(useEditorStore.getState().tabs.map(tab => tab.type)).toContain('character')
        expect(useCharacterStore.getState().selectedId).toBe('a')
      } finally {
        useCharacterStore.setState(original)
      }
    })

    it('角色名单还在随打开作品读取时点按钮，读完选中的仍是关系所属的人', async () => {
      planned()
      const original = useCharacterStore.getState()
      useCharacterStore.getState().beginProjectLoad(PROJECT_PATH)
      try {
        await renderPage()
        await save()
        await act(async () => page.getByRole('button', { name: '去看这个角色' }).click())
        await act(async () => useCharacterStore.getState().load(PROJECT_PATH, SESSION))
        const { characters, selectedId } = useCharacterStore.getState()
        expect(characters.find(card => card.characterId === selectedId)?.name).toBe('林岚')
      } finally {
        useCharacterStore.setState(original)
      }
    })

    it('蓝图列了已死的角色：保存成功，提示写明依据，不带去角色的按钮', async () => {
      projections = [{
        draftId: 1, chapterNumber: 1, chapterTitle: '旧港', chapterNotes: '',
        source: { draftId: 1, finalizationId: 'finalization-1', chapterNumber: 1, contentHash: 'a'.repeat(64) },
        sourceStatus: 'current',
        facts: [{ category: 'character-state', entities: ['守塔人'], statement: '守塔人已经死亡。', sourceChapter: 1, evidence: '守塔人没有再回来。' }],
      }]
      await renderPage()
      await save()
      expect(calls('db:blueprint-upsert')).toHaveLength(1)
      await expect.element(page.getByText(/“守塔人”处于死亡终态/)).toBeVisible()
      await expect.element(page.getByText('依据：第 1 章 · 守塔人没有再回来。')).toBeVisible()
      await expect.element(page.getByRole('button', { name: '这是有意安排' })).toBeVisible()
      await expect.element(page.getByRole('button', { name: '去看这个角色' })).not.toBeInTheDocument()
    })

    it('读节点失败时保存照常，不提示也不报错', async () => {
      planned()
      nodesFail = true
      await renderPage()
      await save()
      await vi.waitFor(() => expect(invoke.mock.calls.some(call => call[0] === 'db:character-continuity-preflight-nodes')).toBe(true))
      await expect.element(page.getByText(/依据：/)).not.toBeInTheDocument()
      await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
    })

    it('英文界面的提示和按钮都是英文', async () => {
      planned()
      await renderPage()
      await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
      await save('Save chapter')
      await expect.element(page.getByText('The chapter 2 blueprint has 林岚 and 守塔人 as “亲密同伴”, but from chapter 1 they are “决裂”.')).toBeVisible()
      await expect.element(page.getByText('Basis: Your notes · 决裂')).toBeVisible()
      await expect.element(page.getByRole('button', { name: 'This is intentional' })).toBeVisible()
      await expect.element(page.getByRole('button', { name: 'View character' })).toBeVisible()
    })
  })

  it('保存此章只写当前一章', async () => {
    await renderPage()
    await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('旧港潮汐'))
    await act(async () => page.getByRole('button', { name: '保存此章' }).click())
    await vi.waitFor(() => expect(calls('db:blueprint-upsert').map(call => call[1])).toMatchObject([{ chapterNumber: 1, title: '旧港潮汐' }]))
  })

  it('保存此章、删除此章、清空蓝图之后项目树不重读目录：蓝图只在数据库里', async () => {
    initProjectService()
    try {
      await renderPage()
      await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('旧港潮汐'))
      await act(async () => page.getByRole('button', { name: '保存此章' }).click())
      await vi.waitFor(() => expect(calls('db:blueprint-upsert')).toHaveLength(1))
      await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
      await act(async () => page.getByRole('button', { name: '第 3 章更多操作' }).click())
      await act(async () => page.getByRole('group', { name: '危险' }).getByRole('menuitem', { name: '删除此章…' }).click())
      await act(async () => page.getByRole('dialog', { name: '删除第 3 章蓝图？' }).getByRole('button', { name: '删除此章' }).click())
      await vi.waitFor(() => expect(calls('db:blueprint-delete')).toHaveLength(1))
      await act(async () => page.getByRole('button', { name: '更多蓝图操作' }).click())
      await act(async () => page.getByRole('menuitem', { name: '清空全部蓝图…' }).click())
      await act(async () => page.getByRole('dialog', { name: '清空全部蓝图？' }).getByRole('button', { name: '清空全部' }).click())
      await vi.waitFor(() => expect(calls('db:blueprint-clear-all')).toHaveLength(1))
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
      expect(calls('fs:list-dir')).toEqual([])
    } finally {
      disposeProjectService()
    }
  })

  it('保存此章与保存全部成功后通知流程脊、Ctrl P 重读蓝图；保存失败不通知', async () => {
    const refreshes: string[][] = []
    const off = globalEventBus.on('REFRESH_RESOURCE', ({ resources }) => { refreshes.push([...resources]) })
    try {
      await renderPage()
      await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('旧港潮汐'))
      await act(async () => page.getByRole('button', { name: '保存此章' }).click())
      await vi.waitFor(() => expect(refreshes).toEqual([['blueprints']]))

      const save = editorSaveHandler({ id: 'chapter-card-editor', type: 'chapter-card', projectKey: PROJECT_PATH })
      await act(async () => { await save!() })
      expect(refreshes).toEqual([['blueprints'], ['blueprints']])

      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:blueprint-upsert'
        ? { success: false, failure: { code: 'BLUEPRINT_WRITE_FAILED', note: { key: 'error.blueprintWriteFailed' } } } : base(channel, ...args))
      await act(async () => page.getByRole('button', { name: '保存此章' }).click())
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(refreshes).toHaveLength(2)
    } finally {
      off()
    }
  })

  it('保存此章与开始生成进行中时按钮带 aria-busy，结束后撤掉', async () => {
    await renderPage()
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    const gates = new Map<string, () => void>()
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:blueprint-upsert' || channel === 'config:set') await new Promise<void>(resolve => gates.set(channel, resolve))
      return base(channel, ...args)
    })
    await act(async () => page.getByRole('button', { name: '保存此章' }).click())
    const saving = page.getByRole('button', { name: '保存中…' })
    await expect.element(saving).toHaveAttribute('aria-busy', 'true')
    await act(async () => gates.get('db:blueprint-upsert')!())
    await expect.element(page.getByRole('button', { name: '保存此章' })).not.toHaveAttribute('aria-busy')

    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await act(async () => dialog.getByLabelText('蓝图起始章').fill('5'))
    await act(async () => dialog.getByLabelText('蓝图结束章').fill('7'))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await vi.waitFor(() => expect(gates.has('config:set')).toBe(true))
    await expect.element(dialog.getByRole('button', { name: '启动中…' })).toHaveAttribute('aria-busy', 'true')
    await act(async () => gates.get('config:set')!())
    await expect.element(dialog.getByRole('button', { name: '开始生成' })).not.toHaveAttribute('aria-busy')
  })

  it('英文界面里作品只有一章时生成范围写 All 1 chapter', async () => {
    useProjectStore.setState({ currentProject: { ...project(), novelConfig: { ...project().novelConfig, totalChapters: 1 } } })
    stored = [blueprint(1, '旧港')]
    await renderPage()
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    await act(async () => page.getByRole('button', { name: 'Generate blueprints' }).click())
    const full = await vi.waitFor(() => [...document.querySelectorAll('[role="dialog"] .stage-bp-option')].find(option => option.textContent?.startsWith('All'))!)
    expect(full.textContent).toBe('All 1 chapter')
  })

  it('出场人物可以逐个添加与移除', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '移除 守塔人' }).click())
    await act(async () => page.getByLabelText('出场人物').fill('沈砺'))
    await act(async () => page.getByLabelText('出场人物').element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const save = editorSaveHandler({ id: 'chapter-card-editor', type: 'chapter-card', projectKey: PROJECT_PATH })
    await act(async () => { await save!() })
    const [[, saved]] = calls('db:blueprint-upsert-many')
    expect((saved as ChapterBlueprint[])[0].characters).toEqual(['林岚', '沈砺'])
  })

  it('出场人物重名：一次输入两遍只加一个；已有重名时移除一个只少一个', async () => {
    stored = [{ ...blueprint(1, '旧港'), characters: ['林岚', '守塔人', '守塔人'] }, blueprint(2, '北堤')]
    await renderPage()
    await act(async () => page.getByRole('button', { name: '移除 守塔人' }).first().click())
    await act(async () => page.getByLabelText('出场人物').fill('沈砺、沈砺'))
    await act(async () => page.getByLabelText('出场人物').element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const save = editorSaveHandler({ id: 'chapter-card-editor', type: 'chapter-card', projectKey: PROJECT_PATH })
    await act(async () => { await save!() })
    const [[, saved]] = calls('db:blueprint-upsert-many')
    expect((saved as ChapterBlueprint[])[0].characters).toEqual(['林岚', '守塔人', '沈砺'])
  })

  it('输入法组字时按回车是选词，不把拼音当人物加进来', async () => {
    await renderPage()
    const input = page.getByLabelText('出场人物')
    await act(async () => input.fill('shen'))
    await act(async () => input.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
    expect((input.element() as HTMLInputElement).value).toBe('shen')
    expect([...container!.querySelectorAll('button[aria-label^="移除 "]')].map(button => button.getAttribute('aria-label'))).toEqual(['移除 林岚', '移除 守塔人'])
  })

  it('生成蓝图选覆盖时先危险确认，取消后不启动，生成对话框回来且不当作错误', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await expect.element(dialog).toBeVisible()
    await act(async () => dialog.getByRole('button', { name: '覆盖' }).click())
    await expect.element(dialog.getByText('已有蓝图会被覆盖，开始前再确认一次')).toBeVisible()
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    const confirm = page.getByRole('dialog', { name: '覆盖已有蓝图？' })
    await expect.element(confirm).toHaveTextContent('已有的 3 章蓝图会被新蓝图替换')
    expect(calls('db:project-core-get')).toHaveLength(0)
    await act(async () => confirm.getByRole('button', { name: '取消' }).click())
    await expect.element(dialog.getByRole('button', { name: '开始生成' })).toBeVisible()
    expect(dialog.getByRole('alert').query()).toBeNull()
    expect(calls('db:project-core-get')).toHaveLength(0)
  })

  it('指定范围只补没有蓝图的章，不出现覆盖选项与覆盖提示', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await act(async () => dialog.getByRole('button', { name: '覆盖' }).click())
    await expect.element(dialog.getByText('已有蓝图会被覆盖，开始前再确认一次')).toBeVisible()
    await act(async () => dialog.getByLabelText('蓝图起始章').fill('5'))
    await expect.element(dialog.getByText('已有蓝图会被覆盖，开始前再确认一次')).not.toBeInTheDocument()
    expect(dialog.getByRole('button', { name: '覆盖' }).query()).toBeNull()
  })

  it('指定范围后取消架构警告：对话框回来，作者填的起止章还在，不当作错误', async () => {
    projectCore = { premise: '灯塔'.repeat(40) }
    await renderPage()
    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await act(async () => dialog.getByLabelText('蓝图起始章').fill('5'))
    await act(async () => dialog.getByLabelText('蓝图结束章').fill('7'))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    const warning = page.getByRole('dialog', { name: '架构还不完整' })
    await expect.element(warning).toBeVisible()
    await act(async () => warning.getByRole('button', { name: '取消' }).click())
    await expect.element(dialog.getByLabelText('蓝图起始章')).toHaveValue(5)
    await expect.element(dialog.getByLabelText('蓝图结束章')).toHaveValue(7)
    expect(dialog.getByRole('alert').query()).toBeNull()
  })

  it('指定范围后启动失败：对话框回来写明原因，作者填的起止章还在', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: 'AI 生成蓝图' }).click())
    const dialog = page.getByRole('dialog', { name: 'AI 生成蓝图' })
    await act(async () => dialog.getByLabelText('蓝图起始章').fill('5'))
    await act(async () => dialog.getByLabelText('蓝图结束章').fill('7'))
    await act(async () => dialog.getByRole('button', { name: '开始生成' }).click())
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('还没有「故事前提」')
    await expect.element(dialog.getByLabelText('蓝图起始章')).toHaveValue(5)
    await expect.element(dialog.getByLabelText('蓝图结束章')).toHaveValue(7)
  })

  it('批量创作对话框从权威下一章开始，按章数显示主按钮', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '批量创作' }).click())
    const dialog = page.getByRole('dialog', { name: '批量创作' })
    await expect.element(dialog.getByText('第 2 章', { exact: true })).toBeVisible()
    await act(async () => dialog.getByLabelText(/写几章/).fill('4'))
    await expect.element(dialog.getByRole('button', { name: '开始写 4 章' })).toBeVisible()
    await act(async () => dialog.getByRole('radio', { name: /自动定稿/ }).click())
    await expect.element(dialog.getByRole('button', { name: '继续确认自动定稿' })).toBeVisible()
  })

  it('「写几章」清空后重新输入：删掉 1 再输 3 得 3，不是 13；空着离开回到 1', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '批量创作' }).click())
    const count = page.getByRole('dialog', { name: '批量创作' }).getByLabelText(/写几章/)
    const input = count.element() as HTMLInputElement
    await act(async () => input.focus())
    await userEvent.keyboard('{End}{Backspace}')
    await userEvent.keyboard('3')
    expect(input.value).toBe('3')
    await userEvent.keyboard('{Backspace}')
    await act(async () => input.blur())
    expect(input.value).toBe('1')
  })

  it('更多蓝图操作里新建章节：新章接在权威下一章已有蓝图之后并被选中', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '更多蓝图操作' }).click())
    await act(async () => page.getByRole('menuitem', { name: '新建章节' }).click())
    await expect.element(page.getByRole('button', { name: /^4\D/ })).toHaveAttribute('aria-current', 'true')
    await expect.element(page.getByRole('region', { name: '第 4 章蓝图' })).toBeVisible()
  })

  it('写作请求落到这一页：可写的那一章自动弹出写作弹层，写不了的章丢掉请求', async () => {
    useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 2 } })
    await renderPage()
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' })).toBeVisible()
    expect(useStageStore.getState().writeRequest).toBeNull()

    await act(async () => root?.render(null))
    useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 3 } })
    await renderPage()
    await vi.waitFor(() => expect(useStageStore.getState().writeRequest).toBeNull())
    expect(page.getByRole('dialog', { name: '本次写作选项' }).query()).toBeNull()
  })

  it('蓝图重新加载时页面与打开的弹层都留着，作者刚写的指导不丢', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByLabelText(/作者微操指导/).fill('作者刚写的指导'))
    await refreshBlueprints()
    await expect.element(popover.getByLabelText(/作者微操指导/)).toHaveValue('作者刚写的指导')
  })

  it('删除确认期间蓝图重新加载：确认框仍是作者选的那一章，删的也是它，选中不跳回', async () => {
    await renderPage(2)
    await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
    await act(async () => page.getByRole('button', { name: '第 3 章更多操作' }).click())
    await act(async () => page.getByRole('group', { name: '危险' }).getByRole('menuitem', { name: '删除此章…' }).click())
    await expect.element(page.getByRole('dialog', { name: '删除第 3 章蓝图？' })).toBeVisible()
    await refreshBlueprints()
    expect(container?.querySelector('.stage-bp-plan-item[aria-current] .stage-bp-plan-no')?.textContent).toBe('3')
    const confirm = page.getByRole('dialog', { name: /^删除第 \d+ 章蓝图？$/ })
    await expect.element(confirm).toHaveAccessibleName('删除第 3 章蓝图？')
    await act(async () => confirm.getByRole('button', { name: '删除此章' }).click())
    await vi.waitFor(() => expect(calls('db:blueprint-delete').map(call => call[1])).toEqual([3]))
  })

  it('删除确认期间这一章已被别处删掉：确认后不会改删别的章', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: /^3\D/ }).click())
    await act(async () => page.getByRole('button', { name: '第 3 章更多操作' }).click())
    await act(async () => page.getByRole('group', { name: '危险' }).getByRole('menuitem', { name: '删除此章…' }).click())
    stored = stored.filter(item => item.chapterNumber !== 3)
    await refreshBlueprints()
    const confirm = page.getByRole('dialog', { name: '删除第 3 章蓝图？' })
    await act(async () => confirm.getByRole('button', { name: '删除此章' }).click())
    await expect.element(confirm).not.toBeInTheDocument()
    expect(calls('db:blueprint-delete')).toEqual([])
  })

  it('下一章变了，写作弹层按新的一章重建，上一章没用掉的指导不带过去', async () => {
    await renderPage()
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await act(async () => page.getByRole('dialog', { name: '本次写作选项' }).getByLabelText(/作者微操指导/).fill('只给第 2 章的指导'))
    nextChapter = 3
    await refreshBlueprints()
    await expect.element(page.getByRole('button', { name: '写第 3 章' })).toBeVisible()
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' }).getByLabelText(/作者微操指导/)).toHaveValue('')
  })
})

describe('批量创作的每章目标标签跟作品写作语言走', () => {
  it.each([
    ['en-US', 'zh-CN', 'zh-CN', '批量创作', '每章目标词数'],
    ['zh-CN', 'en-US', 'en-US', 'Batch write', 'Target characters'],
  ] as const)('%s 作品在 %s 界面写 %s', async (writingLanguage, interfaceLocale, locale, open, label) => {
    useProjectStore.setState({ currentProject: { ...project(), novelConfig: { ...project().novelConfig, writingLanguage } } })
    useLocaleStore.setState({ interfaceLocale, locale })
    try {
      await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
      await act(async () => page.getByRole('button', { name: open }).click())
      await expect.element(page.getByRole('dialog', { name: open }).getByLabelText(label, { exact: true })).toBeVisible()
    } finally {
      useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
    }
  })
})

describe('日文界面的批量创作', () => {
  it('每章目标的标签不写死「字数」，英文作品按词计也说得对', async () => {
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    try {
      await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
      await act(async () => page.getByRole('button', { name: '一括執筆' }).click())
      const dialog = page.getByRole('dialog', { name: '一括執筆' })
      await expect.element(dialog.getByLabelText('1章あたりの目標の長さ')).toBeVisible()
      expect(document.body.textContent).not.toContain('目標字数')
    } finally {
      useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
    }
  })
})

describe('保存此章被主进程拒绝时按界面语言说明（#939）', () => {
  it.each([
    ['zh-CN', '保存此章', '保存失败'],
    ['en-US', 'Save chapter', 'Could not save the blueprint.'],
    ['ja-JP', 'この章を保存', 'ブループリントを保存できませんでした。'],
  ] as const)('%s', async (locale, saveLabel, summary) => {
    useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'zh-CN' ? 'zh-CN' : 'en-US' })
    try {
      await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={PROJECT_PATH} /></div>))
      const save = page.getByRole('button', { name: saveLabel })
      await expect.element(save).toBeVisible()
      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:blueprint-upsert'
        ? { success: false, failure: { code: 'BLUEPRINT_WRITE_FAILED', note: { key: 'error.blueprintWriteFailed' } } } : base(channel, ...args))

      await act(async () => save.click())

      await vi.waitFor(() => expect([...document.querySelectorAll('.pi-toast')].map(toast => toast.textContent))
        .toEqual([`${summary}${translate(locale, 'error.blueprintWriteFailed')}`]))
    } finally {
      for (const close of document.querySelectorAll<HTMLButtonElement>('.pi-toast:not([data-exiting]) button[aria-label]')) await act(async () => close.click())
      await vi.waitFor(() => expect(document.querySelector('.pi-toast')).toBeNull())
      useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
    }
  })
})

describe('蓝图页开着时在运行侧页放弃蓝图恢复稿（#608）', () => {
  const recovery = (runId: string, createdAtMs: number) => ({
    handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: `根${runId}`, runId }, operation: 'chapter-blueprint-directory',
    blueprintRecovery: { writeState: 'ready', draft: `第 15–16 章蓝图（${runId}）`, editRange: { from: 15, to: 16 } },
    planningDraft: { requestedRange: { from: 15, to: 16 }, createdAtMs, standing: 'open' },
    planningContinuation: { state: 'ready', remainingRange: { from: 16, to: 16 } },
  })
  let open: ReturnType<typeof recovery>[]
  let reply: { resolve: () => void; reject: (reason: Error) => void } | undefined
  let dismissalFails: boolean

  beforeEach(() => {
    open = [recovery('最新', 2000)]
    reply = undefined
    dismissalFails = false
    const fallback = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: open, editors: [], reviews: [], drafts: [], batches: [], partial: false }
      if (channel === 'generation:find-blueprint-recovery') return [...open].sort((a, b) => b.planningDraft.createdAtMs - a.planningDraft.createdAtMs)[0] ?? null
      if (channel === 'generation:set-recovery-abandoned') {
        const runId = (args[0] as { handle: { runId: string } }).handle.runId
        if (!dismissalFails) open = open.filter(item => item.handle.runId !== runId)
        return new Promise<void>((resolve, reject) => { reply = { resolve, reject } })
      }
      if (channel === 'db:recovery-candidate-list' || channel === 'skills:list-user') return []
      if (channel === 'fs:check-exists') return false
      return fallback(channel, ...args)
    })
  })

  async function renderWithRunSheet() {
    await act(async () => root?.render(
      <div className="paper-ink">
        <StageBlueprint projectKey={PROJECT_PATH} />
        <RunSheet sheet={{ kind: 'run', tab: 'active' }} />
      </div>,
    ))
    await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
    await vi.waitFor(() => expect(banner()).toBeTruthy())
    await vi.waitFor(() => expect(document.querySelector('.run-recovery > .run-card')).toBeTruthy())
  }
  const banner = () => [...document.querySelectorAll('.pi-notice')].find(notice => notice.querySelector('.pi-notice-title')?.textContent === '有一份蓝图恢复稿')
  const bannerEdit = () => [...banner()!.querySelectorAll('button')].find(item => item.textContent === '编辑恢复稿')!
  const sheetButton = (name: string) => [...document.querySelector('.run-recovery > .run-card')!.querySelectorAll('button')].find(item => item.textContent === name)!
  async function dismissNewestInRunSheet() {
    await act(async () => sheetButton('不再恢复').click())
  }
  const openedRecoveryTabs = () => useEditorStore.getState().tabs.flatMap(tab => tab.planningRecovery ? [tab.planningRecovery.handle.runId] : [])

  it('放弃唯一一份：横幅与「编辑恢复稿」立即消失，不用重新进入蓝图页', async () => {
    await renderWithRunSheet()
    await dismissNewestInRunSheet()
    await act(async () => reply!.resolve())
    await vi.waitFor(() => expect(banner()).toBeUndefined())
    expect(document.querySelector('.run-recovery')).toBeNull()
  })

  it('同范围还有更早一份：横幅留着，「编辑恢复稿」打开更早的那份', async () => {
    open = [recovery('更早', 1000), recovery('最新', 2000)]
    await renderWithRunSheet()
    await dismissNewestInRunSheet()
    await act(async () => reply!.resolve())
    await act(async () => bannerEdit().click())
    await vi.waitFor(() => expect(openedRecoveryTabs()).toEqual(['更早']))
  })

  it('放弃失败：横幅仍指向原来那份，运行侧页说明失败', async () => {
    dismissalFails = true
    await renderWithRunSheet()
    await dismissNewestInRunSheet()
    await act(async () => reply!.reject(new Error('GENERATION_PLANNING_RECOVERY_IN_FLIGHT')))
    await vi.waitFor(() => expect(document.querySelector('.run-recovery [role="alert"]')?.textContent).toBeTruthy())
    expect(sheetButton('不再恢复')).toBeTruthy()
    await act(async () => bannerEdit().click())
    await vi.waitFor(() => expect(openedRecoveryTabs()).toEqual(['最新']))
  })

  it('放弃的回复还没到时点横幅的「编辑恢复稿」：不会打开已放弃的那份', async () => {
    await renderWithRunSheet()
    await dismissNewestInRunSheet()
    await act(async () => bannerEdit().click())
    await act(async () => reply!.resolve())
    expect(openedRecoveryTabs()).toEqual([])
    await vi.waitFor(() => expect(banner()).toBeUndefined())
    expect(openedRecoveryTabs()).toEqual([])
  })
})

describe('蓝图页打开蓝图恢复稿时读取失败（#608）', () => {
  it('点横幅的「编辑恢复稿」时读不到恢复稿：提示恢复稿还在、没能打开，让作者再点一次', async () => {
    const recovery = { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: '根', runId: '最新' },
      blueprintRecovery: { writeState: 'ready', draft: '第 15–16 章蓝图', editRange: { from: 15, to: 16 } },
      planningDraft: { requestedRange: { from: 15, to: 16 }, createdAtMs: 1, standing: 'open' } }
    let findFails = false
    const fallback = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:find-blueprint-recovery') {
        if (findFails) throw new Error('GENERATION_DATABASE_NOT_READY')
        return recovery
      }
      return fallback(channel, ...args)
    })
    await renderPage()
    await expect.element(page.getByRole('button', { name: '编辑恢复稿' })).toBeVisible()
    findFails = true
    await act(async () => page.getByRole('button', { name: '编辑恢复稿' }).click())
    await vi.waitFor(() => expect([...document.querySelectorAll('.pi-toast')].map(toast => toast.textContent))
      .toContain('恢复稿还在，但没能打开读取时出错。请再点一次「编辑恢复稿」。'))
    expect(useEditorStore.getState().tabs.filter(tab => tab.planningRecovery)).toEqual([])
  })
})

describe('蓝图页的恢复稿横幅跟着主进程的判定走（#608）', () => {
  let current: unknown
  beforeEach(() => {
    current = { handle: { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: '根', runId: '最新' },
      blueprintRecovery: { writeState: 'ready', draft: '第 15–16 章蓝图', editRange: { from: 15, to: 16 } },
      planningDraft: { requestedRange: { from: 15, to: 16 }, createdAtMs: 1, standing: 'open' } }
    const fallback = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'generation:find-blueprint-recovery' ? current : fallback(channel, ...args))
  })
  const banner = () => [...document.querySelectorAll('.pi-notice-title')].find(title => title.textContent === '有一份蓝图恢复稿')

  it('点「编辑恢复稿」时已经没有可给的恢复稿：不打开，横幅随之消失', async () => {
    await renderPage()
    await expect.element(page.getByRole('button', { name: '编辑恢复稿' })).toBeVisible()
    current = null
    await act(async () => page.getByRole('button', { name: '编辑恢复稿' }).click())
    await vi.waitFor(() => expect(banner()).toBeUndefined())
    expect(useEditorStore.getState().tabs.filter(tab => tab.planningRecovery)).toEqual([])
  })

  it('缺的章节在页面开着时都存了正式蓝图：横幅随蓝图刷新一起消失', async () => {
    await renderPage()
    await expect.element(page.getByRole('button', { name: '编辑恢复稿' })).toBeVisible()
    current = null
    await refreshBlueprints()
    await vi.waitFor(() => expect(banner()).toBeUndefined())
  })
})

describe('AI 检查（蓝图正文对照时间线）', () => {
  const HANDLE = { projectId: 'stage-blueprint', epoch: 'epoch', rootActionId: 'root', runId: 'run' }
  const EARLIER = { ...HANDLE, rootActionId: 'earlier-root', runId: 'earlier' }
  const NODE = { eventId: 'relation:add:line', since: { zhCN: '第 1 章起', enUS: 'from chapter 1' }, fromChapter: 1, subjectName: '林岚', aspect: 'relation', targetName: '守塔人', value: '决裂' }
  const finding = (chapterNumber: number, issue: string, ...more: { issue: string; suggestion: string }[]) =>
    ({ chapterNumber, eventIds: ['relation:add:line'], points: [{ issue, suggestion: '改成对峙。' }, ...more] })
  const recovery = (over: Record<string, unknown>) => ({
    view: { handle: HANDLE, status: 'running', budgetDiagnostics: [], artifacts: [], candidates: [] }, modelId: 'grok', attemptCount: 0, effects: [], sourceStatus: 'current',
    context: { projectId: 'stage-blueprint', kind: 'continuity', input: { kind: 'continuity' }, chapters: frozen, nodes: [NODE] }, ...over,
  })
  const checked = (findings: ReturnType<typeof finding>[]) => ({ attemptCount: 1, artifact: { artifactId: 'a', revision: 1, textHash: 'h' },
    result: { kind: 'continuity', checkedThroughChapter: 3, droppedFindings: 0, findings } })
  const fromEarlier = (over: Record<string, unknown>) => {
    const value = recovery(over) as { view: { handle: typeof HANDLE } }
    return 'view' in over ? value : { ...value, view: { ...value.view, handle: EARLIER } }
  }
  let read: Record<string, unknown>
  let latest: Record<string, unknown> | null
  let earlier: Record<string, unknown>
  let nodes: ContinuityNode[]
  let frozen: ReturnType<typeof continuityCheckChapter>[]

  beforeEach(() => {
    read = checked([finding(2, '第 2 章写两人并肩，节点说已决裂。'), finding(3, '第 3 章同样写成同伴。')])
    latest = null
    earlier = read
    nodes = [BROKEN_NODE]
    frozen = stored.slice(1).map(continuityCheckChapter)
    useLLMStore.setState({ models: [{ id: 'grok', name: 'grok', provider: 'openai', protocol: 'openai', modelName: 'grok', apiKey: 'k', baseUrl: 'https://x.test/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'] }] as never, defaultModelId: 'grok', loaded: true })
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'graph-generation:latest-continuity') return latest && fromEarlier(latest)
      if (channel === 'db:character-continuity-preflight-nodes') return nodes
      if (channel === 'graph-generation:begin') return recovery({})
      if (channel === 'graph-generation:execute') return { run: recovery({}).view }
      if (channel === 'graph-generation:read')
        return (args[0] as { handle: typeof HANDLE }).handle.runId === EARLIER.runId ? fromEarlier(earlier) : recovery(read)
      return base(channel, ...args)
    })
  })
  const check = () => act(async () => page.getByRole('button', { name: 'AI 检查', exact: true }).click())
  const refreshAndRecover = async (gated = 0) => {
    const before = calls('graph-generation:latest-continuity').length
    await refreshBlueprints()
    await vi.waitFor(() => {
      expect(calls('graph-generation:latest-continuity').length).toBeGreaterThan(before)
      expect(invoke.mock.settledResults.filter(result => result.type === 'incomplete')).toHaveLength(gated)
    })
  }

  it('点按钮发一次，结论按章显示，依据是章号和节点内容，不露 eventId', async () => {
    await renderPage(2)
    await check()
    expect(calls('graph-generation:begin')).toHaveLength(1)
    expect(calls('graph-generation:begin')[0]![1]).toMatchObject({ input: { kind: 'continuity' }, modelId: 'grok' })
    expect(calls('graph-generation:execute')).toHaveLength(1)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await expect.element(page.getByText('依据：第 1 章起，林岚和守塔人是「决裂」')).toBeVisible()
    await expect.element(page.getByText('建议：改成对峙。')).toBeVisible()
    expect(document.body.textContent).not.toContain('relation:add:line')
    await expect.element(page.getByText('第 3 章同样写成同伴。')).not.toBeInTheDocument()
    await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).toBeVisible()
    await act(async () => page.getByRole('button', { name: '第 3 章', exact: true }).click())
    await expect.element(page.getByText('第 3 章同样写成同伴。')).toBeVisible()
  })

  it('总结里的章号静止时就带按钮边框，键盘能聚焦并用回车跳过去', async () => {
    await renderPage(2)
    await check()
    const jump = page.getByRole('button', { name: '第 3 章', exact: true }).element() as HTMLButtonElement
    const border = getComputedStyle(jump)
    expect(border.borderTopStyle).toBe('solid')
    expect(border.borderTopColor).not.toBe('rgba(0, 0, 0, 0)')
    jump.focus()
    expect(document.activeElement).toBe(jump)
    await act(async () => userEvent.keyboard('{Enter}'))
    await expect.element(page.getByText('第 3 章同样写成同伴。')).toBeVisible()
  })

  it('不点按钮时，打开页面和保存蓝图都不发检查请求', async () => {
    await renderPage()
    await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('旧港潮汐'))
    await act(async () => page.getByRole('button', { name: '保存此章' }).click())
    await vi.waitFor(() => expect(calls('db:blueprint-upsert')).toHaveLength(1))
    expect(calls('graph-generation:begin')).toHaveLength(0)
    expect(calls('graph-generation:execute')).toHaveLength(0)
  })

  it('没发现时明确说一句，并写明检查到第几章', async () => {
    read = checked([])
    await renderPage(2)
    await check()
    await expect.element(page.getByText('没发现和时间线矛盾的地方。检查到第 3 章。')).toBeVisible()
  })

  it('模型报的结论都因依据不成立被丢掉：不说没发现矛盾，说明这次查得不全', async () => {
    read = { ...checked([]), result: { ...checked([]).result, droppedFindings: 2 } }
    await renderPage(2)
    await check()
    await expect.element(page.getByText('蓝图没有改动。有 2 条结论的依据不成立，没有显示，再点一次“AI 检查”。')).toBeVisible()
    expect(document.body.textContent).not.toContain('没发现和时间线矛盾的地方')
  })

  it('一部分结论被丢掉：照常列出矛盾的章，并说明另有几条没有显示', async () => {
    const shown = checked([finding(3, '第 3 章同样写成同伴。')])
    read = { ...shown, result: { ...shown.result, droppedFindings: 1 } }
    await renderPage(2)
    await check()
    await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).toBeVisible()
    await expect.element(page.getByText('另有 1 条结论的依据不成立，没有显示。')).toBeVisible()
  })

  it('结果读不出来：说明蓝图没动，不显示结论', async () => {
    read = { attemptCount: 1 }
    await renderPage(2)
    await check()
    await expect.element(page.getByText('蓝图没有改动。这次结果没读出来，再点一次“AI 检查”。')).toBeVisible()
    await expect.element(page.getByText('依据：第 1 章起，林岚和守塔人是「决裂」')).not.toBeInTheDocument()
  })

  it('检查期间蓝图被改：结果不显示，提示重新检查', async () => {
    read = { ...checked([finding(2, '第 2 章矛盾。')]), sourceStatus: 'conflict' }
    await renderPage(2)
    await check()
    await expect.element(page.getByText('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。')).toBeVisible()
    await expect.element(page.getByText('第 2 章矛盾。')).not.toBeInTheDocument()
  })

  it('蓝图连着刷新两次、先发的那次列表读取后回来：列表是后一次读到的', async () => {
    stored = [blueprint(1, '旧港')]
    await renderPage()
    await expect.element(page.getByText('旧港').first()).toBeVisible()
    let releaseFirst!: () => void
    const held = new Promise<void>(resolve => { releaseFirst = resolve })
    const older = [blueprint(1, '旧港')]
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    let reads = 0
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:blueprint-get-all' && ++reads === 1) {
        await held
        return older
      }
      return base(channel, ...args)
    })
    const before = calls('db:blueprint-get-all').length
    await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH, projectSession: SESSION }))
    await vi.waitFor(() => expect(calls('db:blueprint-get-all').length).toBe(before + 1))
    stored = [blueprint(1, '回潮')]
    await act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: PROJECT_PATH, projectSession: SESSION }))
    await expect.element(page.getByText('回潮').first()).toBeVisible()

    await act(async () => releaseFirst())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })

    await expect.element(page.getByText('旧港')).not.toBeInTheDocument()
    await expect.element(page.getByText('回潮').first()).toBeVisible()
  })

  it('蓝图连着刷新两次、先发的结论读取后回来：显示后一次读到的结论', async () => {
    await renderPage(2)
    await vi.waitFor(() => expect(calls('graph-generation:latest-continuity').length).toBeGreaterThan(0))
    const stale = checked([finding(2, '先发那次读到的旧结论。')])
    let releaseFirst!: () => void
    const held = new Promise<void>(resolve => { releaseFirst = resolve })
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    let reads = 0
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'graph-generation:latest-continuity' && ++reads === 1) {
        await held
        return fromEarlier(stale)
      }
      return base(channel, ...args)
    })
    await refreshAndRecover(1)
    latest = read
    await refreshAndRecover(1)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()

    await act(async () => releaseFirst())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })

    await expect.element(page.getByText('先发那次读到的旧结论。')).not.toBeInTheDocument()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('检查期间别章被改、之后蓝图又刷新：这次不算数，原来的结论留着', async () => {
    latest = read
    const rejected = { ...checked([finding(2, '被拒那次的第 2 章结论。')]), sourceStatus: 'conflict', view: recovery({}).view }
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== 'graph-generation:read' || (args[0] as { handle: typeof HANDLE }).handle.runId === EARLIER.runId) return base(channel, ...args)
      stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
      earlier = { ...read, sourceStatus: 'conflict' }
      latest = rejected
      return recovery(rejected)
    })
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await check()
    await expect.element(page.getByText('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。')).toBeVisible()
    await refreshAndRecover()
    await expect.element(page.getByText('被拒那次的第 2 章结论。')).not.toBeInTheDocument()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('检查冲突但没留下结论，之后把改过的章改回：原来的结论照常显示', async () => {
    const original = stored
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'graph-generation:read') return recovery({ attemptCount: 1, sourceStatus: 'conflict' })
      return base(channel, ...args)
    })
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await check()
    await expect.element(page.getByText('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。')).toBeVisible()
    stored = original
    latest = read
    await refreshAndRecover()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('检查结果已落库、页面还没收到“不算数”时蓝图刷新：原来的结论留着', async () => {
    latest = read
    const rejected = { ...checked([finding(2, '被拒那次的第 2 章结论。')]), sourceStatus: 'conflict', view: recovery({}).view }
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== 'graph-generation:read' || (args[0] as { handle: typeof HANDLE }).handle.runId === EARLIER.runId) return base(channel, ...args)
      stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
      earlier = { ...read, sourceStatus: 'conflict' }
      latest = rejected
      await gate
      return recovery(rejected)
    })
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await check()
    await vi.waitFor(() => expect(calls('graph-generation:read')).toHaveLength(1))
    await refreshAndRecover(1)
    await act(async () => release())
    await expect.element(page.getByText('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。')).toBeVisible()
    await expect.element(page.getByText('被拒那次的第 2 章结论。')).not.toBeInTheDocument()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('原结论已冲突，检查期间把改过的章改回、这次结果被拒：原来的结论照常显示', async () => {
    const original = stored
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    const rejected = { ...checked([finding(2, '被拒那次的第 2 章结论。')]), sourceStatus: 'conflict', view: recovery({}).view }
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== 'graph-generation:read' || (args[0] as { handle: typeof HANDLE }).handle.runId === EARLIER.runId) return base(channel, ...args)
      stored = original
      earlier = read
      latest = rejected
      return recovery(rejected)
    })
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await check()
    await expect.element(page.getByText('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。')).toBeVisible()
    await refreshAndRecover()
    await expect.element(page.getByText('被拒那次的第 2 章结论。')).not.toBeInTheDocument()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('检查没查成之后把改过的章改回：蓝图刷新仍重读，结论照常显示', async () => {
    const original = stored
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'graph-generation:execute') throw new Error('网络断了')
      return base(channel, ...args)
    })
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await check()
    await expect.element(page.getByText('蓝图没有改动。这次没查成，再点一次“AI 检查”。')).toBeVisible()
    expect(document.body.textContent).not.toContain('网络断了')
    stored = original
    latest = read
    await refreshAndRecover()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('主进程只说出了意外时，显示这里的兜底句，不显示通用句', async () => {
    const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'graph-generation:execute') throw new Error("Error invoking remote method 'graph-generation:execute': Error: IPC_HANDLER_FAILED")
      return base(channel, ...args)
    })
    await renderPage(2)
    await check()
    await expect.element(page.getByText('蓝图没有改动。这次没查成，再点一次“AI 检查”。')).toBeVisible()
  })

  it('改了某章蓝图后只有该章结论消失', async () => {
    await renderPage(2)
    await check()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    stored = stored.map(item => item.chapterNumber === 2 ? { ...item, keyEvents: '改过的事件' } : item)
    await refreshBlueprints()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
    await act(async () => page.getByRole('button', { name: '第 3 章', exact: true }).click())
    await expect.element(page.getByText('第 3 章同样写成同伴。')).toBeVisible()
  })

  it('按章豁免后再次检查不再出现，撤销后恢复', async () => {
    read = checked([finding(2, '第 2 章写两人并肩，节点说已决裂。')])
    await renderPage(2)
    await check()
    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    expect(exemptions).toEqual([{ stableFactKey: continuityFindingKey(['relation:add:line']), reason: '作者确认是有意安排', revoked: false, chapterNumber: 2 }])
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
    await expect.element(page.getByText('已记下，这一章不再提示。')).toBeVisible()
    await check()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('同一章同一组依据的两条矛盾：都显示在同一张结论卡里', async () => {
    read = checked([finding(2, '第 2 章写两人并肩，节点说已决裂。', { issue: '第 2 章还写两人同住灯塔。', suggestion: '改成分住两处。' })])
    await renderPage(2)
    await check()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await expect.element(page.getByText('第 2 章还写两人同住灯塔。')).toBeVisible()
    await expect.element(page.getByText('建议：改成分住两处。')).toBeVisible()
    expect(document.querySelectorAll('.stage-bp-ai-item')).toHaveLength(1)
    expect(page.getByRole('button', { name: '这是有意安排' }).elements()).toHaveLength(1)
  })

  it('豁免合并后的结论卡：再次检查两条都不出现，撤销后两条都回来', async () => {
    read = checked([finding(2, '第 2 章写两人并肩，节点说已决裂。', { issue: '第 2 章还写两人同住灯塔。', suggestion: '改成分住两处。' })])
    await renderPage(2)
    await check()
    await act(async () => page.getByRole('button', { name: '这是有意安排' }).click())
    await check()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
    await expect.element(page.getByText('第 2 章还写两人同住灯塔。')).not.toBeInTheDocument()
    await act(async () => page.getByRole('button', { name: '撤销' }).click())
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await expect.element(page.getByText('第 2 章还写两人同住灯塔。')).toBeVisible()
  })

  describe('检查进行中离开蓝图页', () => {
    let release: () => void
    beforeEach(() => {
      const held = new Promise<void>(resolve => { release = resolve })
      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel === 'graph-generation:execute') await held
        return base(channel, ...args)
      })
    })
    const remount = async () => {
      await act(async () => root?.unmount())
      root = createRoot(container!)
      await renderPage(2)
    }
    const running = () => page.getByRole('button', { name: '检查中…' })

    it('回来仍显示检查中，按钮不能再点，不再发请求；完成后结果和总结出来', async () => {
      await renderPage(2)
      await check()
      await expect.element(running()).toBeDisabled()
      await remount()
      await expect.element(running()).toBeDisabled()
      release()
      await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
      await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).toBeVisible()
      expect(calls('graph-generation:begin')).toHaveLength(1)
      expect(calls('graph-generation:execute')).toHaveLength(1)
    })

    it('离开期间检查做完：回来直接看到结果和总结', async () => {
      await renderPage(2)
      await check()
      await act(async () => root?.unmount())
      release()
      await vi.waitFor(() => expect(calls('graph-generation:read').length).toBeGreaterThan(0))
      root = createRoot(container!)
      await renderPage(2)
      await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).toBeVisible()
      expect(calls('graph-generation:execute')).toHaveLength(1)
    })

    it('检查做完、豁免还没读回时离开：回来接回这次总结；显示过之后再回来不重复', async () => {
      let readsBack!: () => void
      const readsHeld = new Promise<void>(resolve => { readsBack = resolve })
      let finished = false
      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel === 'graph-generation:read') finished = true
        if (finished && channel === 'db:consistency-exemption-list') await readsHeld
        return base(channel, ...args)
      })
      await renderPage(2)
      await check()
      const before = calls('db:consistency-exemption-list').length
      release()
      await vi.waitFor(() => expect(calls('db:consistency-exemption-list').length).toBeGreaterThan(before))
      await remount()
      readsBack()
      await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).toBeVisible()
      expect(calls('graph-generation:begin')).toHaveLength(1)
      expect(calls('graph-generation:execute')).toHaveLength(1)
      await remount()
      await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeEnabled()
      await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).not.toBeInTheDocument()
    })

    it.each([
      ['请求失败', '蓝图没有改动。这次没查成，再点一次“AI 检查”。'],
      ['结果读不出来', '蓝图没有改动。这次结果没读出来，再点一次“AI 检查”。'],
    ])('离开期间这次检查%s：回来仍看到上次成功的结论，并提示这次没查成', async (kind, notice) => {
      latest = read
      let settled = false
      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        const result = await base(channel, ...args)
        if (channel === 'graph-generation:execute' && kind === '请求失败') { settled = true; throw new Error('网络断了') }
        if (channel === 'graph-generation:read' && kind === '结果读不出来') { settled = true; return { ...(result as object), result: undefined } }
        return result
      })
      await renderPage(2)
      await check()
      await act(async () => root?.unmount())
      release()
      await vi.waitFor(() => expect(settled).toBe(true))
      root = createRoot(container!)
      await renderPage(2)
      await expect.element(page.getByText(notice)).toBeVisible()
      await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
      expect(calls('graph-generation:execute')).toHaveLength(1)
    })

    it('切到别的作品：不把这部作品的检查接过去；切回来仍接得上', async () => {
      const OTHER_PATH = 'C:\\novels\\other'
      const other = { projectId: 'other', leaseId: 'other-lease', projectPath: OTHER_PATH }
      await renderPage(2)
      await check()
      await act(async () => root?.unmount())
      useProjectStore.setState({ currentProject: { ...project(), id: other.projectId, sessionLease: other.leaseId, path: OTHER_PATH } })
      setActiveProjectSessionContext(other)
      root = createRoot(container!)
      await act(async () => root?.render(<div className="paper-ink"><StageBlueprint projectKey={OTHER_PATH} initialChapterNumber={2} /></div>))
      await expect.element(page.getByRole('complementary', { name: '章节规划' })).toBeVisible()
      await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeInTheDocument()
      await expect.element(running()).not.toBeInTheDocument()
      await act(async () => root?.unmount())
      useProjectStore.setState({ currentProject: project() })
      setActiveProjectSessionContext(SESSION)
      root = createRoot(container!)
      await renderPage(2)
      await expect.element(running()).toBeDisabled()
      release()
      await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
      expect(calls('graph-generation:execute')).toHaveLength(1)
    })
  })

  it('全书豁免写空章号，别的章同样依据也不再提示', async () => {
    await renderPage(2)
    await check()
    await act(async () => page.getByRole('button', { name: '全书都不再提示' }).first().click())
    expect(exemptions).toMatchObject([{ chapterNumber: null, revoked: false }])
    await expect.element(page.getByRole('button', { name: '第 3 章', exact: true })).not.toBeInTheDocument()
  })

  const refreshTimeline = (resource: 'characterCards' | 'drafts') => act(async () => globalEventBus.emit('REFRESH_RESOURCE', { resources: [resource], projectPath: PROJECT_PATH, projectSession: SESSION }))

  it('页面开着时有了时间线节点：按钮变成可点', async () => {
    nodes = []
    await renderPage(2)
    await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeDisabled()
    nodes = [BROKEN_NODE]
    await refreshTimeline('drafts')
    await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeEnabled()
  })

  it('页面开着时时间线变了：已显示的结论收起', async () => {
    await renderPage(2)
    await check()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    nodes = [{ ...BROKEN_NODE, value: '和解' }]
    await refreshTimeline('characterCards')
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
  })

  it('没有时间线节点：按钮不可点，旁边说明，不发请求', async () => {
    nodes = []
    await renderPage(2)
    await expect.element(page.getByText('先定稿一章，才有可对照的人物时间线')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeDisabled()
    expect(calls('graph-generation:begin')).toHaveLength(0)
  })

  describe('有节点但都不作用于待检查章', () => {
    beforeEach(() => {
      const base = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel === 'graph-generation:begin') throw new Error('GENERATION_GRAPH_CONTINUITY_TIMELINE_NOT_IN_FORCE')
        return base(channel, ...args)
      })
    })

    it('说明待检查章还没有生效的时间线，按钮仍可点，不发检查请求', async () => {
      await renderPage(2)
      await check()
      await expect.element(page.getByText('蓝图没有改动。待检查的章节还没有生效的人物时间线，暂时没有可对照的。')).toBeVisible()
      await expect.element(page.getByText('先定稿一章，才有可对照的人物时间线')).not.toBeInTheDocument()
      await expect.element(page.getByRole('button', { name: 'AI 检查', exact: true })).toBeEnabled()
      expect(calls('graph-generation:execute')).toHaveLength(0)
    })

    it('英文界面说同一件事', async () => {
      await renderPage(2)
      await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
      await act(async () => page.getByRole('button', { name: 'AI check', exact: true }).click())
      await expect.element(page.getByText('Your blueprints are unchanged. No character timeline applies to the chapters to check yet, so there is nothing to compare.')).toBeVisible()
      await expect.element(page.getByRole('button', { name: 'AI check', exact: true })).toBeEnabled()
    })
  })

  it('重开页面取回最近一次结果，不出总结，不发请求', async () => {
    latest = read
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    await expect.element(page.getByText('AI 检查到第 3 章，这些章和时间线矛盾。')).not.toBeInTheDocument()
    expect(calls('graph-generation:execute')).toHaveLength(0)
  })

  it('没发现之后改了检查过的章：不再说没问题', async () => {
    read = checked([])
    await renderPage(2)
    await check()
    await expect.element(page.getByText('没发现和时间线矛盾的地方。检查到第 3 章。')).toBeVisible()
    stored = stored.map(item => item.chapterNumber === 2 ? { ...item, keyEvents: '改过的事件' } : item)
    await refreshBlueprints()
    await expect.element(page.getByText('没发现和时间线矛盾的地方。检查到第 3 章。')).not.toBeInTheDocument()
  })

  it('重开时时间线变了、又有一章蓝图改过：没改的章也不显示旧结论', async () => {
    latest = { ...read, sourceStatus: 'conflict' }
    nodes = [{ ...BROKEN_NODE, value: '和解' }]
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    await renderPage(2)
    await vi.waitFor(() => expect(calls('graph-generation:latest-continuity')).toHaveLength(1))
    await vi.waitFor(() => expect(calls('db:character-continuity-preflight-nodes').length).toBeGreaterThan(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
  })

  it('重开时只有一章蓝图改过、时间线没变：没改的章照常显示', async () => {
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('重开后把改过的那章改回检查时的样子：结论照常显示', async () => {
    const original = stored
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    stored = original
    latest = read
    await refreshAndRecover()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
  })

  it('重开后改回那章，但来源仍对不上（模型也变了）：整体不显示', async () => {
    const original = stored
    latest = { ...read, sourceStatus: 'conflict' }
    stored = stored.map(item => item.chapterNumber === 3 ? { ...item, keyEvents: '改过的事件' } : item)
    await renderPage(2)
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).toBeVisible()
    stored = original
    await refreshBlueprints()
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
  })

  it('重开时来源对不上且各章都没变（时间线或模型变了）：整体不显示', async () => {
    latest = { ...read, sourceStatus: 'conflict' }
    await renderPage(2)
    await vi.waitFor(() => expect(calls('graph-generation:latest-continuity')).toHaveLength(1))
    await expect.element(page.getByText('第 2 章写两人并肩，节点说已决裂。')).not.toBeInTheDocument()
  })

  it('英文界面的按钮、依据与总结', async () => {
    await renderPage(2)
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    await act(async () => page.getByRole('button', { name: 'AI check', exact: true }).click())
    await expect.element(page.getByText('Basis: From chapter 1, 林岚’s relation to 守塔人 is “决裂”')).toBeVisible()
    await expect.element(page.getByText('AI check reached chapter 3. These chapters conflict with the timeline.')).toBeVisible()
  })
})

describe('单章蓝图的字段直接可读（#702）', () => {
  const LONG = Array.from({ length: 12 }, (_, line) => `第 ${line + 1} 行：林岚在灯塔里又量了一遍潮位，钟声还是早了一刻。`).join('\n')
  const NOTES = ['## 剧情节点', '- [转折] 潮汐表被整册拆走', '- **林岚**：认出父亲的字迹'].join('\n')
  const long = (chapterNumber: number, title: string): ChapterBlueprint => ({
    ...blueprint(chapterNumber, title), purpose: LONG, keyEvents: LONG, suspenseHook: LONG, userGuidance: LONG, notes: NOTES,
    startState: LONG, endState: LONG, mustAvoid: LONG,
  })
  const innerScrolls = () => [...document.querySelectorAll<HTMLTextAreaElement>('.stage-bp-card textarea')]
    .filter(node => node.scrollHeight > node.clientHeight + 1).map(node => node.id)

  it('长内容的每个字段都随内容长高，不在框里滚动；冲突与转折、悬念钩子上下排', async () => {
    stored = [long(1, '旧港'), long(2, '北堤')]
    await renderPage(1)
    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' })).toBeVisible()
    const editNotes = document.querySelector<HTMLButtonElement>('button[aria-label="编辑章节要点"]')
    if (editNotes) await act(async () => editNotes.click())
    expect(document.querySelectorAll('.stage-bp-card textarea')).toHaveLength(8)
    expect(innerScrolls()).toEqual([])
    const conflict = page.getByRole('textbox', { name: '冲突与转折' }).element().getBoundingClientRect()
    const hook = page.getByRole('textbox', { name: '悬念钩子' }).element().getBoundingClientRect()
    expect(hook.top).toBeGreaterThanOrEqual(conflict.bottom)
  })

  it('章节要点里一长串不断行的网址在排版里也折行，卡片不横向滚动', async () => {
    stored = [{ ...long(1, '旧港'), notes: `- 资料：https://example.com/${'tidetable'.repeat(60)}` }]
    await renderPage(1)
    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' })).toBeVisible()
    const read = document.querySelector<HTMLElement>('.stage-bp-notes-read')!
    const card = document.querySelector<HTMLElement>('.stage-bp-card')!
    expect([read.scrollWidth, card.scrollWidth]).toEqual([read.clientWidth, card.clientWidth])
  })

  it('有内容的章节要点排成 Markdown 读，点「编辑」换成原文，换章自动收起', async () => {
    stored = [long(1, '旧港'), long(2, '北堤')]
    await renderPage(1)
    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' }).getByRole('strong')).toHaveTextContent('林岚')
    expect(document.querySelector('.stage-bp-notes-read li, .stage-bp-notes-read div')).not.toBeNull()
    expect(document.querySelector('.stage-bp-notes-read')?.textContent).not.toContain('**')
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).not.toBeInTheDocument()

    await act(async () => page.getByRole('button', { name: '编辑章节要点' }).click())
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).toHaveValue(NOTES)
    expect(document.activeElement).toBe(page.getByRole('textbox', { name: /^章节要点/ }).element())

    await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
    await expect.element(page.getByRole('region', { name: '第 2 章蓝图' })).toBeVisible()
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).not.toBeInTheDocument()
    await expect.element(page.getByRole('button', { name: '编辑章节要点' })).toBeVisible()

    await act(async () => page.getByRole('button', { name: /^1\D/ }).click())
    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' })).toBeVisible()
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).not.toBeInTheDocument()
    await expect.element(page.getByRole('button', { name: '编辑章节要点', exact: true })).toBeVisible()
  })

  it('空着的章节要点直接是输入框，从空白写起不会在打第一个字时换成排版', async () => {
    await renderPage(1)
    const notes = page.getByRole('textbox', { name: /^章节要点/ })
    await expect.element(notes).toHaveValue('')
    await act(async () => notes.fill('林岚'))
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).toHaveValue('林岚')
    await expect.element(page.getByRole('button', { name: '完成编辑章节要点' })).toBeVisible()
  })

  it('卡片开着时 AI 生成蓝图或定稿后处理写回了这一章：空的要点换成排版，长字段照样随内容长高', async () => {
    await renderPage(1)
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).toHaveValue('')
    stored = [long(1, '旧港'), ...stored.slice(1)]
    await refreshBlueprints()
    await expect.element(page.getByRole('region', { name: '第 1 章蓝图' }).getByRole('strong')).toHaveTextContent('林岚')
    await expect.element(page.getByRole('textbox', { name: /^章节要点/ })).not.toBeInTheDocument()
    expect(innerScrolls()).toEqual([])
  })

  it('滚到卡片底部再换章，卡片回到顶上；「保存此章」一直在可见区域里', async () => {
    stored = [long(1, '旧港'), long(2, '北堤')]
    Object.assign(container!.style, { height: '700px', display: 'flex', flexDirection: 'column' })
    await renderPage(1)
    await act(async () => { Object.assign((container!.firstElementChild as HTMLElement).style, { height: '100%', display: 'flex', flexDirection: 'column' }) })
    const scroller = document.querySelector<HTMLElement>('.stage-bp-card')!
    await act(async () => { scroller.scrollTop = scroller.scrollHeight })
    expect(scroller.scrollTop).toBeGreaterThan(0)
    const save = page.getByRole('button', { name: '保存此章' }).element().getBoundingClientRect()
    const viewport = scroller.getBoundingClientRect()
    expect(save.top).toBeGreaterThanOrEqual(viewport.top)
    expect(save.bottom).toBeLessThanOrEqual(viewport.bottom)
    await act(async () => page.getByRole('button', { name: /^2\D/ }).click())
    await expect.element(page.getByRole('region', { name: '第 2 章蓝图' })).toBeVisible()
    expect(scroller.scrollTop).toBe(0)
  })
})
