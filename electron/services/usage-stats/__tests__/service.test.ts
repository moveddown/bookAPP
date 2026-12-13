import fs from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptUsageReport, type UsageReport } from '../../../../src/shared/usage-report'
import type { UsageStatsView } from '../../../../src/shared/usage-stats'
import { UsageStatsService, type UsageStatsChoice } from '../service'
import type { UsageProfile } from '../state'

let directory: string
let statePath: string
let server: Server
let received: { report: UsageReport; request: IncomingMessage }[]
let reply: number | 'hang' | 'drop' | { status: number; headers: Record<string, string> }
let choice: UsageStatsChoice
let saveChoice: (next: 'on' | 'off' | 'stopped') => boolean
let newcomer: boolean
let now: Date
let stopsAt: number
let profile: UsageProfile
const services: UsageStatsService[] = []

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-stats-'))
  statePath = path.join(directory, 'usage-stats.json')
  received = []
  reply = 204
  choice = 'unasked'
  saveChoice = next => { choice = next; return true }
  newcomer = true
  now = new Date(2026, 11, 14, 10)
  stopsAt = Infinity
  profile = { appVersion: '1.5.6', platform: 'windows', modelEndpoint: 'none', has: [] }
  server = createServer(async (request, response) => {
    received.push({ report: JSON.parse(await text(request)), request })
    if (reply === 'hang') return
    if (reply === 'drop') { request.socket.destroy(); return }
    const { status, headers } = typeof reply === 'number' ? { status: reply, headers: {} } : reply
    response.writeHead(status, headers).end()
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
})

afterEach(async () => {
  choice = 'off'
  services.splice(0)
  server.closeAllConnections()
  await new Promise(resolve => { server.close(resolve) })
  fs.rmSync(directory, { recursive: true, force: true })
})

function launch() {
  const service = new UsageStatsService({
    statePath, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/report`, startDelayMs: 0, stopsAt,
    choice: () => choice, saveChoice: next => saveChoice(next), profile: () => profile, isNewcomer: () => newcomer, now: () => now,
  })
  services.push(service)
  service.start()
  return service
}
const settled = async () => {
  await new Promise(resolve => { setTimeout(resolve, 20) })
  await vi.waitFor(() => expect(services.some(service => service['draining'])).toBe(false), 10_000)
}
const reports = (kind?: UsageReport['kind']) => received.map(({ report }) => report).filter(report => !kind || report.kind === kind)
const upcoming = (service: UsageStatsService) => (service.view() as Extract<UsageStatsView, { upcoming: unknown }>).upcoming
const weekLater = () => { now = new Date(now.getTime() + 7 * 86_400_000) }
async function enabled() {
  const service = launch()
  expect(service.choose(true)).toBeNull()
  await settled()
  return service
}

describe('不该发的时候一个请求也没有', () => {
  it.each<[string, () => void]>([
    ['没点过「知道了」', () => { choice = 'unasked' }],
    ['已经关闭', () => { choice = 'off' }],
    ['配置读不出或不是中文界面', () => { choice = 'unavailable' }],
    ['构建满一年', () => { choice = 'on'; stopsAt = now.getTime() }],
    ['构建日期读不出', () => { choice = 'on'; stopsAt = Number.NaN }],
  ])('%s', async (_case, arrange) => {
    arrange()
    const service = launch()
    service.used('usedExport')
    service.reached('first_draft')
    service.connectionFailed('timeout')
    service.sawWork(['hasBlueprint'], 12)
    await settled()
    weekLater()
    launch()
    await settled()
    expect(received).toEqual([])
    expect(fs.existsSync(statePath)).toBe(false)
  })

  it('同意前打开「查看会发送什么」不落盘也不发', async () => {
    const view = launch().view()
    await settled()
    expect(view).toMatchObject({ state: 'unasked', upcoming: [{ kind: 'newcomer_step' }, { kind: 'weekly' }] })
    expect(fs.existsSync(statePath)).toBe(false)
    expect(received).toEqual([])
  })
})

describe('新用户进度', () => {
  it('每一步只发一次，随机号互不相同', async () => {
    const service = await enabled()
    service.connectionFailed('credential')
    service.connectionFailed('timeout')
    for (const step of ['model_configured', 'first_draft', 'first_finalized', 'first_draft'] as const) service.reached(step)
    await settled()

    expect(reports('newcomer_step').map(report => (report.fields as { step: string }).step))
      .toEqual(['stats_enabled', 'model_configured', 'first_draft', 'first_finalized'])
    expect(reports('first_connection_failure').map(report => report.fields)).toEqual([{ appVersion: '1.5.6', platform: 'windows', failure: 'credential' }])
    expect(new Set(reports().map(report => report.id)).size).toBe(5)
    launch().reached('first_draft')
    await settled()
    expect(received).toHaveLength(5)
    const view = service.view()
    expect(view).toMatchObject({ lastSentAt: now.toISOString() })
    expect(JSON.stringify((view as { sentNewcomerReports: unknown }).sentNewcomerReports)).not.toContain(received[0]!.report.id)
  })

  it('老用户不发进度；关掉再开的人也不从头算新用户', async () => {
    newcomer = false
    await enabled()
    newcomer = true
    const service = launch()
    service.choose(false)
    service.choose(true)
    service.reached('first_draft')
    await settled()
    expect(received).toEqual([])
  })
})

describe('每周一份', () => {
  it('过完一周才发，内容和「查看内容」里显示的一模一样', async () => {
    newcomer = false
    const service = await enabled()
    service.used('usedExport')
    service.used('usedExport')
    service.sawWork(['hasBlueprint'], 12)
    service.sawWork(['hasArchitecture'], 3)
    now = new Date(2026, 11, 16, 10)
    service.opened()
    profile = { ...profile, modelEndpoint: 'both', has: ['hasStageModels'] }
    service.opened()
    const shown = upcoming(service)
    launch()
    await settled()
    expect(received).toEqual([])

    now = new Date(2026, 11, 21, 0, 5)
    launch()
    await settled()
    expect(reports()).toEqual(shown)
    expect(acceptUsageReport(reports()[0])).not.toBeNull()
    expect(reports()[0]).toMatchObject({ kind: 'weekly', fields: {
      week: '2026-W51', statsAge: 'week_1', daysOpened: '2-3', longestWorkChapters: '10-49', modelEndpoint: 'both',
      usedExport: true, usedReview: false, hasBlueprint: true, hasArchitecture: true, hasStageModels: true, hasImitation: false,
    } })
  })

  it('新的一周从零开始记，换新的随机号；最长作品的章数留着', async () => {
    newcomer = false
    const service = await enabled()
    service.used('usedExport')
    service.sawWork(['hasBlueprint'], 120)
    for (let week = 0; week < 2; week++) {
      weekLater()
      launch()
      await settled()
    }
    const [first, second] = reports()
    expect(second!.id).not.toBe(first!.id)
    expect(second!.fields).toMatchObject({ week: '2026-W52', statsAge: 'weeks_2_4', longestWorkChapters: '100-299', usedExport: false, hasBlueprint: false })
  })

  it.each([
    [0, '0'], [1, '1-9'], [9, '1-9'], [10, '10-49'], [49, '10-49'], [50, '50-99'], [99, '50-99'], [100, '100-299'], [299, '100-299'], [300, '300+'],
  ])('%d 章报成 %s', async (chapters, band) => {
    const service = await enabled()
    service.sawWork([], chapters)
    expect(upcoming(service).at(-1)!.fields).toMatchObject({ longestWorkChapters: band })
  })

  it.each([[0, 'week_1'], [1, 'weeks_2_4'], [3, 'weeks_2_4'], [4, 'weeks_5_12'], [11, 'weeks_5_12'], [12, 'weeks_13_plus']])(
    '开启后隔 %d 周报成 %s', async (weeks, age) => {
      const service = await enabled()
      now = new Date(2026, 11, 14 + weeks * 7, 10)
      expect(upcoming(service).at(-1)!.fields).toMatchObject({ statsAge: age })
    })

  it('一直开着没重启，过完一周也发', async () => {
    newcomer = false
    const service = await enabled()
    service.used('usedExport')
    weekLater()
    service.opened()
    await settled()
    weekLater()
    service.opened()
    service.opened()
    await settled()
    expect(reports().map(report => (report.fields as { week: string }).week)).toEqual(['2026-W51', '2026-W52'])
  })

  it('隔周升级后，上一周仍报当时的版本和设置', async () => {
    newcomer = false
    const service = await enabled()
    const [shown] = upcoming(service)
    profile = { appVersion: '1.5.7', platform: 'windows', modelEndpoint: 'cloud', has: ['hasStageModels'] }
    weekLater()
    launch()
    await settled()
    expect(reports()).toEqual([shown])
  })

  it('几周没发出去只留最近一份', async () => {
    newcomer = false
    await enabled()
    reply = 'drop'
    weekLater()
    launch()
    await settled()
    weekLater()
    reply = 204
    launch()
    await settled()
    expect(reports().map(report => (report.fields as { week: string }).week)).toEqual(['2026-W51', '2026-W52'])
    launch()
    await settled()
    expect(received).toHaveLength(2)
  })
})

describe('构建满一年', () => {
  it.each(['unasked', 'off', 'on'] as const)('选择是 %s 时都算停止：不问、打不开、不写，留下的记录删掉', async before => {
    await enabled()
    expect(fs.existsSync(statePath)).toBe(true)
    choice = before
    stopsAt = now.getTime()
    const service = launch()
    expect(service.view()).toMatchObject({ state: 'stopped', upcoming: [] })
    service.choose(true)
    expect(choice).toBe(before)
    await settled()
    expect(fs.existsSync(statePath)).toBe(false)
    expect(received).toHaveLength(1)
  })
})

describe('接收端的回复', () => {
  it.each<[string, typeof reply]>([
    ['429', 429], ['503', 503], ['连接断开', 'drop'], ['跳转', { status: 302, headers: { Location: '/elsewhere' } }], ['不是约定的 200', 200],
  ])('%s：这次不再试，下次启动原样重发', async (_case, answer) => {
    newcomer = false
    await enabled()
    weekLater()
    reply = answer
    const service = launch()
    await settled()
    service.opened()
    await settled()
    expect(received).toHaveLength(1)

    reply = 204
    launch()
    await settled()
    launch()
    await settled()
    expect(received).toHaveLength(2)
    expect(received[1]!.report).toEqual(received[0]!.report)
    expect(received.map(({ request }) => request.url)).toEqual(['/report', '/report'])
  })

  it('十秒没回复就放弃这次，下次启动原样重发', async () => {
    newcomer = false
    await enabled()
    weekLater()
    reply = 'hang'
    const timedOut = new AbortController()
    const shortened = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timedOut.signal)
    launch()
    await vi.waitFor(() => expect(received).toHaveLength(1), 10_000)
    expect(shortened).toHaveBeenCalledWith(10_000)
    timedOut.abort()
    await settled()
    shortened.mockRestore()

    reply = 204
    launch()
    await settled()
    expect(received.map(({ report }) => report)).toEqual([received[0]!.report, received[0]!.report])
  })

  it.each([400, 404, 413])('%d：丢弃，不再发', async status => {
    reply = status
    await enabled()
    expect(received).toHaveLength(1)
    reply = 204
    const service = launch()
    await settled()
    expect(received).toHaveLength(1)
    expect(service.view()).toMatchObject({ state: 'on', sentNewcomerReports: [], lastSentAt: null })
  })

  it('410：排着队的其余几份一份也不再发，删掉本机记录，重启也不恢复', async () => {
    reply = 503
    const service = await enabled()
    service.reached('model_configured')
    service.reached('first_draft')
    await settled()
    expect(received).toHaveLength(3)

    reply = 410
    const relaunched = launch()
    await settled()
    expect(received).toHaveLength(4)
    expect(relaunched.view()).toEqual({ state: 'stopped', upcoming: [], sentNewcomerReports: [], lastSentAt: null })
    expect(choice).toBe('stopped')
    expect(fs.existsSync(statePath)).toBe(false)

    reply = 204
    relaunched.choose(true)
    relaunched.choose(false)
    expect(choice).toBe('stopped')
    relaunched.reached('first_finalized')
    weekLater()
    launch().used('usedExport')
    await settled()
    expect(received).toHaveLength(4)
    expect(fs.existsSync(statePath)).toBe(false)
  })

  it('接连走完几步时第一份收到 410，后面的也不发', async () => {
    reply = 410
    const service = launch()
    service.choose(true)
    service.reached('model_configured')
    service.reached('first_draft')
    await settled()
    expect(received).toHaveLength(1)
  })
})

it('收到 410 时停止状态没写进配置，这次运行也不再记、不再发', async () => {
  reply = 410
  saveChoice = next => { if (next === 'stopped') throw new Error('locked'); choice = next; return true }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const service = await enabled()
  service.reached('model_configured')
  service.opened()
  await settled()
  warn.mockRestore()
  expect(received).toHaveLength(1)
  expect(service.view()).toMatchObject({ state: 'stopped' })
  expect(fs.existsSync(statePath)).toBe(false)
})

describe('关闭统计', () => {
  it('立刻删掉本机已记的数，掐断正在发的那份，后面排着的也不发', async () => {
    reply = 503
    const enabling = await enabled()
    enabling.reached('model_configured')
    await settled()
    expect(received).toHaveLength(2)
    reply = 'hang'
    const service = launch()
    await vi.waitFor(() => expect(received).toHaveLength(3), 10_000)
    expect(received[2]!.request.socket.destroyed).toBe(false)
    expect(service.choose(false)).toBeNull()
    await vi.waitFor(() => expect(received[2]!.request.socket.destroyed).toBe(true), 10_000)
    expect(fs.existsSync(statePath)).toBe(false)
    service.used('usedExport')
    launch()
    await settled()
    expect(fs.existsSync(statePath)).toBe(false)
    expect(received).toHaveLength(3)
  })

  it('记录文件删不掉时仍算关闭，并如实报错，回到窗口时再删', async () => {
    const service = await enabled()
    const locked = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw Object.assign(new Error('locked'), { code: 'EACCES' }) })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(service.choose(false)).toEqual({ code: 'USAGE_STATS_NOT_ERASED' })
    locked.mockRestore()
    error.mockRestore()
    expect(choice).toBe('off')
    expect(service.view()).toMatchObject({ state: 'off' })
    expect(fs.existsSync(statePath)).toBe(true)
    service.opened()
    expect(fs.existsSync(statePath)).toBe(false)
  })

  it('旧记录删不掉时打不开，关闭前没发出的不会再发', async () => {
    reply = 503
    const service = await enabled()
    choice = 'off'
    const blocked = ['rmSync', 'renameSync'] as const
    const locks = blocked.map(name => vi.spyOn(fs, name).mockImplementation(() => { throw Object.assign(new Error('locked'), { code: 'EACCES' }) }))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(launch).toThrow('locked')
    const reopened = services.at(-1)!
    expect(reopened.choose(true)).toEqual({ code: 'USAGE_STATS_NOT_ERASED' })
    await settled()
    locks.forEach(lock => lock.mockRestore())
    error.mockRestore()
    expect(choice).toBe('off')
    expect(received).toHaveLength(1)
    expect(service.view()).toMatchObject({ state: 'off' })
  })

  it('记录文件读不出时仍显示已开启，可以关闭', async () => {
    const service = await enabled()
    const unreadable = vi.spyOn(fs, 'readFileSync').mockImplementation(() => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(service.view()).toEqual({ state: 'on', upcoming: [], sentNewcomerReports: [], lastSentAt: null })
    unreadable.mockRestore()
    warn.mockRestore()
    expect(service.choose(false)).toBeNull()
  })

  it('选择没写进配置就不改动', async () => {
    const service = new UsageStatsService({
      statePath, endpoint: 'http://127.0.0.1:1/', startDelayMs: 0, stopsAt, choice: () => 'on', saveChoice: () => false,
      profile: () => profile, isNewcomer: () => false, now: () => now,
    })
    service.used('usedExport')
    expect(service.choose(false)).toEqual({ code: 'CONFIG_FILE_DAMAGED' })
    expect(fs.existsSync(statePath)).toBe(true)
  })
})

it('本机记录坏了就从头记，不再当新用户', async () => {
  await enabled()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  fs.writeFileSync(statePath, JSON.stringify({ ...JSON.parse(fs.readFileSync(statePath, 'utf8')), outbox: [{ text: '青铜门后的女孩' }] }))
  const service = launch()
  service.used('usedExport')
  service.reached('first_draft')
  await settled()
  expect(received).toHaveLength(1)
  expect(upcoming(service)).toMatchObject([{ kind: 'weekly', fields: { usedExport: true } }])
  warn.mockRestore()
})

it.each([['随机号', { id: '青铜门后的女孩' }], ['版本', { profile: { appVersion: '青铜门', platform: 'windows', modelEndpoint: 'none', has: [] } }]])(
  '本机记录里的%s被改成文字，也发不出去', async (_case, damage) => {
    newcomer = false
    await enabled()
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    fs.writeFileSync(statePath, JSON.stringify({ ...state, week: { ...state.week, ...damage } }))
    weekLater()
    launch()
    await settled()
    expect(received).toEqual([])
  })

it('请求只带固定的请求头', async () => {
  await enabled()
  const { request } = received[0]!
  expect({ ...request.headers, host: undefined, 'content-length': undefined }).toEqual({
    host: undefined, 'content-length': undefined, connection: 'keep-alive', 'content-type': 'application/json', 'user-agent': 'Pagekin',
    accept: '*/*', 'accept-language': '*', 'sec-fetch-mode': 'cors', 'accept-encoding': 'gzip, deflate',
  })
  expect(request.method).toBe('POST')
})
