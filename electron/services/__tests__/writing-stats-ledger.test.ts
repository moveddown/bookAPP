import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WritingStatsLedger } from '../writing-stats-ledger'
import type { WritingStatsSnapshot } from '../../../src/shared/writing-stats'

let directory = ''
let statsPath = ''

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-writing-stats-'))
  statsPath = path.join(directory, 'writing-stats.json')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(directory, { recursive: true, force: true })
})

const at = (day: number, hour = 10) => new Date(2026, 11, day, hour)
const text = (units: number) => '字'.repeat(units)
const today = (snapshot: WritingStatsSnapshot) => snapshot.recent.at(-1)!

describe('WritingStatsLedger', () => {
  it('按保存前后的净变化累加作者字数', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'author-edit', before: text(1000), after: text(1500) }, at(9))
    expect(today(ledger.snapshot(at(9)))).toEqual({ day: '2026-12-09', author: 500, ai: 0 })
    ledger.record({ kind: 'author-edit', before: text(1500), after: text(1400) }, at(9))
    expect(today(ledger.snapshot(at(9)))).toEqual({ day: '2026-12-09', author: 400, ai: 0 })
  })

  it('同一个 AI 草稿键只计一次', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'ai-draft', key: 'p1:run:r1', content: text(3000) }, at(9))
    ledger.record({ kind: 'ai-draft', key: 'p1:run:r1', content: text(3000) }, at(9))
    ledger.record({ kind: 'ai-draft', key: 'p2:run:r1', content: text(100) }, at(9))
    expect(today(ledger.snapshot(at(9))).ai).toBe(3100)
  })

  it('修稿合并记合并前后差到 AI 一侧', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'ai-merge', before: text(3000), after: text(3200) }, at(9))
    expect(today(ledger.snapshot(at(9)))).toMatchObject({ author: 0, ai: 200 })
  })

  it('跨过本地零点的保存记到新的一天，14 天列表两天都在', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'author-edit', before: '', after: text(300) }, new Date(2026, 11, 8, 23, 59))
    ledger.record({ kind: 'author-edit', before: '', after: text(200) }, new Date(2026, 11, 9, 0, 1))
    const snapshot = ledger.snapshot(at(9))
    expect(snapshot.today).toBe('2026-12-09')
    expect(snapshot.recent).toHaveLength(14)
    expect(snapshot.recent[0]!.day).toBe('2026-11-26')
    expect(snapshot.recent.slice(-2)).toEqual([
      { day: '2026-12-08', author: 300, ai: 0 },
      { day: '2026-12-09', author: 200, ai: 0 },
    ])
  })

  it('当天净值为负时显示 0', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'author-edit', before: text(500), after: text(100) }, at(9))
    expect(today(ledger.snapshot(at(9))).author).toBe(0)
  })

  it.each([
    { author: -300, ai: 200, shown: { author: 0, ai: 0 } },
    { author: -100, ai: 300, shown: { author: 0, ai: 200 } },
    { author: 300, ai: -100, shown: { author: 200, ai: 0 } },
    { author: 120, ai: 80, shown: { author: 120, ai: 80 } },
  ])('当天作者净变化 $author、AI 净变化 $ai 时，先合计净值再分两侧，显示 $shown', ({ author, ai, shown }) => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'author-edit', before: text(Math.max(0, -author)), after: text(Math.max(0, author)) }, at(9))
    ledger.record({ kind: 'ai-merge', before: text(Math.max(0, -ai)), after: text(Math.max(0, ai)) }, at(9))
    expect(today(ledger.snapshot(at(9)))).toEqual({ day: '2026-12-09', ...shown })
  })

  it('统计文件损坏时读作 0，下次写入另存 .corrupt 并重建', () => {
    fs.writeFileSync(statsPath, '{ 坏掉的')
    const ledger = new WritingStatsLedger(statsPath)
    expect(today(ledger.snapshot(at(9)))).toMatchObject({ author: 0, ai: 0 })
    ledger.record({ kind: 'author-edit', before: '', after: text(10) }, at(9))
    expect(fs.readFileSync(`${statsPath}.corrupt`, 'utf-8')).toBe('{ 坏掉的')
    expect(today(new WritingStatsLedger(statsPath).snapshot(at(9))).author).toBe(10)
  })

  it.runIf(process.platform === 'win32')('统计文件损坏、另存 .corrupt 时文件被别的程序短暂占用，等一下再改名，这次的字数照常记上', () => {
    fs.writeFileSync(statsPath, '{ 坏掉的')
    const rename = fs.renameSync
    let busy = 1
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (String(target).endsWith('.corrupt') && busy-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' })
      return rename(source, target)
    })
    const changes: WritingStatsSnapshot[] = []
    const ledger = new WritingStatsLedger(statsPath, snapshot => changes.push(snapshot))
    expect(() => ledger.record({ kind: 'author-edit', before: '', after: text(10) }, at(9))).not.toThrow()
    expect(fs.readFileSync(`${statsPath}.corrupt`, 'utf-8')).toBe('{ 坏掉的')
    expect(today(new WritingStatsLedger(statsPath).snapshot(at(9))).author).toBe(10)
    expect(changes.map(snapshot => today(snapshot).author)).toEqual([10])
  })

  it('统计文件读不了（不是坏了）时不改名也不覆盖，原样留着', () => {
    fs.mkdirSync(statsPath)
    const ledger = new WritingStatsLedger(statsPath)
    expect(() => ledger.snapshot(at(9))).toThrow()
    expect(() => ledger.record({ kind: 'author-edit', before: '', after: text(10) }, at(9))).toThrow()
    expect(fs.statSync(statsPath).isDirectory()).toBe(true)
    expect(fs.existsSync(`${statsPath}.corrupt`)).toBe(false)
  })

  it('AI 草稿为空时不写文件，也不占用去重名额', () => {
    const ledger = new WritingStatsLedger(statsPath)
    ledger.record({ kind: 'ai-draft', key: 'p:run:1', content: '' }, at(9))
    expect(fs.existsSync(statsPath)).toBe(false)
  })

  it('某一天数据非法只丢那一天', () => {
    fs.writeFileSync(statsPath, JSON.stringify({
      version: 1,
      days: { '2026-12-08': { author: 'x', ai: 0 }, '2026-12-09': { author: 7, ai: 3 } },
      countedAiDrafts: [],
    }))
    const recent = new WritingStatsLedger(statsPath).snapshot(at(9)).recent
    expect(recent.slice(-2)).toEqual([
      { day: '2026-12-08', author: 0, ai: 0 },
      { day: '2026-12-09', author: 7, ai: 3 },
    ])
  })

  it('没有变化时不写文件也不通知', () => {
    const changes: WritingStatsSnapshot[] = []
    const ledger = new WritingStatsLedger(statsPath, snapshot => changes.push(snapshot))
    ledger.record({ kind: 'author-edit', before: text(5), after: text(5) }, at(9))
    expect(fs.existsSync(statsPath)).toBe(false)
    expect(changes).toEqual([])
    ledger.record({ kind: 'author-edit', before: '', after: text(5) }, at(9))
    expect(changes.map(snapshot => today(snapshot).author)).toEqual([5])
  })

  it('只保留最近 400 天和最近 2000 个 AI 草稿键', () => {
    const ledger = new WritingStatsLedger(statsPath)
    fs.writeFileSync(statsPath, JSON.stringify({
      version: 1,
      days: Object.fromEntries(Array.from({ length: 400 }, (_, index) => {
        const day = new Date(2025, 0, 1 + index)
        return [`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`, { author: 1, ai: 0 }]
      })),
      countedAiDrafts: Array.from({ length: 2000 }, (_, index) => `old-${index}`),
    }))
    ledger.record({ kind: 'ai-draft', key: 'new', content: text(1) }, at(9))
    const saved = JSON.parse(fs.readFileSync(statsPath, 'utf-8'))
    expect(Object.keys(saved.days)).toHaveLength(400)
    expect(saved.days['2025-01-01']).toBeUndefined()
    expect(saved.countedAiDrafts).toHaveLength(2000)
    expect(saved.countedAiDrafts.at(-1)).toBe('new')
    expect(saved.countedAiDrafts).not.toContain('old-0')
  })
})
