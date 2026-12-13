import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { page, userEvent } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import type { ProjectData } from '../../../shared/ipc-channels'
import type { WritingStatsSnapshot } from '../../../shared/writing-stats'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore, type WorkflowRun } from '../../../stores/workflow-store'
import DailyGoal from '../DailyGoal'
import StageTopBar from '../StageTopBar'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Listener = (snapshot: WritingStatsSnapshot) => void
const win = window as unknown as { aiNovelAPI?: { invoke: typeof invoke; on: (channel: string, listener: Listener) => () => void } }

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useProjectStore), snapshot(useLocaleStore), snapshot(useDailyGoalStore), snapshot(useWorkflowStore)]

const days = (today: Partial<Record<string, { author: number; ai: number }>> = {}): WritingStatsSnapshot => ({
  today: '2026-12-09',
  recent: Array.from({ length: 14 }, (_, index) => {
    const day = `2026-${index < 5 ? '11' : '12'}-${String(index < 5 ? 26 + index : index - 4).padStart(2, '0')}`
    return { day, author: today[day]?.author ?? 0, ai: today[day]?.ai ?? 0 }
  }),
})

let stats: WritingStatsSnapshot
let goal: number | undefined
let listeners: Listener[]
let invoke: ReturnType<typeof vi.fn>
let root: Root | undefined
let host: HTMLDivElement | undefined

const trigger = () => host!.querySelector<HTMLButtonElement>('.stage-goal')!
const popover = () => document.querySelector<HTMLElement>('[role="dialog"]')
const goalInput = () => popover()!.querySelector<HTMLInputElement>('input[type="number"]')!

async function mount(element = <DailyGoal />) {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    void useDailyGoalStore.getState().init()
    root!.render(element)
  })
}

const alert = () => popover()?.querySelector('[role="alert"]') ?? null
const openPopover = () => act(async () => trigger().click())
const closePopover = () => act(async () => userEvent.keyboard('{Escape}'))

async function clickOutside() {
  const elsewhere = document.createElement('p')
  elsewhere.textContent = '正文'
  elsewhere.style.cssText = 'position: fixed; right: 0; bottom: 0; margin: 0'
  document.body.append(elsewhere)
  await act(async () => userEvent.click(elsewhere))
  elsewhere.remove()
}
const saveCalls = () => invoke.mock.calls.filter(([channel]) => channel === 'config:set').map(([, payload]) => (payload as { dailyWordGoal: number }).dailyWordGoal)

async function enterGoal(value: string) {
  await act(async () => userEvent.fill(goalInput(), value))
  await act(async () => userEvent.keyboard('{Enter}'))
}

function holdSaves() {
  const saves: Array<(success: boolean) => void> = []
  const fallback = invoke.getMockImplementation() as (channel: string, payload?: unknown) => Promise<unknown>
  invoke.mockImplementation((channel: string, payload?: { dailyWordGoal?: number }) => {
    if (channel !== 'config:set') return fallback(channel, payload)
    return new Promise(resolve => saves.push(success => {
      if (success) goal = payload!.dailyWordGoal
      resolve({ success })
    }))
  })
  return saves
}

function holdConfig() {
  let release: (goal: number) => void = () => undefined
  const fallback = invoke.getMockImplementation() as (channel: string, payload?: unknown) => Promise<unknown>
  invoke.mockImplementation((channel: string, payload?: unknown) => {
    if (channel !== 'config:get') return fallback(channel, payload)
    return new Promise(resolve => { release = dailyWordGoal => resolve({ dailyWordGoal }) })
  })
  return (dailyWordGoal: number) => release(dailyWordGoal)
}

function holdReads() {
  const reads: Array<(snapshot: WritingStatsSnapshot) => void> = []
  const failures: Array<() => void> = []
  const fallback = invoke.getMockImplementation() as (channel: string, payload?: unknown) => Promise<unknown>
  invoke.mockImplementation((channel: string, payload?: unknown) => {
    if (channel !== 'writing-stats:read') return fallback(channel, payload)
    return new Promise((resolve, reject) => {
      reads.push(resolve)
      failures.push(() => reject(new Error('IPC_HANDLER_FAILED')))
    })
  })
  return Object.assign(reads, { fail: failures })
}

const UNREADABLE = '暂时读不到写作统计，稍后再打开看看。'
const LOADING = '正在读取写作统计…'
const NOTHING_YET = '今天还没开始写。保存正文后，这里会按天记下字数。'

function failReads() {
  const fallback = invoke.getMockImplementation() as (channel: string, payload?: unknown) => Promise<unknown>
  invoke.mockImplementation(async (channel: string, payload?: unknown) => {
    if (channel === 'writing-stats:read') throw new Error('IPC_HANDLER_FAILED')
    return fallback(channel, payload)
  })
  return () => invoke.mockImplementation(fallback)
}

const statsReads = () => invoke.mock.calls.filter(([channel]) => channel === 'writing-stats:read').length

beforeEach(() => {
  stats = days()
  goal = undefined
  listeners = []
  invoke = vi.fn(async (channel: string, payload?: { dailyWordGoal?: number }) => {
    if (channel === 'writing-stats:read') return stats
    if (channel === 'config:get') return { dailyWordGoal: goal }
    if (channel === 'config:set') { goal = payload?.dailyWordGoal; return { success: true } }
    return undefined
  })
  win.aiNovelAPI = { invoke, on: (_channel, listener) => { listeners.push(listener); return () => undefined } }
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: { id: 'p', sessionLease: 'l', name: '雾港', path: 'C:\\novels\\fog', novelConfig: {} } as unknown as ProjectData })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  delete win.aiNovelAPI
  for (const restore of restores) restore()
})

describe('顶栏今日字数', () => {
  it('未设目标时只显示今日字数，不画进度环', async () => {
    stats = days({ '2026-12-09': { author: 1000, ai: 280 } })
    await mount()
    expect(trigger().textContent).toBe('今日 1,280 字')
    expect(trigger().querySelector('.stage-ring')).toBeNull()
  })

  it('设了目标后显示「今日 X / 目标 字」和对应比例的进度环', async () => {
    stats = days({ '2026-12-09': { author: 1000, ai: 500 } })
    goal = 3000
    await mount()
    expect(trigger().textContent).toBe('今日 1,500 / 3,000 字')
    const fill = trigger().querySelector('.stage-ring-fill')!
    const [filled, circumference] = fill.getAttribute('stroke-dasharray')!.split(' ').map(Number)
    expect(filled! / circumference!).toBeCloseTo(0.5, 5)
  })

  it('主进程记账后顶栏跟着更新', async () => {
    await mount()
    expect(trigger().textContent).toBe('今日 0 字')
    await act(async () => { for (const listener of listeners) listener(days({ '2026-12-09': { author: 30, ai: 0 } })) })
    expect(trigger().textContent).toBe('今日 30 字')
  })

  it('在输入框按 Enter 或移开焦点才保存目标，设为 0 后只显示字数', async () => {
    stats = days({ '2026-12-09': { author: 200, ai: 0 } })
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), '3000'))
    expect(saveCalls()).toEqual([])
    await act(async () => userEvent.keyboard('{Enter}'))
    expect(saveCalls()).toEqual([3000])
    expect(trigger().textContent).toBe('今日 200 / 3,000 字')
    await act(async () => userEvent.fill(goalInput(), '0'))
    await act(async () => goalInput().blur())
    expect(trigger().textContent).toBe('今日 200 字')
    expect(goal).toBe(0)
  })

  it('目标没存上时显示原来的目标并说明，关掉再开不再显示这次的失败', async () => {
    goal = 2000
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'writing-stats:read') return stats
      if (channel === 'config:get') return { dailyWordGoal: goal }
      if (channel === 'config:set') return { success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }
      return undefined
    })
    await mount()
    await openPopover()
    await enterGoal('3000')
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    expect(alert()!.textContent).toBe('目标没能保存，已恢复原来的目标。请稍后再改一次。')
    expect(goalInput().value).toBe('2000')
    await closePopover()
    await openPopover()
    expect(alert()).toBeNull()
  })

  it('同一时刻只有一个保存在途，先发失败后发成功或反过来，显示的都是已存的目标', async () => {
    goal = 2000
    const saves = holdSaves()
    await mount()
    await openPopover()
    await enterGoal('3000')
    await enterGoal('4000')
    expect(saveCalls()).toEqual([3000])
    await act(async () => saves[0]!(false))
    expect(saveCalls()).toEqual([3000, 4000])
    await act(async () => saves[1]!(true))
    expect(goal).toBe(4000)
    expect(trigger().textContent).toBe('今日 0 / 4,000 字')
    expect(goalInput().value).toBe('4000')
    expect(alert()).toBeNull()

    await enterGoal('5000')
    await enterGoal('6000')
    await act(async () => saves[2]!(true))
    await act(async () => saves[3]!(false))
    expect(goal).toBe(5000)
    expect(trigger().textContent).toBe('今日 0 / 5,000 字')
    expect(goalInput().value).toBe('5000')
    expect(alert()).not.toBeNull()
  })

  it('保存在途时关掉再重开浮层，之后保存失败：显示已存的目标并给出说明', async () => {
    goal = 2000
    const saves = holdSaves()
    await mount()
    await openPopover()
    await enterGoal('3000')
    await closePopover()
    await openPopover()
    await act(async () => saves[0]!(false))
    expect(goal).toBe(2000)
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    expect(goalInput().value).toBe('2000')
    expect(alert()!.textContent).toBe('目标没能保存，已恢复原来的目标。请稍后再改一次。')
  })

  it('输到一半按 Esc 关掉不保存，再打开显示已存的目标', async () => {
    goal = 2000
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), '30'))
    await closePopover()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), ''))
    await closePopover()
    expect(saveCalls()).toEqual([])
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    await openPopover()
    expect(goalInput().value).toBe('2000')
  })

  it('改了目标直接点浮层外面关掉，目标存下，再打开显示新目标', async () => {
    goal = 2000
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), '3000'))
    await clickOutside()
    expect(popover()).toBeNull()
    expect(saveCalls()).toEqual([3000])
    expect(goal).toBe(3000)
    expect(trigger().textContent).toBe('今日 0 / 3,000 字')
    await openPopover()
    expect(goalInput().value).toBe('3000')
  })

  it.each(['', '-5', '2000000'])('点外面关掉时输入的「%s」不合法，不保存、不报错，保持原目标', async value => {
    goal = 2000
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), value))
    await clickOutside()
    expect(popover()).toBeNull()
    expect(saveCalls()).toEqual([])
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    await openPopover()
    expect(goalInput().value).toBe('2000')
    expect(alert()).toBeNull()
  })

  it('点外面关掉后目标没存上，再打开显示原目标并说明', async () => {
    goal = 2000
    const saves = holdSaves()
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), '3000'))
    await clickOutside()
    await act(async () => saves[0]!(false))
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    await openPopover()
    expect(goalInput().value).toBe('2000')
    expect(alert()).not.toBeNull()
  })

  it('改了目标按 Tab 离开浮层，目标存下', async () => {
    goal = 2000
    await mount()
    await openPopover()
    await act(async () => userEvent.fill(goalInput(), '2500'))
    await act(async () => userEvent.keyboard('{Tab}'))
    expect(popover()).toBeNull()
    expect(saveCalls()).toEqual([2500])
  })

  it.each([
    { success: true, shown: '今日 0 / 3,000 字', alerted: false },
    { success: false, shown: '今日 0 / 2,000 字', alerted: true },
  ])('保存在途时进出沉浸写作，结束后顶栏显示已存的目标（保存成功：$success）', async ({ success, shown, alerted }) => {
    goal = 2000
    const saves = holdSaves()
    const topBar = (focus: boolean) => <StageTopBar crumbs={['正文']} library={false} focus={focus} focusTitle={{ title: '第 3 章' }} workMenu={[]} onToggleFocus={() => undefined} />
    await mount(topBar(false))
    await openPopover()
    await enterGoal('3000')
    await act(async () => root!.render(topBar(true)))
    await act(async () => root!.render(topBar(false)))
    await act(async () => saves[0]!(success))
    expect(trigger().textContent).toBe(shown)
    await openPopover()
    expect(alert() !== null).toBe(alerted)
  })

  it('读目标的请求还没回来时改目标，读完再保存，读到的旧目标不覆盖刚改的目标', async () => {
    goal = 2000
    const config = holdConfig()
    await mount()
    await openPopover()
    await enterGoal('3000')
    expect(saveCalls()).toEqual([])
    await act(async () => config(2000))
    expect(saveCalls()).toEqual([3000])
    expect(goal).toBe(3000)
    expect(trigger().textContent).toBe('今日 0 / 3,000 字')
    expect(goalInput().value).toBe('3000')
  })

  it('读目标的请求还没回来时改目标、之后保存失败，显示盘上的目标', async () => {
    goal = 2000
    const config = holdConfig()
    const saves = holdSaves()
    await mount()
    await openPopover()
    await enterGoal('3000')
    await act(async () => config(2000))
    await act(async () => saves[0]!(false))
    expect(trigger().textContent).toBe('今日 0 / 2,000 字')
    expect(goalInput().value).toBe('2000')
    expect(alert()).not.toBeNull()
  })

  it('统计读取在途时来了记账广播，晚回来的读取结果不覆盖广播', async () => {
    const reads = holdReads()
    await mount()
    await act(async () => { for (const listener of listeners) listener(days({ '2026-12-09': { author: 30, ai: 0 } })) })
    await act(async () => reads[0]!(days()))
    expect(trigger().textContent).toBe('今日 30 字')
  })

  it('过零点重读统计时来了记账广播，晚回来的读取结果不覆盖广播', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 23, 58))
      const reads = holdReads()
      await mount()
      await act(async () => reads[0]!(days()))
      vi.setSystemTime(new Date(2026, 11, 10, 7, 0))
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(reads).toHaveLength(2)
      await act(async () => { for (const listener of listeners) listener(days({ '2026-12-09': { author: 50, ai: 0 } })) })
      await act(async () => reads[1]!(days()))
      expect(trigger().textContent).toBe('今日 50 字')
    } finally {
      vi.useRealTimers()
    }
  })

  it('浮层按天列出最近 14 天，今天加粗，条分手写与 AI 两段', async () => {
    stats = days({ '2026-12-08': { author: 300, ai: 0 }, '2026-12-09': { author: 200, ai: 400 } })
    await mount()
    await act(async () => trigger().click())
    const rows = [...popover()!.querySelectorAll<HTMLElement>('.stage-goal-row')]
    expect(rows).toHaveLength(14)
    const today = rows.at(-1)!
    expect(today.getAttribute('aria-current')).toBe('date')
    expect(getComputedStyle(today).fontWeight).toBe('600')
    expect(today.querySelector('.stage-goal-count')!.textContent).toBe('600')
    expect(today.textContent).toContain('手写 200，AI 400，合计 600')
    expect(rows.at(-2)!.textContent).toContain('手写 300，AI 0，合计 300')
    expect(rows.at(-2)!.querySelector('.stage-goal-count')!.textContent).toBe('300')
    const widths = [...today.querySelectorAll<HTMLElement>('.stage-goal-bar > span')].map(span => span.style.width)
    expect(widths.map(Number.parseFloat)).toEqual([expect.closeTo(100 / 3, 3), expect.closeTo(200 / 3, 3)])
    expect(popover()!.textContent).toContain('手写（含编辑器里采用的改写）')
    expect(popover()!.textContent).toContain('按本机日期计。导入的稿子不计入。')
  })

  it('全部为空时浮层只给一句说明', async () => {
    await mount()
    await act(async () => trigger().click())
    expect(popover()!.querySelector('.stage-goal-list')).toBeNull()
    expect(popover()!.textContent).toContain('今天还没开始写。保存正文后，这里会按天记下字数。')
  })

  it('键盘打开，Esc 关闭后焦点回到按钮', async () => {
    await mount()
    trigger().focus()
    await act(async () => userEvent.keyboard('{Enter}'))
    expect(popover()).not.toBeNull()
    await act(async () => userEvent.keyboard('{Escape}'))
    expect(popover()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('过了本地零点（含休眠醒来）一分钟内重新读统计，没过零点不重读', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 23, 58))
      await mount()
      const reads = () => invoke.mock.calls.filter(([channel]) => channel === 'writing-stats:read').length
      const before = reads()
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(reads()).toBe(before)
      vi.setSystemTime(new Date(2026, 11, 10, 7, 0))
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(reads()).toBe(before + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('统计读不出来时顶栏显示「今日 —」、不画环，浮层说读不到而不是还没写', async () => {
    goal = 3000
    failReads()
    await mount()
    expect(trigger().textContent).toBe('今日 —')
    expect(trigger().getAttribute('aria-label')).toBe('今日 —')
    expect(trigger().querySelector('.stage-ring')).toBeNull()
    await openPopover()
    expect(popover()!.textContent).toContain(UNREADABLE)
    expect(popover()!.textContent).not.toContain(NOTHING_YET)
    expect(popover()!.querySelector('[role="alert"]')).toBeNull()
    expect(goalInput().value).toBe('3000')
  })

  it('统计第一次读取还没回来时，顶栏不显示 0，浮层显示正在读取，回来后按读到的显示', async () => {
    const reads = holdReads()
    await mount()
    expect(trigger().textContent).toBe('今日 —')
    await openPopover()
    expect(popover()!.textContent).toContain(LOADING)
    expect(popover()!.textContent).not.toContain(NOTHING_YET)
    await act(async () => reads[0]!(days()))
    expect(trigger().textContent).toBe('今日 0 字')
    expect(popover()!.textContent).toContain(NOTHING_YET)
    expect(popover()!.textContent).not.toContain(LOADING)
  })

  it('浮层开着时读取失败，读屏通过同一个状态区听到「读不到」，焦点不动', async () => {
    const reads = holdReads()
    await mount()
    await openPopover()
    const status = popover()!.querySelector('[role="status"]')
    expect(status?.textContent).toBe(LOADING)
    const focused = document.activeElement
    await act(async () => reads.fail[0]!())
    expect(popover()!.querySelector('[role="status"]')).toBe(status)
    expect(status!.textContent).toBe(UNREADABLE)
    expect(document.activeElement).toBe(focused)
    expect(popover()!.querySelector('[role="alert"]')).toBeNull()
  })

  it('读不出来之后重开浮层会再读一次，读到了就正常显示', async () => {
    const restore = failReads()
    await mount()
    await openPopover()
    expect(popover()!.textContent).toContain(UNREADABLE)
    await closePopover()
    restore()
    stats = days({ '2026-12-09': { author: 120, ai: 0 } })
    const before = statsReads()
    await openPopover()
    expect(statsReads()).toBe(before + 1)
    expect(trigger().textContent).toBe('今日 120 字')
    expect(popover()!.textContent).not.toContain(UNREADABLE)
    expect(popover()!.querySelector('.stage-goal-list')).not.toBeNull()
  })

  it('读不出来之后重开浮层、重读还没回来时显示正在读取，不再显示读不到', async () => {
    failReads()
    await mount()
    await openPopover()
    await closePopover()
    const reads = holdReads()
    await openPopover()
    expect(popover()!.querySelector('[role="status"]')!.textContent).toBe(LOADING)
    await act(async () => reads[0]!(days({ '2026-12-09': { author: 15, ai: 0 } })))
    expect(trigger().textContent).toBe('今日 15 字')
  })

  it('读不出来后每分钟自动重读，重读在途时浮层开着显示正在读取', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 10, 0))
      failReads()
      await mount()
      await openPopover()
      expect(popover()!.querySelector('[role="status"]')!.textContent).toBe(UNREADABLE)
      const reads = holdReads()
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(reads).toHaveLength(1)
      expect(popover()!.querySelector('[role="status"]')!.textContent).toBe(LOADING)
      await act(async () => reads.fail[0]!())
      expect(popover()!.querySelector('[role="status"]')!.textContent).toBe(UNREADABLE)
    } finally {
      vi.useRealTimers()
    }
  })

  it('读到过统计后关掉再重开浮层不再重读', async () => {
    await mount()
    const before = statsReads()
    await openPopover()
    await closePopover()
    await openPopover()
    expect(popover()).not.toBeNull()
    expect(statsReads()).toBe(before)
  })

  it('两次读取同时在途时，先发的那次晚到失败不盖掉后发那次读到的结果', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 23, 58))
      const reads = holdReads()
      await mount()
      await act(async () => reads[0]!(days({ '2026-12-09': { author: 500, ai: 0 } })))
      vi.setSystemTime(new Date(2026, 11, 10, 7, 0))
      await act(async () => vi.advanceTimersByTime(60_000))
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(reads).toHaveLength(3)
      await act(async () => reads[2]!(days({ '2026-12-09': { author: 70, ai: 0 } })))
      await act(async () => reads.fail[1]!())
      expect(trigger().textContent).toBe('今日 70 字')
    } finally {
      vi.useRealTimers()
    }
  })

  it('读不出来之后保存了正文（记账广播），顶栏回到正常字数', async () => {
    failReads()
    await mount()
    expect(trigger().textContent).toBe('今日 —')
    await act(async () => { for (const listener of listeners) listener(days({ '2026-12-09': { author: 40, ai: 0 } })) })
    expect(trigger().textContent).toBe('今日 40 字')
  })

  it('统计读取在途时来了记账广播，晚到的读取失败不盖掉广播', async () => {
    const reads = holdReads()
    await mount()
    await act(async () => { for (const listener of listeners) listener(days({ '2026-12-09': { author: 30, ai: 0 } })) })
    await act(async () => reads.fail[0]!())
    expect(trigger().textContent).toBe('今日 30 字')
  })

  it('读取返回的统计不完整（缺按天记录）时按读不到处理，显示「今日 —」', async () => {
    stats = { today: '2026-12-09' } as unknown as WritingStatsSnapshot
    await mount()
    expect(trigger().textContent).toBe('今日 —')
    await openPopover()
    expect(popover()!.textContent).toContain(UNREADABLE)
  })

  it('记账广播带来的统计不完整时按读不到处理，显示「今日 —」', async () => {
    await mount()
    expect(trigger().textContent).toBe('今日 0 字')
    await act(async () => { for (const listener of listeners) listener({ today: '2026-12-09', recent: [{ day: '2026-12-09' }] } as unknown as WritingStatsSnapshot) })
    expect(trigger().textContent).toBe('今日 —')
  })

  it('当天读到过统计、之后的广播不完整，一分钟后照样自动重读', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 10, 0))
      await mount()
      await act(async () => { for (const listener of listeners) listener({ today: '2026-12-09' } as unknown as WritingStatsSnapshot) })
      expect(trigger().textContent).toBe('今日 —')
      const before = statsReads()
      await act(async () => vi.advanceTimersByTime(60_000))
      expect(statsReads()).toBe(before + 1)
      expect(trigger().textContent).toBe('今日 0 字')
    } finally {
      vi.useRealTimers()
    }
  })

  it('过零点重读失败时不把昨天的数当今天，显示「今日 —」', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 23, 58))
      const reads = holdReads()
      await mount()
      await act(async () => reads[0]!(days({ '2026-12-09': { author: 500, ai: 0 } })))
      expect(trigger().textContent).toBe('今日 500 字')
      vi.setSystemTime(new Date(2026, 11, 10, 7, 0))
      await act(async () => vi.advanceTimersByTime(60_000))
      await act(async () => reads.fail[1]!())
      expect(trigger().textContent).toBe('今日 —')
    } finally {
      vi.useRealTimers()
    }
  })

  it('窄窗口读不出来时按钮只显示「—」，读屏仍念「今日 —」', async () => {
    await page.viewport(1024, 640)
    failReads()
    await mount(<div style={{ width: 1024 }}><StageTopBar crumbs={['正文', '第 3 章']} library={false} focus={false} focusTitle={{ title: '' }} workMenu={[]} onToggleFocus={() => undefined} /></div>)
    expect(trigger().innerText).toBe('—')
    expect(page.getByRole('button', { name: '今日 —', exact: true }).element()).toBe(trigger())
  })

  it.each([
    { total: 1, shown: 'Today 1 word' },
    { total: 2, shown: 'Today 2 words' },
  ])('英文界面没设目标时按今日字数取单复数：$shown', async ({ total, shown }) => {
    useLocaleStore.setState({ locale: 'en-US' })
    useProjectStore.setState({ currentProject: { id: 'p', sessionLease: 'l', name: 'Fog', path: 'C:\\novels\\fog', novelConfig: { writingLanguage: 'en-US' } } as unknown as ProjectData })
    stats = days({ '2026-12-09': { author: total, ai: 0 } })
    await mount()
    expect(trigger().textContent).toBe(shown)
    expect(trigger().getAttribute('aria-label')).toBe(shown)
  })

  it('顶栏进度环与运行胶囊里的环一样大', async () => {
    await page.viewport(1440, 640)
    useWorkflowStore.setState({ activeRuns: [{
      id: 'r', projectPath: 'C:\\novels\\fog', status: 'running', title: '写第 12 章', currentStepIndex: 0,
      steps: [{ id: 'write', name: { key: 'chapter.draft' }, status: 'running', progress: 40, logs: [] }],
    } as unknown as WorkflowRun] })
    stats = days({ '2026-12-09': { author: 1000, ai: 0 } })
    goal = 3000
    await mount(<div style={{ width: 1440 }}><StageTopBar crumbs={['正文', '第 12 章']} library={false} focus={false} focusTitle={{ title: '' }} workMenu={[]} onToggleFocus={() => undefined} /></div>)
    const size = (ring: Element) => { const box = ring.getBoundingClientRect(); return [box.width, box.height] }
    const capsuleRing = host!.querySelector('.stage-capsule .stage-ring')!
    expect(size(capsuleRing)).toEqual([18, 18])
    expect(size(trigger().querySelector('.stage-ring')!)).toEqual(size(capsuleRing))
  })

  it('1024 宽的顶栏放得下六位数的字数和目标，窗口按钮仍在视口内', async () => {
    await page.viewport(1024, 640)
    stats = days({ '2026-12-09': { author: 123456, ai: 0 } })
    goal = 200000
    await mount(<div style={{ width: 1024 }}><StageTopBar crumbs={['正文', '第 3 章']} library={false} focus={false} focusTitle={{ title: '' }} workMenu={[]} onToggleFocus={() => undefined} /></div>)
    expect(trigger().textContent).toBe('今日 123,456 / 200,000 字')
    expect(trigger().scrollWidth).toBeLessThanOrEqual(trigger().clientWidth)
    expect(page.getByRole('button', { name: '关闭', exact: true }).element().getBoundingClientRect().right).toBeLessThanOrEqual(1024)
  })

  it.each([
    { width: 1024, shown: '123,456 / 200,000' },
    { width: 1440, shown: 'Today 123,456 / 200,000 words' },
  ])('$width 宽、运行胶囊在跑、英文长目标时，搜索框至少有设计宽度的一半，窄窗口目标按钮只显示数字、读屏仍念完整说法', async ({ width, shown }) => {
    await page.viewport(width, 640)
    useLocaleStore.setState({ locale: 'en-US' })
    useProjectStore.setState({ currentProject: { id: 'p', sessionLease: 'l', name: 'The Lighthouse Keeper', path: 'C:\\novels\\fog', novelConfig: { writingLanguage: 'en-US' } } as unknown as ProjectData })
    useWorkflowStore.setState({ activeRuns: [{
      id: 'r', projectPath: 'C:\\novels\\fog', status: 'running', title: 'Write chapter 12', currentStepIndex: 0,
      steps: [{ id: 'write', name: { key: 'chapter.draft' }, status: 'running', progress: 40, logs: [] }],
    } as unknown as WorkflowRun] })
    stats = days({ '2026-12-09': { author: 123456, ai: 0 } })
    goal = 200000
    await mount(<div style={{ width }}><StageTopBar crumbs={['Write', 'Chapter 12']} library={false} focus={false} focusTitle={{ title: '' }} workMenu={[]} onToggleFocus={() => undefined} /></div>)
    expect(host!.querySelector('.stage-capsule')).not.toBeNull()
    expect(host!.querySelector<HTMLElement>('.stage-search')!.getBoundingClientRect().width).toBeGreaterThanOrEqual(340 / 2)
    expect(trigger().innerText).toBe(shown)
    expect(page.getByRole('button', { name: 'Today 123,456 / 200,000 words', exact: true }).element()).toBe(trigger())
    expect(page.getByRole('button', { name: 'Close', exact: true }).element().getBoundingClientRect().right).toBeLessThanOrEqual(width)
  })

  const runOf = (id: string, status: 'running' | 'waiting', title: string) => ({
    id, projectPath: 'C:\\novels\\fog', status, title, currentStepIndex: 0,
    steps: [{ id: 'step', name: { key: 'chapter.draft' }, status: status === 'running' ? 'running' : 'waiting', progress: 40, logs: [] }],
  } as unknown as WorkflowRun)

  it.each([
    { runs: [runOf('a', 'waiting', '提取第 12 章出场人物并生成角色卡候选')], cue: '等你确认' },
    { runs: [runOf('a', 'waiting', 'Extract the cast of chapter 12 and draft character card candidates')], cue: 'needs you', locale: 'en-US' },
    { runs: ['a', 'b', 'c', 'd'].map(id => runOf(id, id === 'a' ? 'running' : 'waiting', `运行 ${id}`)), cue: '3 项等你确认' },
  ])('1024 宽时运行胶囊里的「$cue」整段可见，不溢出胶囊', async ({ runs, cue, locale }: { runs: WorkflowRun[]; cue: string; locale?: string }) => {
    await page.viewport(1024, 640)
    if (locale) useLocaleStore.setState({ locale: locale as 'en-US' })
    useWorkflowStore.setState({ activeRuns: runs })
    goal = 3000
    await mount(<div style={{ width: 1024 }}><StageTopBar crumbs={['正文', '第 12 章']} library={false} focus={false} focusTitle={{ title: '' }} workMenu={[]} onToggleFocus={() => undefined} /></div>)
    const capsule = host!.querySelector<HTMLElement>('.stage-capsule')!
    expect(capsule.scrollWidth).toBeLessThanOrEqual(capsule.clientWidth)
    const range = document.createRange()
    const node = [...capsule.querySelectorAll('*'), capsule].flatMap(element => [...element.childNodes]).find(child => child.nodeType === Node.TEXT_NODE && child.textContent!.includes(cue))!
    range.setStart(node, node.textContent!.indexOf(cue))
    range.setEnd(node, node.textContent!.indexOf(cue) + cue.length)
    const shown = range.getBoundingClientRect()
    const clip = (node.parentElement === capsule ? capsule : node.parentElement!).getBoundingClientRect()
    expect(shown.width).toBeGreaterThan(0)
    expect(shown.right).toBeLessThanOrEqual(Math.min(clip.right, capsule.getBoundingClientRect().right) + 0.5)
    expect(shown.left).toBeGreaterThanOrEqual(Math.max(clip.left, capsule.getBoundingClientRect().left) - 0.5)
    expect(capsule.getBoundingClientRect().width).toBeLessThanOrEqual(200)
  })

  it('英文界面用作品写作语言的单位名', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    useProjectStore.setState({ currentProject: { id: 'p', sessionLease: 'l', name: 'Fog', path: 'C:\\novels\\fog', novelConfig: { writingLanguage: 'en-US' } } as unknown as ProjectData })
    stats = days({ '2026-12-09': { author: 1280, ai: 0 } })
    goal = 3000
    await mount()
    expect(trigger().textContent).toBe('Today 1,280 / 3,000 words')
  })
})
