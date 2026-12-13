import { describe, expect, it, vi } from 'vitest'
import { wireNote } from '../../../../src/i18n/app-errors'
import { connectionFailureOf, observeUsage, type UsageEvent } from '../events'

type Listener = (event: unknown, ...args: unknown[]) => Promise<unknown>

async function eventsFrom(channel: string, args: unknown[], result: unknown): Promise<UsageEvent[]> {
  const handlers = new Map<string, Listener>()
  const events: UsageEvent[] = []
  const ipc = { handle: (name: string, listener: Listener) => { handlers.set(name, listener) } }
  observeUsage(ipc as never, event => events.push(event))
  ipc.handle(channel, async () => result)
  expect(await handlers.get(channel)!({}, ...args)).toBe(result)
  return events
}
const used = (feature: string) => ({ kind: 'used', feature })

describe('作者发起的才计数', () => {
  it.each<[string, string, unknown[], unknown, string]>([
    ['单章写作', 'generation:begin', [{ operation: 'chapter-draft' }], {}, 'usedSingleChapter'],
    ['批量创作', 'generation:begin-batch', [{}], {}, 'usedBatchWriting'],
    ['选区 AI', 'editor-inline:begin', [{ input: { action: 'refine' } }], {}, 'usedSelectionAi'],
    ['批注改写', 'editor-inline:begin', [{ input: { action: 'batch-instruct' } }], {}, 'usedAnnotationRewrite'],
    ['审稿', 'review-revision:prepare', [{ operation: 'review-chapter' }], { context: {} }, 'usedReview'],
    ['修稿', 'review-revision:prepare', [{ operation: 'refine-from-review' }], { context: {} }, 'usedRevision'],
    ['导入资料', 'kb:import-planning-text', ['正文'], { success: true }, 'usedKnowledgeImport'],
    ['情节树', 'graph-generation:begin', [{ input: { kind: 'plot' } }], {}, 'usedPlotTree'],
    ['重新打开定稿', 'chapter:reopen', [{}], { success: true }, 'usedReopenFinalized'],
    ['云备份', 'cloud-backup:backup', [{}], { success: true }, 'usedCloudBackup'],
  ])('%s', async (_case, channel, args, result, feature) => {
    expect(await eventsFrom(channel, args, result)).toEqual([used(feature)])
  })

  it.each<[string, string, unknown[], unknown]>([
    ['批量里的一章', 'generation:begin', [{ operation: 'chapter-draft', batchId: 'batch-1' }], {}],
    ['写蓝图', 'generation:begin', [{ operation: 'directory' }], {}],
    ['定稿后自动入库', 'kb:import-text', ['正文'], { success: true }],
    ['合并后自动复验', 'review-revision:prepare', [{ operation: 'review-chapter', expectedMergedHash: 'hash' }], { context: { recheck: {} } }],
    ['定稿后整理线索', 'graph-generation:begin', [{ input: { kind: 'event' } }], {}],
    ['导入小说时自动检索', 'kb:search', ['词'], { success: true }],
    ['没成功的备份', 'cloud-backup:backup', [{}], { success: false }],
    ['没成功的重新打开', 'chapter:reopen', [{}], { success: false }],
  ])('不计：%s', async (_case, channel, args, result) => {
    expect(await eventsFrom(channel, args, result)).toEqual([])
  })
})

it('新用户的每一步', async () => {
  const reached = (step: string) => ({ kind: 'reached', step })
  expect(await eventsFrom('llm:save-model', [{ purposes: ['generation'] }], { success: true })).toEqual([reached('model_configured')])
  expect(await eventsFrom('llm:save-model', [{ purposes: ['embedding'] }], { success: true })).toEqual([])
  expect(await eventsFrom('generation:commit-draft', [{}], {})).toEqual([reached('first_draft')])
  expect(await eventsFrom('db:draft-create', [{ source: 'write' }], { success: true })).toEqual([reached('first_draft')])
  expect(await eventsFrom('db:draft-create', [{ source: 'rewrite' }], { success: true })).toEqual([])
  expect(await eventsFrom('finalization:commit', [{}], { success: false, committed: true })).toEqual([{ kind: 'work-changed' }, reached('first_finalized')])
  expect(await eventsFrom('finalization:commit', [{}], { success: false, committed: false })).toEqual([])
})

it.each(['project:create', 'project:open', 'fs:write-file'])('%s 成功后才去看作品现状', async channel => {
  expect(await eventsFrom(channel, [{}], { success: true })).toEqual([{ kind: 'work-changed' }])
  expect(await eventsFrom(channel, [{}], { success: false })).toEqual([])
})

it('记数出错不改变原来的结果', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  expect(await eventsFrom('editor-inline:begin', [], {})).toEqual([])
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})

describe('连接测试失败只报类别', () => {
  const http = (status: number) => ({ code: 'LLM_CONNECTION_TEST_FAILED', note: wireNote('error.modelRequestHttp', { status }) }) as never
  it.each([
    [http(401), 'credential'], [http(403), 'credential'], [http(407), 'proxy'], [http(404), 'provider'], [http(500), 'provider'],
    [{ code: 'PROXY_UNREACHABLE' }, 'proxy'], [{ code: 'CONNECTION_TIMED_OUT' }, 'timeout'], [{ code: 'CONNECTION_REFUSED' }, 'unreachable'],
    [{ code: 'CONNECTION_HOST_NOT_FOUND' }, 'unreachable'], [{ code: 'CONNECTION_CERTIFICATE_INVALID' }, 'unreachable'],
    [{ code: 'LLM_CONNECTION_TEST_FAILED', note: wireNote('error.connectionTestTimeout', { seconds: 30 }) }, 'timeout'],
    [{ code: 'LLM_CONNECTION_TEST_FAILED' }, 'other'],
  ])('%j → %s', (failure, category) => {
    expect(connectionFailureOf(failure as never)).toBe(category)
  })
})
