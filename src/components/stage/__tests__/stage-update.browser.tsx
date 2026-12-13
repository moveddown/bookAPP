import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { UpdateState } from '../../../services/update-presentation'
import { useEditorStore } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useWorkflowStore, type WorkflowStatus } from '../../../stores/workflow-store'
import { usePromptLedger } from '../../star-prompt/prompt-ledger'
import { resetPromptLedger } from '../../star-prompt/__tests__/ledger-fixture'
import { LibraryUpdateCard, UpdateSettings } from '../StageUpdate'
import AboutSection from '../settings/AboutSection'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Api = { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void }
const win = window as unknown as { aiNovelAPI?: Api }

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [snapshot(useEditorStore), snapshot(useWorkflowStore), snapshot(useLocaleStore)]
const DOWNLOADED: UpdateState = { status: 'downloaded', currentVersion: '1.2.2', availableVersion: '1.2.3', updateAction: 'download', isReminderDeferred: false }
const AVAILABLE: UpdateState = { ...DOWNLOADED, status: 'available' }

let root: Root | undefined
let host: HTMLDivElement | undefined
let state: UpdateState
let homepageFails: boolean
let surveyFails: boolean
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

async function mount(node: ReactNode = <LibraryUpdateCard />) {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => candidate.textContent === name || candidate.getAttribute('aria-label') === name)
const menuItem = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === name)
const dialogTitle = () => document.querySelector('[role="dialog"] h2')?.textContent ?? null
const calls = (channel: string) => invoke.mock.calls.filter(([called]) => called === channel)
const dirtyTab = () => useEditorStore.setState({ tabs: [{ id: 'config', name: '设定', type: 'config', projectKey: 'p', dirty: true }] } as never)
const activeRun = (status: WorkflowStatus) => useWorkflowStore.setState({ activeRuns: [{ id: `run-${status}`, status }] as never })

async function click(element: HTMLElement | undefined) {
  expect(element, '要点击的元素存在').toBeTruthy()
  await act(async () => element!.click())
}

beforeEach(() => {
  resetPromptLedger()
  state = DOWNLOADED
  homepageFails = false
  surveyFails = false
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'update:get-state') return state
    if (channel === 'update:quit-and-install' || channel === 'update:download' || channel === 'update:open-release') return { success: true, state }
    if (channel === 'update:defer-reminder') return { success: true, state: { ...state, isReminderDeferred: true } }
    if (channel === 'user-survey:open') return surveyFails ? { success: false, failure: { code: 'USER_SURVEY_OPEN_FAILED' } } : { success: true }
    if (channel === 'official-homepage:open') return homepageFails ? { success: false, failure: { code: 'OFFICIAL_HOMEPAGE_OPEN_FAILED' } } : { success: true }
    return undefined
  })
  win.aiNovelAPI = { invoke, on: () => () => undefined }
  useEditorStore.setState({ tabs: [], draftLedgers: {} } as never)
  useWorkflowStore.setState({ activeRuns: [] })
  useLocaleStore.setState({ locale: 'zh-CN' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  delete win.aiNovelAPI
  for (const restore of restores) restore()
})

describe('书房的更新提示', () => {
  it('有未保存修改时拦下重启，「返回保存」不安装', async () => {
    dirtyTab()
    await mount()
    await click(button('立即重启更新'))
    expect(dialogTitle()).toBe('请先处理未保存的修改')
    await click(button('返回保存'))
    expect(dialogTitle()).toBeNull()
    expect(invoke).not.toHaveBeenCalledWith('update:quit-and-install')
  })

  it('放弃修改并重启：先丢掉未保存的修改，再安装', async () => {
    dirtyTab()
    await mount()
    await click(button('立即重启更新'))
    await click(button('放弃修改并重启更新'))
    await vi.waitFor(() => expect(calls('update:quit-and-install')).toHaveLength(1))
    expect(useEditorStore.getState().tabs.some(tab => tab.dirty)).toBe(false)
  })

  it.each(['running', 'paused', 'waiting', 'completed', 'failed'] as const)('有 %s 的创作任务时只能返回处理任务，不先问未保存修改', async status => {
    dirtyTab()
    activeRun(status)
    await mount()
    await click(button('立即重启更新'))
    expect(dialogTitle()).toBe('创作任务尚未结束，暂不能更新')
    expect(document.body.textContent).toContain('结果可能还没写完整')
    await click(button('知道了，返回处理任务'))
    expect(invoke).not.toHaveBeenCalledWith('update:quit-and-install')
  })

  it('放弃修改的确认开着时开始了任务：确认放弃后再查一次，拦下安装', async () => {
    dirtyTab()
    await mount()
    await click(button('立即重启更新'))
    expect(dialogTitle()).toBe('请先处理未保存的修改')
    activeRun('running')
    await click(button('放弃修改并重启更新'))
    expect(dialogTitle()).toBe('创作任务尚未结束，暂不能更新')
    expect(invoke).not.toHaveBeenCalledWith('update:quit-and-install')
  })

  it('没有未保存修改与任务时直接重启安装；主操作不用强调色按钮', async () => {
    await mount()
    expect(host!.querySelector('.pi-btn--primary')).toBeNull()
    await click(button('立即重启更新'))
    expect(invoke).toHaveBeenCalledWith('update:quit-and-install')
  })

  it.each([[7, '7 天后提醒'], [30, '30 天后提醒']] as const)('已下载的更新：「稍后提醒」里选 %i 天，只延后提醒，不重新检查，卡片收起', async (days, label) => {
    await mount()
    await click(button('稍后提醒'))
    await click(menuItem(label))
    await vi.waitFor(() => expect(calls('update:defer-reminder')).toEqual([['update:defer-reminder', days]]))
    expect(calls('update:check')).toHaveLength(0)
    expect(host!.querySelector('.stage-update')).toBeNull()
  })

  it('Windows 上的新版本：点「下载更新」才下载，不安装', async () => {
    state = AVAILABLE
    await mount()
    await click(button('下载更新'))
    await vi.waitFor(() => expect(calls('update:download')).toHaveLength(1))
    expect(calls('update:quit-and-install')).toHaveLength(0)
  })

  it('macOS 上的新版本：打开固定的下载页，不在应用里下载', async () => {
    state = { ...AVAILABLE, updateAction: 'open-release' }
    await mount()
    expect(button('下载更新')).toBeUndefined()
    await click(button('打开下载页'))
    await vi.waitFor(() => expect(calls('update:open-release')).toHaveLength(1))
    expect(calls('update:download')).toHaveLength(0)
  })

  it('英文界面：下载失败按原因说明，给出重试', async () => {
    state = AVAILABLE
    useLocaleStore.setState({ locale: 'en-US' })
    invoke.mockImplementation(async (channel: string) => channel === 'update:get-state' ? state
      : { success: false, state, failure: { code: 'DOWNLOAD_FAILED', note: { key: 'error.updateNetwork' } }, retryable: true })
    await mount()
    await click(button('Download update'))
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"] .stage-update-text')?.textContent)
      .toBe('Could not reach the update service. Check your network connection and try again.'))
    expect(button('Retry download')).toBeTruthy()
  })

  it('延后提醒的请求被拒时用固定说明，不给重试', async () => {
    state = AVAILABLE
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'update:get-state') return state
      throw new Error("Error invoking remote method 'update:defer-reminder': Error: IPC_HANDLER_FAILED")
    })
    await mount()
    await click(button('稍后提醒'))
    await click(menuItem('7 天后提醒'))
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"] .stage-update-text')?.textContent).toBe('当前没有可延后的更新提醒。'))
    expect(host!.querySelector('[role="alert"] button')).toBeNull()
  })
})

describe('设置里的关于与更新', () => {
  const strip = () => host!.querySelector<HTMLElement>('.star-strip')
  const rowTitles = () => [...host!.querySelectorAll('.stage-set-row-title')].map(node => node.textContent)

  it('Star 条在介绍和检查更新之间；点「去点 Star」只发不带参数的固定请求，横条保留', async () => {
    await mount(<AboutSection />)
    expect(host!.querySelector('.stage-set-about-text')!.nextElementSibling).toBe(strip())
    expect(rowTitles()).not.toContain('在 GitHub 上支持书童')
    expect(rowTitles().at(-1)).toBe('检查更新')
    await click(button('去点 Star'))
    expect(calls('official-homepage:open')).toEqual([['official-homepage:open']])
    expect(localStorage.getItem('pagekin:starPrompt:clicked')).toBe('1')
    expect(strip()).not.toBeNull()
    expect(host!.querySelector('[role="alert"]')).toBeNull()
  })

  it('点 × 后同一位置换回「在 GitHub 上支持书童」行，它照样能打开 GitHub，打不开时说明原因', async () => {
    await mount(<AboutSection />)
    await click(button('关闭'))
    expect(strip()).toBeNull()
    expect(host!.querySelector('.stage-set-about-text')!.nextElementSibling?.querySelector('.stage-set-row-title')?.textContent).toBe('在 GitHub 上支持书童')
    await click(button('去 GitHub 点 Star'))
    expect(calls('official-homepage:open')).toEqual([['official-homepage:open']])
    expect(host!.querySelector('[role="alert"]')).toBeNull()
    homepageFails = true
    await click(button('去 GitHub 点 Star'))
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe('无法打开书童的 GitHub 页面，请稍后重试。')
  })

  it.each([
    ['en-US', 'If Pagekin has helped you, please star us on GitHub — it means a lot to us', 'Star on GitHub', 'Close', 'Unable to open Pagekin on GitHub. Please try again later.'],
    ['ja-JP', '書童がお役に立てたなら、GitHub でスターをお願いします。私たちにとって大きな励みになります', 'GitHub でスター', '閉じる', 'GitHubの書童のページを開けませんでした。しばらくしてからもう一度お試しください。'],
  ] as const)('%s 界面：文案、按钮、关闭名称和打不开的说明都用界面语言', async (locale, sentence, go, close, error) => {
    useLocaleStore.setState({ interfaceLocale: locale, locale: 'en-US' })
    homepageFails = true
    await mount(<AboutSection />)
    expect(strip()!.querySelector('.star-strip-text')!.textContent).toBe(sentence)
    expect(button(close)).toBeTruthy()
    await click(button(go))
    expect(strip()!.querySelector('[role="alert"]')?.textContent).toBe(error)
    expect(localStorage.getItem('pagekin:starPrompt:clicked')).toBeNull()
  })

  it('问卷行常驻在 Star 条和检查更新之间，没有关闭按钮；打不开时说明原因', async () => {
    await mount(<AboutSection />)
    expect(rowTitles()).toEqual(['说说你怎么用书童', '检查更新'])
    const row = host!.querySelector<HTMLElement>('.stage-set-row')!
    expect(row.previousElementSibling).toBe(strip())
    expect(row.textContent).toContain('13 道题，大约 2 分钟，在腾讯问卷里填。')
    expect([...row.querySelectorAll('button')].map(node => node.textContent)).toEqual(['去填问卷'])
    surveyFails = true
    await click(button('去填问卷'))
    expect(row.querySelector('[role="alert"]')?.textContent).toBe('无法打开问卷，请稍后重试。')
    surveyFails = false
    await click(button('去填问卷'))
    expect(calls('user-survey:open')).toEqual([['user-survey:open'], ['user-survey:open']])
    expect(localStorage.getItem('pagekin:survey:opened')).toBe('1')
    expect(rowTitles()).toEqual(['说说你怎么用书童', '检查更新'])
  })

  it('更新已下载待重启时不再提供检查更新', async () => {
    await mount(<UpdateSettings />)
    await vi.waitFor(() => expect(button('立即重启更新')).toBeTruthy())
    expect(button('检查更新')?.disabled).toBe(true)
  })

  it('英文界面：GitHub 入口用英文，打不开时给出英文错误', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    homepageFails = true
    usePromptLedger.getState().dismissStar()
    await mount(<AboutSection />)
    await click(button('Star on GitHub'))
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('Unable to open Pagekin on GitHub. Please try again later.'))
  })

  it('日文界面：GitHub 入口打不开时给出日文错误', async () => {
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    homepageFails = true
    usePromptLedger.getState().dismissStar()
    await mount(<AboutSection />)
    await click(button('GitHubでStarする'))
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('GitHubの書童のページを開けませんでした。しばらくしてからもう一度お試しください。'))
  })
})
