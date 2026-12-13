import { readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUsageStatsWorker } from '../build-usage-stats-worker.mjs'
import { SUMMARY_SQL, toCsv } from '../../workers/usage-stats/export-summary.mjs'
import type { UsageReport } from '../../src/shared/usage-report'
import sourceWorker, { type UsageStatsEnv } from '../../workers/usage-stats/index'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const repositoryFile = (name: string) => readFileSync(new URL(`../../workers/usage-stats/${name}`, import.meta.url), 'utf8')

const bundlePath = join(tmpdir(), `usage-stats-worker-${process.pid}.mjs`)
const { metafile } = await buildUsageStatsWorker(bundlePath)
const bundledWorker = (await import(/* @vite-ignore */ pathToFileURL(bundlePath).href)).default as typeof sourceWorker
afterAll(() => rmSync(bundlePath, { force: true }))

let nextId = 0
const reportId = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`

const weekly = (fields: Record<string, unknown> = {}) => ({
  formatVersion: 1,
  kind: 'weekly',
  id: reportId(),
  fields: {
    week: '2026-W50', appVersion: '1.5.6', platform: 'windows', statsAge: 'week_1', daysOpened: '1',
    longestWorkChapters: '10-49', modelEndpoint: 'cloud',
    usedSingleChapter: true, usedBatchWriting: false, usedSelectionAi: false, usedAnnotationRewrite: false,
    usedReview: false, usedRevision: false, usedKnowledgeSearch: false, usedKnowledgeImport: false,
    usedPlotTree: false, usedExport: false, usedReopenFinalized: false, usedCloudBackup: false,
    hasArchitecture: false, hasBlueprint: false, hasImitation: false, hasImportedManuscript: false,
    hasStageModels: false, hasCustomPrompts: false, hasWritingSkills: false,
    ...fields,
  },
})
const step = (): UsageReport => ({
  formatVersion: 1, kind: 'newcomer_step', id: reportId(),
  fields: { appVersion: '1.5.6', platform: 'windows', step: 'model_configured' },
})

describe.each([['源码', sourceWorker], ['打包后的单文件', bundledWorker]])('统计接收端：%s', (_name, worker) => {
  let database: InstanceType<typeof Database>
  let env: UsageStatsEnv
  let allowed: boolean

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-12T08:30:00Z') })
    database = new Database(':memory:')
    database.exec(repositoryFile('schema.sql'))
    allowed = true
    env = {
      DB: {
        prepare: sql => {
          let bound: (string | number)[] = []
          return {
            bind(...values) { bound = values; return this },
            run: async () => database.prepare(sql).run(...bound),
          }
        },
      },
      RATE_LIMITER: { limit: async () => ({ success: allowed }) },
      COLLECTION_STOPPED: 'false',
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    database.close()
  })

  const send = async (body: unknown, { path = '/report', method = 'POST' } = {}) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body)
    return worker.fetch(new Request(`https://stats.example.com${path}`, method === 'GET' ? { method } : { method, body: payload }), env)
  }
  const rows = () => database.prepare('SELECT * FROM reports ORDER BY id').all() as Record<string, unknown>[]

  it('收下报告，只存报告内容和收到的周', async () => {
    const report = step()
    const response = await send(report)

    expect(response.status).toBe(204)
    expect(rows()).toEqual([{
      id: report.id, received_week: '2026-W50', kind: 'newcomer_step', format_version: 1, fields: JSON.stringify(report.fields),
    }])
  })

  it('不读请求头和来源信息，不发出任何请求，也不打印', async () => {
    const outbound = vi.fn()
    vi.stubGlobal('fetch', outbound)
    const printed = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => undefined))
    const request = new Request('https://stats.example.com/report', { method: 'POST', body: JSON.stringify(weekly()) })
    const forbidden = { get: () => { throw new Error('读了来源信息') } }
    Object.defineProperties(request, { headers: forbidden, cf: forbidden, signal: forbidden })

    expect((await worker.fetch(request, env)).status).toBe(204)
    expect(rows()).toHaveLength(1)
    expect(outbound).not.toHaveBeenCalled()
    for (const print of printed) expect(print).not.toHaveBeenCalled()
  })

  it('同一个随机号重复到达只留第一份，回同样的状态码', async () => {
    const report = weekly()
    expect((await send(report)).status).toBe(204)
    expect((await send({ ...report, fields: { ...report.fields, usedExport: true } })).status).toBe(204)
    expect(rows()).toHaveLength(1)
    expect(JSON.parse(rows()[0]!.fields as string).usedExport).toBe(false)
  })

  it.each([
    ['多余字段', () => weekly({ title: '某书' })],
    ['未知选项', () => weekly({ platform: 'linux' })],
    ['没见过的格式版本', () => ({ ...weekly(), formatVersion: 99 })],
    ['不是 JSON', () => '{'],
    ['空内容', () => ''],
  ])('拒收且不入库：%s', async (_case, body) => {
    expect((await send(body())).status).toBe(400)
    expect(rows()).toEqual([])
  })

  it('4096 字节收下，4097 字节拒收', async () => {
    const text = JSON.stringify(weekly())
    expect((await send(text.padEnd(4097))).status).toBe(413)
    expect(rows()).toEqual([])
    expect((await send(text.padEnd(4096))).status).toBe(204)
  })

  it('超限的流读到上限就停，不等它结束', async () => {
    const cancelled = vi.fn()
    const endless = new ReadableStream<Uint8Array>({ pull: controller => controller.enqueue(new Uint8Array(1024)), cancel: cancelled })
    const request = new Request('https://stats.example.com/report', { method: 'POST', body: endless, duplex: 'half' } as RequestInit)
    expect((await worker.fetch(request, env)).status).toBe(413)
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it.each([
    { path: '/report', method: 'GET' }, { path: '/report', method: 'PUT' }, { path: '/', method: 'POST' }, { path: '/report/', method: 'POST' },
  ])('$method $path 回 404', async target => {
    expect((await send(weekly(), target)).status).toBe(404)
    expect(rows()).toEqual([])
  })

  it('停收时回 410，超出限流回 429，都不入库', async () => {
    env.COLLECTION_STOPPED = 'true'
    expect((await send(weekly())).status).toBe(410)
    env.COLLECTION_STOPPED = 'false'
    allowed = false
    expect((await send(weekly())).status).toBe(429)
    expect(rows()).toEqual([])
  })

  it('数据库写不进时回 503，让客户端以后原样重发', async () => {
    database.exec('DROP TABLE reports')
    expect((await send(weekly())).status).toBe(503)
  })

  it('用浏览器打开接收地址看到 404 页面，不会下载到文件，也看不到收到的内容', async () => {
    const report = weekly()
    expect((await send(report)).status).toBe(204)
    const reply = await send('', { method: 'GET' })
    const html = await reply.text()

    expect(reply.status).toBe(404)
    expect([...reply.headers]).toEqual([['content-type', 'text/html; charset=utf-8']])
    expect(html.match(/<p>.*?<\/p>/g)).toEqual(['<p>404</p>', '<p>这里没有可以查看的页面。 / There is nothing to view here.</p>'])
    expect(html).not.toMatch(/统计|书童|Pagekin|statistic|href|src|<script|<link|<img/i)
    for (const received of [report.id, '2026-W50', ...Object.keys(report.fields)]) expect(html).not.toContain(received)
  })

  it('404 以外的回复都没有内容', async () => {
    const replies = [await send(weekly()), await send('{'), await send('x'.repeat(5000))]
    allowed = false
    replies.push(await send(weekly()))
    env.COLLECTION_STOPPED = 'true'
    replies.push(await send(weekly()))
    env.COLLECTION_STOPPED = 'false'
    allowed = true
    database.exec('DROP TABLE reports')
    replies.push(await send(weekly()))

    expect(replies.map(reply => reply.status)).toEqual([204, 400, 413, 429, 410, 503])
    for (const reply of replies) {
      expect(await reply.text()).toBe('')
      expect([...reply.headers]).toEqual([])
    }
  })

  it('收到周的第一天满 90 天才删，当天就删', async () => {
    vi.setSystemTime(new Date('2026-12-13T23:59:59Z'))
    await send(weekly())
    vi.setSystemTime(new Date('2026-12-14T00:00:00Z'))
    await send(weekly())

    await worker.scheduled({ scheduledTime: Date.parse('2027-03-06T00:00:00Z') }, env)
    expect(rows().map(row => row.received_week)).toEqual(['2026-W50', '2026-W51'])
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-07T00:00:00Z') }, env)
    expect(rows().map(row => row.received_week)).toEqual(['2026-W51'])
    await worker.scheduled({ scheduledTime: Date.parse('2027-03-14T00:00:00Z') }, env)
    expect(rows()).toEqual([])
  })

  it('表里查不到入库先后', () => {
    expect(() => database.prepare('SELECT rowid FROM reports')).toThrow(/no such column: rowid/)
  })
})

it('打包只带接收端和共用字段定义', () => {
  expect(Object.keys(metafile.inputs).sort()).toEqual(['src/shared/usage-report.ts', 'workers/usage-stats/index.ts'])
  const [output] = Object.values(metafile.outputs)
  expect(output!.imports).toEqual([])
})

it('示例配置关掉公开地址和日志，不带真实编号', () => {
  const config = JSON.parse(repositoryFile('wrangler.example.jsonc'))
  expect(config).toMatchObject({
    workers_dev: false, preview_urls: false, vars: { COLLECTION_STOPPED: 'false' },
    observability: { enabled: false, traces: { enabled: false }, issues: { enabled: false } },
    d1_databases: [{ binding: 'DB', database_id: '<database-id>' }],
    ratelimits: [{ name: 'RATE_LIMITER', namespace_id: '<rate-limit-id>' }],
  })
  expect(config).not.toHaveProperty('account_id')
})

it('带着登录运行的 wrangler 都写死同一个版本', () => {
  const commands = `${repositoryFile('README.md')}\n${repositoryFile('export-summary.mjs')}`.match(/npx (?:--yes )?wrangler\S*/g)!
  const versions = new Set(commands.map(command => command.replace(/^.*wrangler/, '')))
  expect([...versions]).toEqual([expect.stringMatching(/^@\d+\.\d+\.\d+$/)])
})

describe('汇总导出', () => {
  const summarize = (reports: { kind: string; fields: Record<string, unknown> }[]) => {
    const database = new Database(':memory:')
    database.exec(repositoryFile('schema.sql'))
    const insert = database.prepare('INSERT INTO reports VALUES (?, ?, ?, 1, ?)')
    for (const { kind, fields } of reports) insert.run(reportId(), '2026-W50', kind, JSON.stringify(fields))
    const result = database.prepare(SUMMARY_SQL).all() as Record<string, unknown>[]
    database.close()
    return result
  }
  const times = <T>(count: number, make: () => T) => Array.from({ length: count }, make)
  const find = (cells: Record<string, unknown>[], match: Record<string, unknown>) =>
    cells.filter(cell => Object.entries(match).every(([key, value]) => cell[key] === value)).map(cell => cell.reports_at_least)

  it('满 10 份才显示，不足 10 份的格子没有这一行', () => {
    const cells = summarize([...times(10, () => weekly({ usedExport: true })), ...times(9, () => weekly({ usedExport: false }))])
    const exported = { segment: 'all', kind: 'weekly', period: '2026-W50', field: 'usedExport' }
    expect(find(cells, { ...exported, value: 'true' })).toEqual([10])
    expect(find(cells, { ...exported, value: 'false' })).toEqual([])
  })

  it('份数只给到整十，用合计减不出藏起来的格子', () => {
    const summaryWith = (hidden: number) => summarize([
      ...times(34 - hidden, () => weekly({ platform: 'windows' })), ...times(hidden, () => weekly({ platform: 'macos' })),
    ])
    expect(find(summaryWith(1), { segment: 'all', field: 'week' })).toEqual([30])
    expect(summaryWith(1)).toEqual(summaryWith(4))
  })

  it('各周分开算，不同周的零散报告凑不成一格', () => {
    expect(summarize([...times(6, () => weekly({ week: '2026-W49' })), ...times(6, () => weekly())])).toEqual([])
  })

  it('另给定稿满 10 章的人一份，用来看长篇作者怎么写', () => {
    const cells = summarize([
      ...times(20, () => weekly({ longestWorkChapters: '1-9', usedBatchWriting: false })),
      ...times(10, () => weekly({ longestWorkChapters: '300+', usedBatchWriting: true })),
    ])
    const batch = { segment: 'ten_plus_chapters', field: 'usedBatchWriting' }
    expect(find(cells, batch)).toEqual([10])
    expect(find(cells, { ...batch, value: 'true' })).toEqual([10])
  })

  it('新用户进度按保留期内的总数给出', () => {
    const csv = toCsv(summarize(times(12, step)))
    expect(csv).toContain('all,newcomer_step,retained,step,model_configured,10\n')
    expect(csv).not.toContain('00000000-')
  })
})
