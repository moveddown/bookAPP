import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import type { InterfaceLocale } from '../../../i18n/types'
import type { ChapterRow, StageStatus } from '../../../stores/navigation/stage-progress'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { relaunch, resetPromptLedger } from '../../star-prompt/__tests__/ledger-fixture'
import AboutSection from '../settings/AboutSection'
import StageSpine from '../StageSpine'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const win = window as unknown as { aiNovelAPI?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; on: () => () => void } }
const originalLocale = useLocaleStore.getState()
const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>()
let opens: boolean
let root: Root | undefined
let host: HTMLDivElement | undefined

const stages = (finalized: number): StageStatus[] => [
  { stage: 'setup', missing: [], progress: { state: 'done' } },
  { stage: 'architecture', filled: 4, total: 4, progress: { state: 'done' } },
  { stage: 'blueprint', planned: 40, total: 40, progress: { state: 'done' } },
  { stage: 'manuscript', finalized, total: 40, progress: { state: 'active', ratio: finalized / 40 } },
]
const manuscriptOnly = (finalized: number): StageStatus[] => [
  { stage: 'setup', missing: ['coreOutline', 'genre', 'length', 'targetAudience'], progress: { state: 'active', ratio: 0 } },
  { stage: 'architecture', filled: 0, total: 4, progress: { state: 'todo' } },
  { stage: 'blueprint', planned: 0, total: 40, progress: { state: 'todo' } },
  ...stages(finalized).slice(-1),
]
const PATH = 'C:\\novels\\灯塔'
const writing = (chapter: number | null) => useWorkflowStore.setState({ activeRuns: chapter === null ? [] : [
  { id: 'run', projectPath: PATH, type: 'chapter_creation', status: 'running', resourceKeys: [`chapter:${chapter}`], steps: [], currentStepIndex: 0 } as never,
] })
const chapters = (finalized: number): ChapterRow[] => Array.from({ length: 40 }, (_, index) => ({
  number: index + 1, title: `第 ${index + 1} 章`, phase: index < finalized ? 'final' : 'todo', running: false, draft: null, hasFinal: index < finalized,
}))

async function show(finalized: number, { running = false, about = false, rows = chapters(finalized), chapter = 1, trash = 0, derive = stages } = {}) {
  writing(running ? finalized + 1 : null)
  if (!root) {
    host = document.createElement('div')
    host.className = 'paper-ink stage-shell'
    host.style.cssText = 'height: calc(100vh - 46px); width: 1024px; display: flex; flex-direction: row;'
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => root!.render(<>
    <StageSpine stages={derive(finalized)} chapters={rows} location={{ kind: 'stage', stage: 'manuscript', chapter }}
      onStage={() => undefined} onChapter={() => undefined} onResource={() => undefined} onSettings={() => undefined} trashCount={trash} onTrash={() => undefined} />
    {about && <AboutSection />}
  </>))
}
async function close() {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
}
const foot = () => host!.querySelector<HTMLElement>('.stage-spine-foot')!
const slot = () => [...foot().children].slice(0, -1).map(node => node.querySelector('p')?.textContent)
const click = (name: string, within: Element = foot()) => act(async () => [...within.querySelectorAll('button')]
  .find(button => button.textContent === name || button.getAttribute('aria-label') === name)!.click())
const interfaceLanguage = (locale: InterfaceLocale) => useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'zh-CN' ? 'zh-CN' : 'en-US' })

const Q10 = '写到第 10 章了。想听听你是怎么用书童的：2 分钟问卷'
const Q30 = '写到第 30 章了。想听听你是怎么用书童的：2 分钟问卷'
const STAR = '如果书童帮到了你，请在 GitHub 点个 Star，这对我们意义重大'

beforeEach(async () => {
  await page.viewport(1280, 900)
  resetPromptLedger()
  opens = true
  invoke.mockReset().mockImplementation(async channel => channel === 'update:get-state'
    ? { status: 'idle', currentVersion: '1.0.0', updateAction: 'download', isReminderDeferred: false }
    : { success: opens })
  win.aiNovelAPI = { invoke, on: () => () => undefined }
  interfaceLanguage('zh-CN')
  useProjectStore.setState({ currentProject: { path: PATH } as never })
})

afterEach(async () => {
  await close()
  delete win.aiNovelAPI
  useLocaleStore.setState(originalLocale, true)
  useProjectStore.setState({ currentProject: null })
  writing(null)
})

describe('左栏底部的 Star 条', () => {
  it('定稿满 3 章才出现，在「设置」上面，不抢焦点', async () => {
    await show(2)
    expect(slot()).toEqual([])
    await show(3)
    expect(slot()).toEqual([STAR])
    expect(foot().lastElementChild?.textContent).toBe('设置')
    expect(document.activeElement).toBe(document.body)
  })

  it('有章节正在生成时不显示，也不算出现过；生成完再显示', async () => {
    await show(3, { running: true })
    expect(slot()).toEqual([])
    expect(localStorage.getItem('pagekin:spinePrompt:star-ch3')).toBeNull()
    await show(3)
    expect(slot()).toEqual([STAR])
  })

  it('正在写的新章还没有存蓝图和草稿、左栏里没有它时，也不显示', async () => {
    await show(3, { running: true, rows: chapters(3).slice(0, 3) })
    expect(slot()).toEqual([])
    await act(async () => writing(null))
    expect(slot()).toEqual([STAR])
  })

  it('在 3 次不同的启动里出现过之后不再出现；同一次启动里重开只算一次', async () => {
    for (const launchId of ['一', '二', '三']) {
      relaunch({ launchId })
      await show(3)
      await close()
      await show(3)
      expect(slot(), `第${launchId}次启动`).toEqual([STAR])
      await close()
    }
    relaunch()
    await show(3)
    expect(slot()).toEqual([])
  })

  it('点「去点 Star」只发固定请求并结束；打不开时说明原因并保留', async () => {
    opens = false
    await show(3)
    await click('去点 Star')
    expect(foot().querySelector('[role="alert"]')?.textContent).toBe('无法打开书童的 GitHub 页面，请稍后重试。')
    opens = true
    await click('去点 Star')
    expect(invoke.mock.calls).toEqual([['official-homepage:open'], ['official-homepage:open']])
    expect(slot()).toEqual([])
    await close()
    relaunch()
    await show(3)
    expect(slot()).toEqual([])
  })

  it('在左栏或关于页任何一处点 ×，同时开着的两处一起更新', async () => {
    for (const where of ['.stage-spine-foot', '.stage-set-rows']) {
      resetPromptLedger()
      await show(3, { about: true })
      expect(host!.querySelectorAll('.star-strip')).toHaveLength(2)
      await click('关闭', host!.querySelector(where)!)
      expect(host!.querySelectorAll('.star-strip'), where).toHaveLength(0)
      expect(host!.querySelector('.stage-set-rows')!.textContent).toContain('在 GitHub 上支持书童')
      await close()
    }
  })

  it('打不开时原因占用那句话的位置，按钮和 × 都在，焦点不动；再点打开后照常结束', async () => {
    opens = false
    await show(3)
    const go = foot().querySelector<HTMLButtonElement>('.star-strip-go')!
    const sentence = foot().querySelector('.star-strip p')!
    go.focus()
    await click('去点 Star')
    expect(sentence.isConnected, '原因是新插入的节点，读屏才会播报').toBe(false)
    expect(slot()).toEqual(['无法打开书童的 GitHub 页面，请稍后重试。'])
    expect(foot().querySelector('.star-strip [role="alert"]')).not.toBeNull()
    expect([...foot().querySelectorAll('.star-strip button')].map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['去点 Star', '关闭'])
    expect(document.activeElement).toBe(go)
    opens = true
    await click('去点 Star')
    expect(slot()).toEqual([])
    expect(localStorage.getItem('pagekin:starPrompt:clicked')).toBe('1')
  })
})

describe('能显示提示的最矮窗口', () => {
  const statuses = [['阶段都有内容', stages], ['只导入原稿', manuscriptOnly]] as const
  const cases = statuses.flatMap(([status, derive]) => (['zh-CN', 'en-US', 'ja-JP'] as const)
    .flatMap(locale => [660, 672].map(height => [status, locale, height, derive] as const)))

  it.each(cases)('%s、%s、高 %i，有回收站：「设置」完整可见，打不开时也是', async (_, locale, height, derive) => {
    await page.viewport(1024, height)
    interfaceLanguage(locale)
    opens = false
    await show(3, { chapter: 20, trash: 2, derive })
    const inside = (node: Element, frame: Element) => {
      const [inner, outer] = [node.getBoundingClientRect(), frame.getBoundingClientRect()]
      return inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1 && inner.right <= outer.right
    }
    const check = async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const strip = foot().querySelector('.star-strip')!
      const settings = foot().lastElementChild!
      for (const node of strip.querySelectorAll('*')) expect(inside(node, strip)).toBe(true)
      expect(inside(strip, foot())).toBe(true)
      expect(inside(settings, host!)).toBe(true)
      expect(settings.getBoundingClientRect().top).toBeGreaterThanOrEqual(strip.getBoundingClientRect().bottom)
      if (derive === stages || locale !== 'ja-JP') expect(inside(host!.querySelector('.stage-chapter[aria-current="page"]')!, host!.querySelector('.stage-chapters')!)).toBe(true)
    }
    await check()
    await act(async () => foot().querySelector<HTMLButtonElement>('.star-strip-go')!.click())
    expect(foot().querySelector('[role="alert"]')).not.toBeNull()
    await check()
  })
})

describe('窗口很矮时', () => {
  it.each([512, 640, 659])('窗口高 %i 像素：不显示提示，也不算出现过，「设置」完整可见', async height => {
    await page.viewport(819, height)
    await show(3)
    expect(slot()).toEqual([])
    expect(localStorage.getItem('pagekin:spinePrompt:star-ch3')).toBeNull()
    expect(foot().lastElementChild!.getBoundingClientRect().bottom).toBeLessThanOrEqual(host!.getBoundingClientRect().bottom)
  })

  it('窗口拉高后提示出现', async () => {
    await page.viewport(819, 512)
    await show(3)
    expect(slot()).toEqual([])
    await act(async () => page.viewport(819, 660))
    await vi.waitFor(() => expect(slot()).toEqual([STAR]))
  })
})

describe('提示出现让章节列表变矮时', () => {
  const list = () => host!.querySelector<HTMLElement>('.stage-chapters')!
  const currentInView = () => {
    const row = list().querySelector('[aria-current="page"]')!.getBoundingClientRect()
    const view = list().getBoundingClientRect()
    return row.top >= view.top - 1 && row.bottom <= view.bottom + 1
  }
  const finishWriting = async () => {
    const before = list().clientHeight
    await act(async () => writing(null))
    expect(slot()).toEqual([STAR])
    expect(list().clientHeight).toBeLessThan(before)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }

  it('当前章原来在列表底部可见，提示出现后仍可见，焦点不动', async () => {
    await page.viewport(1024, 760)
    await show(3, { running: true, chapter: 20 })
    expect(currentInView()).toBe(true)
    await finishWriting()
    expect(currentInView()).toBe(true)
    expect(document.activeElement).toBe(document.body)
  })

  it.each([['上面', 0], ['下面', 600]])('作者已经把列表滚到当前章%s时，位置不变', async (_, top) => {
    await page.viewport(1024, 760)
    await show(3, { running: true, chapter: 20 })
    list().scrollTop = top
    expect(currentInView()).toBe(false)
    const position = list().scrollTop
    await finishWriting()
    expect(list().scrollTop).toBe(position)
  })
})

describe('连续点击', () => {
  it.each([
    ['左栏去点 Star', '去点 Star', '.stage-spine-foot', 'official-homepage:open', 3],
    ['左栏问卷', '2 分钟问卷', '.stage-spine-foot', 'user-survey:open', 10],
    ['关于页问卷', '去填问卷', '.stage-set-rows', 'user-survey:open', 2],
  ] as const)('%s：上一次还没打开时再点不重复打开；打不开后能再点', async (_, name, where, channel, finalized) => {
    if (finalized === 10) localStorage.setItem('pagekin:spinePrompt:star-ch3', '{"done":true}')
    relaunch()
    await show(finalized, { about: true })
    const opened = () => invoke.mock.calls.filter(([called]) => called === channel).length
    let finish!: (result: { success: boolean }) => void
    invoke.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await click(name, host!.querySelector(where)!)
    await click(name, host!.querySelector(where)!)
    expect(opened()).toBe(1)
    await act(async () => finish({ success: false }))
    await click(name, host!.querySelector(where)!)
    expect(opened()).toBe(2)
    await act(async () => finish({ success: false }))
  })

  it.each([
    ['Star', 'official-homepage:open', 3, '.star-strip-go', '.star-strip-go'],
    ['问卷', 'user-survey:open', 10, '.survey-prompt-link', '.stage-set-row button'],
  ] as const)('%s：关于页还没打开时点左栏，只打开一次，结果两处都收到', async (_, channel, finalized, spineButton, aboutButton) => {
    if (finalized === 10) localStorage.setItem('pagekin:spinePrompt:star-ch3', '{"done":true}')
    relaunch()
    await show(finalized, { about: true })
    const opened = () => invoke.mock.calls.filter(([called]) => called === channel).length
    const press = (selector: string) => act(async () => host!.querySelector<HTMLButtonElement>(selector)!.click())
    const pressBoth = async () => {
      await press(`.stage-set-rows ${aboutButton}`)
      await press(`.stage-spine-foot ${spineButton}`)
    }
    let finish!: (result: { success: boolean }) => void
    invoke.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await pressBoth()
    expect(opened()).toBe(1)
    await act(async () => finish({ success: false }))
    expect(foot().querySelector('[role="alert"]')).not.toBeNull()
    expect(host!.querySelector('.stage-set-rows [role="alert"]')).not.toBeNull()
    await pressBoth()
    expect(opened()).toBe(2)
    await act(async () => finish({ success: true }))
    expect(slot()).toEqual([])
    await close()
    relaunch()
    await show(finalized)
    expect(slot()).toEqual([])
  })
})

describe('左栏底部的问卷', () => {
  const store = (id: string) => localStorage.setItem(`pagekin:spinePrompt:${id}`, '{"done":true}')
  async function nextLaunch(finalized: number) {
    await close()
    relaunch()
    await show(finalized)
  }

  it('一条结束后本次启动不再出别的，下次启动才出下一条', async () => {
    await show(30)
    expect(slot()).toEqual([STAR])
    await click('关闭')
    expect(slot()).toEqual([])
    await nextLaunch(30)
    expect(slot()).toEqual([Q10])
    await click('关闭')
    expect(slot()).toEqual([])
    await nextLaunch(30)
    expect(slot()).toEqual([Q30])
    await click('关闭')
    await nextLaunch(30)
    expect(slot()).toEqual([])
  })

  it.each([
    ['没有动它', async () => undefined, [STAR]], ['点过 ×', () => click('关闭'), []], ['点过去点 Star', () => click('去点 Star'), []],
  ])('应用没退出、只是重开窗口：%s时，不多算一次，也不出下一条', async (_, interact, expected) => {
    relaunch({ launchId: '同一次' })
    await show(10)
    await interact()
    const stored = localStorage.getItem('pagekin:spinePrompt:star-ch3')
    await close()
    relaunch({ launchId: '同一次' })
    await show(10)
    expect(slot()).toEqual(expected)
    expect(localStorage.getItem('pagekin:spinePrompt:star-ch3')).toBe(stored)
  })

  it('左栏出着 Star 条时在关于页关掉，问卷也等到下次启动', async () => {
    await show(10, { about: true })
    expect(slot()).toEqual([STAR])
    await click('关闭', host!.querySelector('.stage-set-rows')!)
    expect(slot()).toEqual([])
    await nextLaunch(10)
    expect(slot()).toEqual([Q10])
  })

  it('点问卷链接只发固定请求；满 30 章也不再问', async () => {
    store('star-ch3')
    relaunch()
    await show(10)
    await click('2 分钟问卷')
    expect(invoke.mock.calls).toEqual([['user-survey:open']])
    expect(slot()).toEqual([])
    await nextLaunch(30)
    expect(slot()).toEqual([])
  })

  it('在关于页打开过问卷，满 30 章那条不再出现', async () => {
    store('star-ch3')
    store('survey-ch10')
    relaunch()
    await show(3, { about: true })
    await click('去填问卷', host!.querySelector('.stage-set-rows')!)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'user-survey:open')).toEqual([['user-survey:open']])
    await nextLaunch(30)
    expect(slot()).toEqual([])
  })

  it('问卷打不开时说明原因并保留，能再点', async () => {
    store('star-ch3')
    relaunch()
    opens = false
    await show(10)
    await click('2 分钟问卷')
    expect(foot().querySelector('[role="alert"]')?.textContent).toBe('无法打开问卷，请稍后重试。')
    expect(slot()).toEqual([Q10])
    expect(localStorage.getItem('pagekin:survey:opened')).toBeNull()
    opens = true
    await click('2 分钟问卷')
    expect(slot()).toEqual([])
  })

  it('有章节正在生成时不显示', async () => {
    store('star-ch3')
    relaunch()
    await show(10, { running: true })
    expect(slot()).toEqual([])
    expect(localStorage.getItem('pagekin:spinePrompt:survey-ch10')).toBeNull()
  })

  it.each(['en-US', 'ja-JP'] as const)('%s 界面左栏和关于页都没有问卷入口', async locale => {
    interfaceLanguage(locale)
    store('star-ch3')
    relaunch()
    await show(30, { about: true })
    expect(slot()).toEqual([])
    expect(host!.querySelectorAll('.stage-set-rows > .stage-set-row')).toHaveLength(0)
  })
})

describe('Star 条的星', () => {
  const starAnimation = (within: string) => {
    const { animationName, animationDuration } = getComputedStyle(host!.querySelector(`${within} .star-strip-star`)!)
    return animationName === 'none' ? 'none' : `${animationName} ${animationDuration}`
  }
  const reduceMotion = (value: string) => cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
  afterEach(() => reduceMotion(''))

  it('关于页的星 6 秒转一圈，左栏的不转；开了「减少动态效果」都不转', async () => {
    await reduceMotion('no-preference')
    await show(3, { about: true })
    expect(starAnimation('.stage-set-rows')).toBe('star-strip-spin 6s')
    expect(starAnimation('.stage-spine-foot')).toBe('none')
    await reduceMotion('reduce')
    expect(starAnimation('.stage-set-rows')).toBe('none')
  })
})
