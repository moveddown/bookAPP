import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cdp, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import StageWorkspace from '../StageWorkspace'
import { withReducedMotion } from '../../ui/__tests__/reduced-motion'
import { resizeViewport } from '../../ui/__tests__/viewport'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session = { projectId: '灯塔', projectPath: 'C:/novels/lighthouse', leaseId: '本次打开' }
const restores = [useProjectStore, useStageStore, useLocaleStore, useLayoutStore, useEditorStore]
  .map(store => { const state = (store as StoreApi<unknown>).getState(); return () => (store as StoreApi<unknown>).setState(state, true) })

const page = (id: string, dirty = false): EditorTab => ({ id, name: `${id}页`, type: 'outline', projectKey: session.projectPath, content: id, dirty })
const four = () => ['甲', '乙', '丙', '丁'].map(id => page(id))

let root: Root | undefined
let host: HTMLDivElement | undefined
let held: { x: number; y: number } | null = null

beforeEach(async () => {
  await resizeViewport(1280, 800)
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke: vi.fn(async () => { throw new Error('不应读写') }), on: () => () => {} } })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, name: '灯塔', novelConfig: {} } as unknown as ProjectData })
  setActiveProjectSessionContext(session)
  useLocaleStore.setState({ locale: 'zh-CN' })
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width: 1280px; height: 800px; display: flex'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (held) await release()
  await act(async () => root?.unmount())
  host?.remove()
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  vi.restoreAllMocks()
})

async function render(tabs: EditorTab[], active: string) {
  useEditorStore.setState({ tabs, activeTabId: active })
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
  await document.fonts.load(getComputedStyle(strip()).font, '页')
}

const strip = () => document.querySelector<HTMLElement>('.stage-tabs')!
const labels = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
const order = () => labels().map(label => label.textContent!.replace('页', '')).join('')
const label = (id: string) => labels().find(candidate => candidate.textContent === `${id}页` || candidate.textContent === id)!
const box = (id: string) => label(id).parentElement!.getBoundingClientRect()
const selected = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent
const closeButton = (id: string) => document.querySelector<HTMLElement>(`[aria-label^="关闭「${id}页」"]`)!
const middle = (element: Element) => {
  const rect = element.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

const toPage = (x: number, y: number) => {
  const frame = window.frameElement!.getBoundingClientRect()
  const scale = frame.width / innerWidth
  return { x: frame.left + x * scale, y: frame.top + y * scale }
}
async function mouse(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number, button: 'left' | 'right' = 'left', buttons = type === 'mouseReleased' ? 0 : button === 'left' ? 1 : 2) {
  await act(async () => {
    await cdp().send('Input.dispatchMouseEvent', {
      type, ...toPage(x, y), button, clickCount: 1, buttons,
    })
  })
}
async function tap(element: Element) {
  const { x, y } = middle(element)
  await act(async () => {
    await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [toPage(x, y)] })
    await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  })
}
async function press(element: Element, button: 'left' | 'right' = 'left') {
  const { x, y } = middle(element)
  await mouse('mousePressed', x, y, button)
  held = { x, y }
}
async function moveTo(x: number, button: 'left' | 'right' = 'left') {
  const from = held!
  for (let step = 1; step <= 6; step++) await mouse('mouseMoved', from.x + (x - from.x) * step / 6, from.y, button)
  held = { x, y: from.y }
}
async function release(button: 'left' | 'right' = 'left') {
  const at = held!
  held = null
  await mouse('mouseReleased', at.x, at.y, button)
}
async function dragOnto(id: string, target: string) {
  await press(label(id))
  await moveTo(middle(label(target)).x)
}
const settled = () => expect.poll(() => strip().getAnimations({ subtree: true }).length).toBe(0)
const atHome = async (ids: string) => {
  await settled()
  const gap = box(ids[1]).left - box(ids[0]).right
  for (let index = 1; index < ids.length; index++) expect(box(ids[index]).left - box(ids[index - 1]).right, `${ids[index]} 紧挨着 ${ids[index - 1]}`).toBeCloseTo(gap, 0)
  expect(gap).toBeCloseTo(2, 0)
}

describe('拖动标签调整顺序', () => {
  it('被拖的标签跟着指针走，相邻标签当场让位，松手后落在新位置；向右、向左都成立', async () => {
    await render(four(), '甲')
    const before = Object.fromEntries(['甲', '乙', '丙', '丁'].map(id => [id, box(id)]))
    await press(label('甲'))
    const start = held!.x
    await moveTo(middle(label('丙')).x)
    expect(box('甲').left - before.甲.left, '跟着指针走了同样的距离').toBeCloseTo(held!.x - start, 0)
    expect(box('甲').top, '只水平移动').toBeCloseTo(before.甲.top, 0)
    expect(order(), '松手前不改顺序').toBe('甲乙丙丁')
    await settled()
    for (const id of ['乙', '丙']) expect(before[id].left - box(id).left, `${id}让出一个甲的宽度`).toBeCloseTo(before.甲.width + 2, 0)
    expect(box('丁').left, '没越过的不动').toBeCloseTo(before.丁.left, 0)

    await moveTo(1270)
    expect(box('甲').right, '不离开标签条').toBeLessThanOrEqual(before.丁.right + 1)
    await moveTo(middle(label('丙')).x + before.甲.width)
    await release()
    expect(order()).toBe('乙丙甲丁')
    await atHome('乙丙甲丁')

    await press(label('丁'))
    await moveTo(0)
    expect(box('丁').left, '不离开标签条左端').toBeCloseTo(before.甲.left, 0)
    await release()
    expect(order()).toBe('丁乙丙甲')
    await atHome('丁乙丙甲')
  })

  it('按下没激活的标签就切过去，拖完仍是它；只点不拖或只抖一下是切换，不换位置', async () => {
    await render(four(), '甲')
    await press(label('丙'))
    expect(selected()).toBe('丙页')
    await moveTo(box('甲').left)
    await release()
    expect(order()).toBe('丙甲乙丁')
    expect(selected()).toBe('丙页')

    await settled()
    await press(label('乙'))
    const home = box('乙').left
    await moveTo(held!.x + 3)
    expect(box('乙').left, '阈值内不跟着动').toBeCloseTo(home, 0)
    await release()
    expect(order()).toBe('丙甲乙丁')
    expect(selected()).toBe('乙页')
  })

  it('拖动中断之后才松手，不会再当成点了一下被拖的标签', async () => {
    await render(four(), '甲')
    await dragOnto('甲', '丙')
    await act(async () => useEditorStore.getState().openFile(page('戊')))
    expect(selected()).toBe('戊页')
    await release()
    expect(selected()).toBe('戊页')

    await act(async () => userEvent.click(label('甲')))
    expect(selected(), '下一次点击照常切换').toBe('甲页')
  })

  it('鼠标按下就已经切换，松手不再切一次；触摸点一下、读屏和键盘触发的点击照样切换', async () => {
    await render(four(), '甲')
    await press(label('乙'))
    expect(selected()).toBe('乙页')
    await act(async () => useEditorStore.getState().openFile(page('戊')))
    await release()
    expect(selected()).toBe('戊页')

    await tap(label('丙'))
    await expect.poll(selected).toBe('丙页')
    await act(async () => label('丁').click())
    expect(selected()).toBe('丁页')
    label('甲').focus()
    await act(async () => userEvent.keyboard('{Enter}'))
    expect(selected()).toBe('甲页')
  })

  it('拖动中手指点了别的标签，鼠标的拖动不受影响，落位的仍是鼠标拖的那个', async () => {
    await render(four(), '甲')
    await dragOnto('甲', '丙')
    await settled()
    await tap(label('丁'))
    expect(order()).toBe('甲乙丙丁')
    await release()
    expect(order()).toBe('乙丙甲丁')
  })

  it('拖动中别的标签成了激活标签，拖着的标签经过它时仍叠在上面', async () => {
    await render(four(), '甲')
    await dragOnto('甲', '丙')
    await settled()
    await tap(label('丁'))
    expect(selected()).toBe('丁页')
    await moveTo(held!.x + box('丁').left + 12 - box('甲').right)
    const overlap = box('甲').right - 6
    expect(overlap).toBeGreaterThan(box('丁').left)
    expect(document.elementFromPoint(overlap, held!.y)?.closest('.stage-tab')).toBe(label('甲').parentElement)
  })

  it('左右键同时按着，放开左键就落位，之后移动、放开右键都不再换位置', async () => {
    await render(four(), '甲')
    await dragOnto('甲', '丙')
    await settled()
    const { x, y } = held!
    await mouse('mousePressed', x, y, 'right', 3)
    await mouse('mouseReleased', x, y, 'left', 2)
    expect(order()).toBe('乙丙甲丁')
    await mouse('mouseMoved', 1000, y, 'right', 2)
    await mouse('mouseReleased', 1000, y, 'right', 0)
    held = null
    expect(order()).toBe('乙丙甲丁')
    await atHome('乙丙甲丁')
  })

  it('关闭按钮上按下不开始拖动，点它仍是关闭；右键也不拖', async () => {
    await render(four(), '甲')
    const home = box('甲').left
    await press(closeButton('甲'))
    await moveTo(middle(label('丙')).x)
    expect(box('甲').left).toBeCloseTo(home, 0)
    await release()
    expect(order()).toBe('甲乙丙丁')

    await press(label('甲'), 'right')
    await moveTo(middle(label('丙')).x, 'right')
    expect(box('甲').left).toBeCloseTo(home, 0)
    await release('right')
    expect(order()).toBe('甲乙丙丁')

    await dragOnto('甲', '丙')
    await release()
    expect(order(), '同样的距离按在名字上就换位置').not.toBe('甲乙丙丁')

    await press(closeButton('甲'))
    await release()
    expect(order()).toBe('乙丙丁')
  })

  describe('标签多到要横向滚动', () => {
    const many = Array.from({ length: 24 }, (_, index) => page(`第${index + 1}`))
    const ids = many.map(tab => tab.id)
    const rightEdge = () => strip().getBoundingClientRect().right - 4
    const leftEdge = () => strip().getBoundingClientRect().left + 4

    beforeEach(() => { host!.style.width = '640px' })

    it('拖到边缘停住就自动滚动，一次能从一端拖到另一端', async () => {
      await render(many, '第1')
      expect(strip().scrollWidth).toBeGreaterThan(strip().clientWidth * 2)
      await press(label('第1'))
      await moveTo(rightEdge())
      await expect.poll(() => strip().scrollWidth - strip().clientWidth - strip().scrollLeft, { timeout: 8000 }).toBeLessThanOrEqual(1)
      expect(box('第1').right, '滚动时被拖的标签仍在标签条里').toBeLessThanOrEqual(strip().getBoundingClientRect().right + 1)
      await release()
      expect(order()).toBe([...ids.slice(1), '第1'].join(''))

      await settled()
      await press(label('第1'))
      await moveTo(leftEdge())
      await expect.poll(() => strip().scrollLeft, { timeout: 8000 }).toBe(0)
      await release()
      expect(order()).toBe(ids.join(''))
    })

    it('左右两端被裁掉大半的标签轻拖一下：抓着的地方不离开指针，松手顺序不变', async () => {
      const wide = many.map(tab => ({ ...tab, name: `${tab.name}${'雾钟与灯塔的来信'.repeat(3)}` }))
      const tabBox = (index: number) => labels()[index].parentElement!.getBoundingClientRect()
      const names = () => labels().map(node => node.textContent)
      await render(wide, '第1')
      const before = names()
      for (const side of ['left', 'right'] as const) {
        const bounds = strip().getBoundingClientRect()
        strip().scrollLeft += side === 'left' ? tabBox(6).right - bounds.left - 70 : tabBox(9).left - bounds.right + 40
        const index = side === 'left' ? 6 : 9
        const start = side === 'left' ? bounds.left + 20 : bounds.right - 20
        const y = middle(labels()[index]).y
        await mouse('mousePressed', start, y)
        held = { x: start, y }
        expect(tabBox(index).width).toBeGreaterThan(200)
        const home = tabBox(index).left
        await moveTo(start + (side === 'left' ? 6 : -6))
        expect(Math.abs(tabBox(index).left - home), side).toBeLessThan(8)
        await release()
        expect(names(), side).toEqual(before)
        await settled()
      }
    })

    it('从右缘附近按下，往左拖时不滚动；折回右缘，没越过按下的地方也滚动', async () => {
      await render(many, '第1')
      const right = strip().getBoundingClientRect().right
      const id = ids.find(candidate => box(candidate).left < right - 8 && box(candidate).right > right - 8)!
      strip().scrollLeft += box(id).left + 30 - right
      const scrolled = strip().scrollLeft
      const y = middle(label(id)).y
      await mouse('mousePressed', right - 8, y)
      held = { x: right - 8, y }
      await moveTo(right - 22)
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(strip().scrollLeft).toBe(scrolled)
      await moveTo(right - 12)
      await expect.poll(() => strip().scrollLeft).toBeGreaterThan(scrolled + 100)
    })

    it('拖动中滚轮滚动标签条，指针没动也一直抓着标签，松手落在指针所在的位置', async () => {
      await render(many, '第1')
      await press(label('第2'))
      await moveTo(held!.x + 40)
      const { x, y } = held!
      const grabbed = box('第2').left
      await act(async () => {
        await cdp().send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...toPage(x, y), deltaX: 400, deltaY: 0, buttons: 1 })
      })
      await expect.poll(() => strip().scrollLeft).toBeGreaterThan(300)
      await expect.poll(() => Math.abs(box('第2').left - grabbed)).toBeLessThan(2)
      await release()
      expect(labels().findIndex(node => node.textContent === '第2页')).toBeGreaterThan(3)
      await settled()
      expect(Math.abs(box('第2').left - grabbed), '落在松手的地方附近').toBeLessThan(box('第2').width)
    })

    it('按下后、拖动开始前标签条滚动了，开始拖动时标签仍在指针下面', async () => {
      await render(many, '第1')
      await press(label('第2'))
      const { x, y } = held!
      const grabbed = box('第2').left
      await act(async () => {
        await cdp().send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...toPage(x, y), deltaX: 400, deltaY: 0, buttons: 1 })
      })
      await expect.poll(() => strip().scrollLeft).toBeGreaterThan(300)
      await moveTo(x + 10)
      expect(Math.abs(box('第2').left - grabbed - 10)).toBeLessThan(2)
    })

    it('拖动中后台改了标签名、宽度变了，抓着的标签仍在指针下面', async () => {
      await render(many, '第3')
      await press(label('第3'))
      await moveTo(held!.x + 10)
      const grabbed = box('第3').left
      await act(async () => useEditorStore.getState().openFile({ ...many[0], name: '第1章改过的很长的名字' }))
      await expect.poll(() => Math.abs(box('第3').left - grabbed)).toBeLessThan(2)
    })

    it('按下只露出一半的标签不滚动标签条，能直接拖；只点它就滚进来', async () => {
      await render(many, '第1')
      const right = () => strip().getBoundingClientRect().right
      const half = ids.find(id => box(id).left < right() && box(id).right > right())!
      strip().scrollLeft += box(half).left + 36 - right()
      const scrolled = strip().scrollLeft
      const at = { x: right() - 8, y: middle(label(half)).y }
      await mouse('mousePressed', at.x, at.y)
      held = at
      expect(selected()).toBe(`${half}页`)
      expect(strip().scrollLeft, '按着的时候标签不从指针下面跑开').toBe(scrolled)
      await moveTo(box(ids[1]).left)
      await release()
      expect(ids.indexOf(half), '原先不在前三位').toBeGreaterThan(3)
      expect(labels().findIndex(node => node.textContent === `${half}页`)).toBeLessThan(3)

      await settled()
      const next = ids.find(id => id !== half && box(id).left < right() && box(id).right > right() + 1)!
      await mouse('mousePressed', box(next).left + 8, at.y)
      await mouse('mouseReleased', box(next).left + 8, at.y)
      expect(selected()).toBe(`${next}页`)
      expect(box(next).right).toBeLessThanOrEqual(right() + 1)
    })
  })

  describe('拖动中断', () => {
    const makesRoom = async (home: number) => expect.poll(() => box('乙').left).toBeLessThan(home - 10)

    it('按 Esc 回到原位，这次 Esc 不再交给别处；没在拖时 Esc 照常', async () => {
      await render(four(), '甲')
      const home = box('乙').left
      const escapes = vi.fn()
      window.addEventListener('keydown', escapes)
      try {
        await dragOnto('甲', '丙')
        await makesRoom(home)
        await act(async () => userEvent.keyboard('{Escape}'))
        expect(escapes).not.toHaveBeenCalled()
        await atHome('甲乙丙丁')
        await moveTo(middle(label('丁')).x)
        await atHome('甲乙丙丁')
        await release()
        expect(order()).toBe('甲乙丙丁')
        await act(async () => userEvent.keyboard('{Escape}'))
        expect(escapes).toHaveBeenCalledOnce()
      } finally {
        window.removeEventListener('keydown', escapes)
      }
    })

    it('指针被系统取消时回到原位', async () => {
      await render(four(), '甲')
      const home = box('乙').left
      await dragOnto('甲', '丙')
      await makesRoom(home)
      await act(async () => { label('甲').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse' })) })
      await atHome('甲乙丙丁')
      await release()
      expect(order()).toBe('甲乙丙丁')
    })

    it('后台打开或关掉了标签就取消；只是内容同步、存好了，拖动继续', async () => {
      await render(four(), '甲')
      const home = box('乙').left
      await dragOnto('甲', '丙')
      await makesRoom(home)
      await act(async () => useEditorStore.getState().openFile(page('戊')))
      await atHome('甲乙丙丁戊')
      await release()
      expect(order()).toBe('甲乙丙丁戊')

      await dragOnto('甲', '丙')
      await makesRoom(home)
      await act(async () => useEditorStore.getState().closeTab('丁'))
      await atHome('甲乙丙戊')
      await release()
      expect(order()).toBe('甲乙丙戊')

      await dragOnto('甲', '丙')
      await makesRoom(home)
      await act(async () => {
        useEditorStore.getState().syncTabContent('乙', '后台写进来的正文')
        useEditorStore.getState().markTabSaved('甲')
      })
      await release()
      expect(order()).not.toBe('甲乙丙戊')
    })

    it('拖动中换了作品、标签全清掉，之后再打开的标签照常能拖', async () => {
      await render(four(), '甲')
      await dragOnto('甲', '丙')
      await act(async () => useEditorStore.getState().clearTabs())
      expect(labels()).toHaveLength(0)
      const escapes = vi.fn()
      window.addEventListener('keydown', escapes, { once: true })
      await act(async () => userEvent.keyboard('{Escape}'))
      expect(escapes, '标签条没了，Esc 不再归拖动').toHaveBeenCalledOnce()
      await release()
      await act(async () => useEditorStore.setState({ tabs: four(), activeTabId: '甲' }))
      await atHome('甲乙丙丁')
      await press(label('甲'))
      await moveTo(1270)
      await release()
      expect(order()).toBe('乙丙丁甲')
    })
  })

  it('键盘切过标签之后用鼠标按别的标签，焦点落在按下的标签上，不出键盘焦点环', async () => {
    await render(four().map((tab, index) => ({ ...tab, id: `tab-${index}` })), 'tab-0')
    await act(async () => userEvent.keyboard('{Tab}'))
    expect(document.activeElement).toBe(label('甲'))
    await act(async () => userEvent.keyboard('{ArrowRight}'))
    expect(label('乙').matches(':focus-visible')).toBe(true)
    await press(label('丁'))
    expect(document.activeElement).toBe(label('丁'))
    expect(label('丁').matches(':focus-visible')).toBe(false)
    await release()
    expect(label('丁').matches(':focus-visible')).toBe(false)
    await act(async () => userEvent.keyboard('{ArrowLeft}'))
    expect(selected()).toBe('丙页')
  })

  describe('正在填写时按下别的标签', () => {
    const chapter = {
      chapterNumber: 1, title: '旧港', role: '发展', purpose: '', keyEvents: '', characters: ['林岚'],
      suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
    }
    const replies: Record<string, unknown> = {
      'db:blueprint-get-all': [chapter],
      'db:draft-authority-sequence': { status: 'continuous', lastChapterNumber: 0, nextChapterNumber: 1, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) },
    }
    const form = (id: string, type: EditorTab['type']): EditorTab => ({ id, name: id, type, projectKey: session.projectPath })
    const peopleInput = () => document.querySelector<HTMLInputElement>('.stage-bp-person-input')!
    const people = () => [...document.querySelectorAll('.stage-bp-person')].map(person => person.textContent)
    const totalChapters = () => document.querySelector<HTMLInputElement>('input[aria-label="总章数"]')!
    const fillIn = async (input: HTMLInputElement, keys: string) => {
      await press(input)
      await release()
      expect(document.activeElement).toBe(input)
      await act(async () => userEvent.keyboard(keys))
    }
    const openBlueprint = async () => {
      await render([form('蓝图', 'chapter-card'), page('甲'), page('乙')], '蓝图')
      await expect.poll(peopleInput).toBeTruthy()
    }

    beforeEach(() => {
      vi.mocked(window.aiNovelAPI!.invoke).mockImplementation(async channel => {
        if (channel in replies) return replies[channel]
        throw new Error(`没有准备 ${channel}`)
      })
      useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, novelConfig: { totalChapters: 24, wordsPerChapter: 3000 } } as ProjectData }))
    })

    it('出场人物里打了名字没按回车就点别的标签，回来时名字已经加上', async () => {
      await openBlueprint()
      await fillIn(peopleInput(), '守塔人')
      expect(peopleInput().value).toBe('守塔人')
      await press(label('甲'))
      expect(selected()).toBe('甲页')
      expect(label('甲').matches(':focus-visible'), '鼠标按下不出键盘焦点环').toBe(false)
      await release()
      expect(label('甲').matches(':focus-visible')).toBe(false)

      await act(async () => userEvent.click(label('蓝图')))
      await expect.poll(people).toEqual(['林岚', '守塔人'])
    })

    it('打了名字没按回车就拖别的标签，名字加上，标签照常换位置', async () => {
      await openBlueprint()
      await fillIn(peopleInput(), '守塔人')
      await dragOnto('乙', '蓝图')
      await release()
      expect(order()).toBe('乙蓝图甲')
      expect(selected()).toBe('乙页')

      await settled()
      await act(async () => userEvent.click(label('蓝图')))
      await expect.poll(people).toEqual(['林岚', '守塔人'])
    })

    it('总章数清空后点别的标签，回来时是默认值', async () => {
      await render([form('设定', 'config'), page('甲')], '设定')
      await expect.poll(totalChapters, { timeout: 10_000 }).toBeTruthy()
      await fillIn(totalChapters(), '{selectall}{Delete}')
      expect(totalChapters().value).toBe('')
      await press(label('甲'))
      await release()
      expect(selected()).toBe('甲页')

      await act(async () => userEvent.click(label('设定')))
      await expect.poll(() => totalChapters()?.value).toBe('100')
    })
  })

  it('Ctrl+Shift+PageUp、PageDown 把焦点所在的标签移一位，到头不动，焦点跟着它', async () => {
    await render(four().map((tab, index) => ({ ...tab, id: `tab-${index}` })), 'tab-1')
    const step = (key: 'PageUp' | 'PageDown') => act(async () => userEvent.keyboard(`{Control>}{Shift>}{${key}}{/Shift}{/Control}`))
    label('乙').focus()
    for (const [key, expected] of [
      ['PageDown', '甲丙乙丁'], ['PageDown', '甲丙丁乙'], ['PageDown', '甲丙丁乙'],
      ['PageUp', '甲丙乙丁'], ['PageUp', '甲乙丙丁'], ['PageUp', '乙甲丙丁'], ['PageUp', '乙甲丙丁'],
    ] as const) {
      await step(key)
      expect(order()).toBe(expected)
      expect(document.activeElement).toBe(label('乙'))
    }
    expect(strip().getAnimations({ subtree: true }), '键盘移动不做动画').toHaveLength(0)
    await act(async () => userEvent.keyboard('{ArrowRight}'))
    expect(selected()).toBe('甲页')
    await act(async () => userEvent.keyboard('{End}'))
    expect(selected()).toBe('丁页')
    await act(async () => userEvent.keyboard('{Delete}'))
    expect(order()).toBe('乙甲丙')
  })

  it('标签菜单与「关闭右侧标签」按新顺序；没保存的修改跟着标签走', async () => {
    await render([page('甲', true), page('乙'), page('丙'), page('丁')], '乙')
    await press(label('甲'))
    await moveTo(1270)
    await release()
    expect(useEditorStore.getState().tabs.at(-1)).toMatchObject({ id: '甲', dirty: true, content: '甲' })
    expect(closeButton('甲').getAttribute('aria-label')).toContain('有未保存的修改')

    await act(async () => userEvent.click(label('丙')))
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="标签操作"]')!.click())
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.slice(0, 4).map(item => item.textContent)).toEqual(['乙页', '丙页（当前）', '丁页', '甲页'])
    await act(async () => items.find(item => item.textContent === '关闭右侧标签')!.click())
    expect(order(), '右边没修改的关掉，有修改的留着等确认').toBe('乙丙甲')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('有 1 个标签有未保存的修改')
  })

  it('让位和归位有过渡；系统开了减少动态效果时直接到位', async () => {
    let moved: string[] = []
    const swap = async () => {
      await press(label('甲'))
      const { x, y } = held!
      const past = middle(label('丙')).x
      await mouse('mouseMoved', x + 20, y)
      await mouse('mouseMoved', past, y)
      held = { x: past, y }
    }
    await render(four(), '甲')
    strip().addEventListener('transitionrun', event => {
      const tab = event.target as HTMLElement
      if (tab.parentElement === strip() && event.propertyName === 'transform') moved.push(tab.textContent!.replace('页', ''))
    })
    await swap()
    await expect.poll(() => moved, { message: '让位' }).toEqual(expect.arrayContaining(['乙', '丙']))
    await settled()
    moved = []
    await release()
    await expect.poll(() => moved, { message: '归位' }).toContain('甲')
    await settled()

    await withReducedMotion(async () => {
      await act(async () => useEditorStore.setState({ tabs: four() }))
      await settled()
      moved = []
      const home = box('乙').left
      await swap()
      expect(box('乙').left).toBeLessThan(home - 10)
      await release()
      expect(order()).not.toBe('甲乙丙丁')
      await atHome(order())
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      expect(moved).toEqual([])
    })
  })
})
