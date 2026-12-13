import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../stage/stage.css'
import { page, userEvent } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APPEARANCE_STORAGE_KEY } from '../../../shared/appearance-profile'
import type { UsageReport } from '../../../shared/usage-report'
import type { UsageStatsView } from '../../../shared/usage-stats'
import { useAppearanceStore, type AppearanceBootstrapDependencies } from '../../../stores/appearance-bootstrap'
import { useLocaleStore } from '../../../stores/locale-store'
import type { StageStatus } from '../../../stores/navigation/stage-progress'
import RendererStartup from '../../startup/RendererStartup'
import { resetPromptLedger } from '../../star-prompt/__tests__/ledger-fixture'
import SpinePrompt from '../../star-prompt/SpinePrompt'
import UsageStatsNotice from '../UsageStatsNotice'
import UsageStatsRow from '../UsageStatsRow'
import { useUsageStats } from '../usage-stats-store'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const weekly = { formatVersion: 1, kind: 'weekly', id: '11111111-2222-4333-8444-555555555555', fields: {
  week: '2026-W51', appVersion: '1.5.6', platform: 'windows', statsAge: 'week_1', daysOpened: '2-3', longestWorkChapters: '10-49', modelEndpoint: 'cloud',
  usedSingleChapter: true, usedBatchWriting: false, usedSelectionAi: false, usedAnnotationRewrite: false, usedReview: true, usedRevision: false,
  usedKnowledgeSearch: false, usedKnowledgeImport: false, usedPlotTree: false, usedExport: false, usedReopenFinalized: false, usedCloudBackup: false,
  hasArchitecture: true, hasBlueprint: true, hasImitation: false, hasImportedManuscript: false, hasStageModels: false, hasCustomPrompts: false, hasWritingSkills: false,
} } satisfies UsageReport
const seen = (state: 'unasked' | 'on' | 'off' | 'stopped', rest: Partial<Extract<UsageStatsView, { state: 'on' | 'off' | 'unasked' | 'stopped' }>> = {}): UsageStatsView =>
  ({ state, upcoming: [weekly], sentNewcomerReports: [], lastSentAt: null, ...rest })

const originalLocale = useLocaleStore.getState()
let view: UsageStatsView
let saved: { success: boolean; failure?: { code: 'CONFIG_WRITE_FAILED' | 'USAGE_STATS_NOT_ERASED' } }
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  await page.viewport(1024, 640)
  resetPromptLedger()
  useUsageStats.setState(useUsageStats.getInitialState(), true)
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  view = seen('unasked')
  saved = { success: true }
  invoke = vi.fn(async (channel: string, choice?: unknown) => {
    if (channel === 'usage-stats:read') return view
    if (channel !== 'usage-stats:choose') return undefined
    if (saved.success || saved.failure?.code === 'USAGE_STATS_NOT_ERASED') view = choice ? seen('on') : seen('off')
    return saved
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {}, once: () => {}, send: () => {}, setZoomFactor: () => {} } })
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useLocaleStore.setState(originalLocale)
  useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
  localStorage.removeItem(APPEARANCE_STORAGE_KEY)
  resetPromptLedger()
  delete window.aiNovelAPI
})

const mount = (node: ReactNode) => act(async () => root.render(node))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(candidate => candidate.textContent === name)!
const click = (name: string) => act(async () => button(name).click())
const choices = () => invoke.mock.calls.filter(([channel]) => channel === 'usage-stats:choose').map(([, enabled]) => enabled)

async function showNotice() {
  await useUsageStats.getState().ask()
  await mount(<UsageStatsNotice />)
}

describe('说明弹窗', () => {
  it('写明收什么、不收什么；两个按钮一样重，640 高放得下', async () => {
    await showNotice()
    expect(dialog()!.textContent).toContain('书童想知道哪些功能有用')
    expect(dialog()!.textContent).toContain('不发送作品内容、书名、提示词、文件路径和 API Key。随时可以在设置里关闭。')
    const [off, on] = [button('关闭统计'), button('知道了')]
    expect(off.className).toBe(on.className)
    expect(off.offsetWidth).toBe(on.offsetWidth)
    await click('查看会发送什么')
    expect(dialog()!.textContent).toContain('"usedReview": true')
    const { top, bottom } = dialog()!.getBoundingClientRect()
    expect(top).toBeGreaterThanOrEqual(0)
    expect(bottom).toBeLessThanOrEqual(640)
    expect(button('知道了').getBoundingClientRect().bottom).toBeLessThanOrEqual(640)
    expect(choices()).toEqual([])
  })

  it.each([['知道了', true], ['关闭统计', false]])('点「%s」存下选择并收起', async (name, enabled) => {
    await showNotice()
    await click(name)
    expect(choices()).toEqual([enabled])
    expect(dialog()).toBeNull()
  })

  it('Esc 收起但不算回答；点外面不收起', async () => {
    await showNotice()
    await act(async () => userEvent.click(document.body, { position: { x: 5, y: 5 }, force: true }))
    expect(dialog()).not.toBeNull()
    await act(async () => userEvent.keyboard('{Escape}'))
    expect(dialog()).toBeNull()
    expect(choices()).toEqual([])
  })

  it('正在保存时按 Esc 或读到旧状态都不打断，没存成照样看得到原因', async () => {
    let settle: (result: unknown) => void = () => undefined
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) =>
      channel === 'usage-stats:choose' ? new Promise(resolve => { settle = resolve }) : base(channel, ...args))
    await showNotice()
    await click('关闭统计')
    await act(async () => userEvent.keyboard('{Escape}'))
    await act(async () => useUsageStats.getState().load())
    expect(button('关闭统计').disabled).toBe(true)
    await act(async () => settle({ success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }))
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).not.toBe('')
  })

  it('没存成时留在弹窗里说明原因，可以再点', async () => {
    saved = { success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }
    await showNotice()
    await click('关闭统计')
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).not.toBe('')
    saved = { success: true }
    await click('关闭统计')
    expect(dialog()).toBeNull()
  })

  it.each<[string, UsageStatsView | undefined]>([
    ['已经开启', seen('on')], ['已经关闭', seen('off')], ['不可用', { state: 'unavailable' }], ['读不到', undefined],
  ])('%s时不弹', async (_case, current) => {
    view = current as UsageStatsView
    await showNotice()
    expect(dialog()).toBeNull()
  })
})

describe('不和别的提示叠在一起', () => {
  const dependencies: AppearanceBootstrapDependencies = {
    waitForMainReady: async () => ({ state: 'ready', globalGeneration: '迁移世代', migrationNotice: { globalGeneration: '迁移世代', legacySourceIgnored: true, preservedUnknownCount: 0 } }),
    acknowledgeReadback: async () => true,
  }
  const migration = () => document.querySelector('.startup-migration-notice')

  it('先问统计，答完才出迁移提示', async () => {
    const loadWorkspace = async () => ({ default: UsageStatsNotice })
    await mount(<RendererStartup dependencies={dependencies} loadWorkspace={loadWorkspace} />)
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    expect(migration()).toBeNull()
    await click('知道了')
    expect(migration()).not.toBeNull()
  })

  it('流程脊的 Star 与问卷等到答完再出，也不提前算作出现过', async () => {
    await page.viewport(1280, 900)
    const stages = [{ stage: 'manuscript', finalized: 3, total: 40, progress: { state: 'active', ratio: 0.1 } }] satisfies StageStatus[]
    const star = () => host.querySelector('.star-strip')
    await useUsageStats.getState().ask()
    await mount(<><SpinePrompt stages={stages} /><UsageStatsNotice /></>)
    expect(dialog()).not.toBeNull()
    expect(star()).toBeNull()
    await click('知道了')
    expect(star()).not.toBeNull()
  })
})

describe('设置里的开关', () => {
  const toggle = () => host.querySelector<HTMLInputElement>('[role="switch"]')!

  it('开关随选择变化，关掉就记关闭', async () => {
    view = seen('on')
    await mount(<UsageStatsRow />)
    expect(toggle().checked).toBe(true)
    await act(async () => toggle().click())
    expect(choices()).toEqual([false])
    expect(toggle().checked).toBe(false)
  })

  it('已经关闭但记录文件没删掉：开关显示关闭，并说明会自动再删', async () => {
    view = seen('on')
    saved = { success: false, failure: { code: 'USAGE_STATS_NOT_ERASED' } }
    await mount(<UsageStatsRow />)
    await act(async () => toggle().click())
    expect(toggle()).toMatchObject({ checked: false, disabled: false })
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('书童会自动再删')
    await click('查看内容')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('书童会自动再删')
  })

  it('停在这一页时报告发出去了，展开「查看内容」看到的是最新的', async () => {
    view = seen('on')
    await mount(<UsageStatsRow />)
    view = seen('on', { upcoming: [{ ...weekly, fields: { ...weekly.fields, week: '2026-W52' } }], lastSentAt: '2026-12-21T02:00:00.000Z' })
    await click('查看内容')
    expect(host.textContent).toContain('"week": "2026-W52"')
    expect(host.textContent).toContain('上次发送：')
  })

  it('「查看内容」显示下一份原文、上次发送时间和已发过的新用户进度', async () => {
    view = seen('on', { lastSentAt: '2026-12-14T02:00:00.000Z', sentNewcomerReports: [
      { kind: 'newcomer_step', fields: { appVersion: '1.5.6', platform: 'windows', step: 'first_draft' }, sentAt: '2026-12-14T02:00:00.000Z' } as never] })
    await mount(<UsageStatsRow />)
    await click('查看内容')
    const shown = host.querySelector('.usage-stats-contents')!.textContent!
    for (const [name, value] of [...Object.entries(weekly.fields), ['formatVersion', 1], ['kind', 'weekly'], ['id', weekly.id]]) {
      expect(shown).toContain(`${JSON.stringify(name)}: ${JSON.stringify(value)}`)
    }
    expect(shown).toContain('"step": "first_draft"')
    expect(shown).toContain('上次发送：')
    expect(shown).toContain('关闭统计会立刻删除本机已记的数')
    expect(shown).toContain('只接收，不能查看或下载')
  })

  it('停止收集后说明情况，开关不能再动', async () => {
    view = seen('stopped', { upcoming: [] })
    await mount(<UsageStatsRow />)
    expect(host.textContent).toContain('统计已经停止收集')
    await click('查看内容')
    expect(host.textContent).not.toContain('关闭统计会')
    expect(toggle()).toMatchObject({ checked: false, disabled: true })
  })

  it('不可用时没有这一行', async () => {
    view = { state: 'unavailable' }
    await mount(<UsageStatsRow />)
    expect(host.textContent).toBe('')
  })
})
