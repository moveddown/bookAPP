import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { openProjectFolder } from '../../settings/unsaved-settings'
import StageShell from '../StageShell'

vi.mock('../../../services/project-service', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/project-service')>(),
  onProjectOpening: vi.fn(),
  onProjectOpened: vi.fn(async () => undefined),
  onProjectClosed: vi.fn(async () => undefined),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const HARBOR = 'C:\\novels\\harbor'
const LIGHTHOUSE = 'C:\\novels\\lighthouse'
const SKILL_URL = 'https://github.com/owner/skill'
const book = (id: string, path: string, sessionLease: string) =>
  ({ id, path, sessionLease, name: id, novelConfig: { genre: '悬疑', coreOutline: '雾钟每晚提前一刻响起。' } }) as unknown as ProjectData

let root: Root | undefined
let host: HTMLDivElement | undefined
let finishOpen: () => void
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

const settingsNav = () => host!.querySelector('nav[aria-label="设置分组"]')
const skillUrl = () => host!.querySelector<HTMLInputElement>('input[aria-label="GitHub Skill 地址"]')
const settingsPage = () => host!.querySelector('.stage-settings')
const guidance = () => host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充创作指导"]')
const DRAFT = '全局默认的写作指导'
const discardDialog = () =>[...document.querySelectorAll('[role="dialog"]')].find(dialog => dialog.querySelector('h2')?.textContent === '放弃未保存的修改？')

async function typeSkillUrl() {
  await act(async () => navigate({ kind: 'settings', section: 'skills' }))
  await vi.waitFor(() => expect(skillUrl()).toBeTruthy())
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(skillUrl(), SKILL_URL)
    skillUrl()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function openSlowly(target: string): Promise<boolean> {
  return useProjectStore.getState().openProject(target)
}

async function finishOpening(opening: Promise<boolean>) {
  await act(async () => {
    finishOpen()
    await opening
  })
}

beforeEach(async () => {
  const opened = new Promise<void>(resolve => { finishOpen = resolve })
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'config:get') return {}
    if (channel === 'writing-stats:read') return { today: '2026-12-10', recent: [] }
    if (channel === 'project:open') {
      const [target, requestToken] = args as [string, string]
      await opened
      return { success: true, project: book('harbor', target, 'harbor-lease'), requestToken, activeProjectPath: target, databaseRestored: true, dbReady: true }
    }
    return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [], defaultModelId: null })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useStageStore.setState({ sheet: null, focus: false, palette: null, work: null })
  useProjectStore.setState({ currentProject: null, recentProjects: [], loading: false })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false, settingsSection: 'llm' })
  host = document.createElement('div')
  host.style.cssText = 'width: 1280px; height: 800px; display: flex;'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  vi.restoreAllMocks()
})

describe('打开作品途中作者点开了设置', () => {
  it('从书房打开：打开完成后设置页还在，没保存的输入也在', async () => {
    const opening = openSlowly(HARBOR)
    await typeSkillUrl()

    await finishOpening(opening)

    expect(useProjectStore.getState().currentProject?.path).toBe(HARBOR)
    expect(settingsNav()).toBeTruthy()
    expect(skillUrl()?.value).toBe(SKILL_URL)
    expect(settingsNav()?.textContent).toContain('返回作品')
    expect(discardDialog()).toBeUndefined()
  })

  it('已开着一部、回书房再打开另一部：打开完成后设置页还在，没保存的输入也在，返回时回到新打开的作品', async () => {
    await act(async () => {
      setActiveProjectSessionContext({ projectId: 'lighthouse', projectPath: LIGHTHOUSE, leaseId: 'lighthouse-lease' })
      useProjectStore.setState({ currentProject: book('lighthouse', LIGHTHOUSE, 'lighthouse-lease') })
      useLayoutStore.setState({ sidebarView: 'home' })
    })
    const opening = openSlowly(HARBOR)
    await typeSkillUrl()

    await finishOpening(opening)

    expect(useProjectStore.getState().currentProject?.path).toBe(HARBOR)
    expect(settingsNav()).toBeTruthy()
    expect(skillUrl()?.value).toBe(SKILL_URL)
    expect(useLayoutStore.getState().sidebarView).toBe('project')
    expect(discardDialog()).toBeUndefined()
  })

  it.each([['还没打开作品', false], ['已开着另一部', true]])('%s时进提示词模板：打开途中模板锁住并显示正在打开作品，打开完成后能改', async (_, otherOpen) => {
    if (otherOpen) await act(async () => {
      setActiveProjectSessionContext({ projectId: 'lighthouse', projectPath: LIGHTHOUSE, leaseId: 'lighthouse-lease' })
      useProjectStore.setState({ currentProject: book('lighthouse', LIGHTHOUSE, 'lighthouse-lease') })
      useLayoutStore.setState({ sidebarView: 'home' })
    })
    const opening = openSlowly(HARBOR)
    await act(async () => navigate({ kind: 'settings', section: 'prompts' }))
    const firstTemplate = () => host!.querySelector<HTMLButtonElement>('.stage-settings button.w-full')
    await vi.waitFor(() => expect(firstTemplate()).toBeTruthy())

    expect(firstTemplate()!.matches(':disabled')).toBe(true)
    expect(settingsPage()?.textContent).toContain('正在打开作品…')

    await finishOpening(opening)

    expect(firstTemplate()!.matches(':disabled')).toBe(false)
    expect(settingsPage()?.textContent).not.toContain('正在打开作品…')
    await act(async () => firstTemplate()!.click())
    await vi.waitFor(() => expect(guidance()?.matches(':disabled')).toBe(false))
  })

  it('进 Skills：打开途中阶段绑定锁住，安装地址照常能填', async () => {
    await act(async () => {
      setActiveProjectSessionContext({ projectId: 'lighthouse', projectPath: LIGHTHOUSE, leaseId: 'lighthouse-lease' })
      useProjectStore.setState({ currentProject: book('lighthouse', LIGHTHOUSE, 'lighthouse-lease') })
      useLayoutStore.setState({ sidebarView: 'home' })
    })
    const opening = openSlowly(HARBOR)
    await typeSkillUrl()
    const binding = () => host!.querySelector<HTMLSelectElement>('section[aria-labelledby="writing-skill-bindings-title"] select')

    expect(skillUrl()!.matches(':disabled')).toBe(false)
    expect(binding()!.matches(':disabled')).toBe(true)
    expect(settingsPage()?.textContent).toContain('正在打开作品…')

    await finishOpening(opening)

    expect(skillUrl()?.value).toBe(SKILL_URL)
    expect(binding()!.matches(':disabled')).toBe(false)
  })

  it('进项目备份：打开途中按钮锁住，打开完成后能点', async () => {
    const opening = openSlowly(HARBOR)
    await act(async () => navigate({ kind: 'settings', section: 'backup' }))
    const restore = () => [...settingsPage()!.querySelectorAll('button')].find(button => button.textContent?.includes('从本地存档恢复副本'))
    await vi.waitFor(() => expect(restore()).toBeTruthy())

    expect(restore()!.matches(':disabled')).toBe(true)
    expect(settingsPage()?.textContent).toContain('正在打开作品…')

    await finishOpening(opening)

    await vi.waitFor(() => expect(restore()?.matches(':disabled')).toBe(false))
  })
})

describe('还没打开作品时改了提示词模板没保存，作者去打开作品', () => {
  async function typeGlobalGuidance() {
    await act(async () => navigate({ kind: 'settings', section: 'prompts' }))
    const firstTemplate = await vi.waitFor(() => {
      const header = host!.querySelector<HTMLButtonElement>('.stage-settings button.w-full')
      expect(header).toBeTruthy()
      return header!
    })
    await act(async () => firstTemplate.click())
    await vi.waitFor(() => expect(guidance()).toBeTruthy())
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(guidance(), DRAFT)
      guidance()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const choose = (label: string) => act(async () => [...discardDialog()!.querySelectorAll('button')].find(button => button.textContent === label)!.click())
  const calls = (channel: string) => invoke.mock.calls.filter(([called]) => called === channel)

  it('直接打开（书架、书房按钮、导入副本、新建后打开）：先问放弃，选继续编辑就不打开，草稿还在', async () => {
    await typeGlobalGuidance()

    let opening!: Promise<boolean>
    await act(async () => { opening = useProjectStore.getState().openProject(HARBOR) })
    await vi.waitFor(() => expect(discardDialog()).toBeTruthy())
    expect(calls('project:open')).toEqual([])

    await choose('继续编辑')
    expect(await opening).toBe(false)
    expect(calls('project:open')).toEqual([])
    expect(guidance()?.value).toBe(DRAFT)
  })

  it('直接打开：选放弃修改才打开', async () => {
    await typeGlobalGuidance()

    let opening!: Promise<boolean>
    await act(async () => { opening = useProjectStore.getState().openProject(HARBOR) })
    await vi.waitFor(() => expect(discardDialog()).toBeTruthy())
    await choose('放弃修改')
    await vi.waitFor(() => expect(calls('project:open')).toHaveLength(1))
    await finishOpening(opening)

    expect(useProjectStore.getState().currentProject?.path).toBe(HARBOR)
  })

  it('选文件夹打开（Ctrl+O、命令面板、作品菜单）：先问放弃，选继续编辑就不弹选文件夹', async () => {
    await typeGlobalGuidance()

    await act(async () => openProjectFolder())
    expect(discardDialog()).toBeTruthy()

    await choose('继续编辑')
    expect(calls('dialog:select-folder')).toEqual([])
    expect(guidance()?.value).toBe(DRAFT)
  })
})

describe('作品被停用（打开失败等）时设置页开着', () => {
  it('设置页留在书房上，没保存的输入还在', async () => {
    await act(async () => {
      setActiveProjectSessionContext({ projectId: 'lighthouse', projectPath: LIGHTHOUSE, leaseId: 'lighthouse-lease' })
      useProjectStore.setState({ currentProject: book('lighthouse', LIGHTHOUSE, 'lighthouse-lease') })
    })
    await typeSkillUrl()

    await act(async () => useProjectStore.setState({ currentProject: null }))

    expect(settingsNav()?.textContent).toContain('返回书房')
    expect(skillUrl()?.value).toBe(SKILL_URL)
  })
})

describe('作者自己从设置页走开', () => {
  it('作品里点流程脊去某一步：有没保存的输入先问放弃，选放弃才收起', async () => {
    await act(async () => {
      setActiveProjectSessionContext({ projectId: 'lighthouse', projectPath: LIGHTHOUSE, leaseId: 'lighthouse-lease' })
      useProjectStore.setState({ currentProject: book('lighthouse', LIGHTHOUSE, 'lighthouse-lease') })
    })
    await typeSkillUrl()

    await act(async () => navigate({ kind: 'stage', stage: 'setup' }))
    expect(discardDialog()).toBeTruthy()
    expect(settingsNav()).toBeTruthy()

    await act(async () => [...discardDialog()!.querySelectorAll('button')].find(button => button.textContent === '放弃修改')!.click())
    expect(settingsNav()).toBeNull()
    expect(useEditorStore.getState().tabs.map(tab => tab.type)).toEqual(['config'])
  })
})
