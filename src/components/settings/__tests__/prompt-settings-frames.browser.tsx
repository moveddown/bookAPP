import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'

import { BUILTIN_PROMPTS } from '../../../services/prompt-templates'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import PromptSettings from '../PromptSettings'
import { leaveSettings, settleSettingsLeave, useSettingsLeave } from '../unsaved-settings'

const KEY = 'generate_global_config'
const ROW = '全文配置生成'
const builtin = BUILTIN_PROMPTS.find(template => template.key === KEY)!
const globalOverrides = [
  { ...builtin, writingLanguage: 'zh-CN' as const, taskGuidance: '全局指导' },
  { ...builtin, writingLanguage: 'en-US' as const, taskGuidance: 'English guidance' },
]

let root: Root | undefined
let container: HTMLDivElement | undefined

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: globalOverrides, diagnostics: [] }
    if (channel === 'prompt:save-global' || channel === 'prompt:delete-global') return { success: true }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: null })
})

afterEach(() => {
  root?.unmount()
  container?.remove()
})

function rowButton(): HTMLButtonElement | undefined {
  return [...(container?.querySelectorAll('button') ?? [])].find(button => button.textContent?.includes(ROW))
}

function frame(): string {
  const row = rowButton()
  if (!row) return 'no-row'
  const badge = row.querySelector('span.rounded-full')?.textContent ?? 'no-badge'
  const guidance = (container?.querySelector('textarea[aria-label="补充创作指导"]') as HTMLTextAreaElement | null)?.value
  return guidance === undefined ? badge : `${badge}|${guidance}`
}

async function paintedFrames(action: () => unknown, until: (frames: string[]) => boolean): Promise<string[]> {
  const frames: string[] = []
  let running = true
  const tick = () => {
    if (!running) return
    frames.push(frame())
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  await action()
  await vi.waitFor(() => expect(until(frames)).toBe(true))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  running = false
  return frames
}

function mount() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<PromptSettings />)
}

it('设置页重开、保存与切换写作语言时，每一帧都不闪空也不闪旧内容', async () => {
  mount()
  await expect.element(page.getByText('全局', { exact: true })).toBeVisible()
  root!.unmount()
  container!.remove()

  const reopened = await paintedFrames(mount, frames => frames.includes('全局'))
  expect(reopened.filter(value => value !== 'no-row')).toEqual(reopened.filter(value => value !== 'no-row').map(() => '全局'))

  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('全局指导')
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('改过的指导')
  const saved = await paintedFrames(
    () => page.getByRole('button', { name: '保存到全局' }).click(),
    frames => frames.length > 10,
  )
  expect(new Set(saved)).toEqual(new Set(['全局|改过的指导']))

  const reset = await paintedFrames(
    () => page.getByRole('button', { name: '恢复默认' }).click(),
    frames => frames.at(-1) === '内置|',
  )
  expect(reset.every(value => value === '全局|改过的指导' || value === '内置|')).toBe(true)

  const switched = await paintedFrames(
    () => page.getByRole('combobox', { name: '编辑的写作语言' }).selectOptions('en-US'),
    frames => frames.at(-1) === '全局|English guidance',
  )
  expect(switched.every(value => value === '内置|' || value === '全局|English guidance')).toBe(true)
})

it('换项目时只显示新项目的覆盖，旧项目迟到的读取结果不会出现', async () => {
  let releaseA!: () => void
  const aListed = new Promise<void>(done => { releaseA = done })
  const projectFile = (root: string, guidance: string) => ({
    name: `${KEY}.zh-CN.json`,
    path: `${root}/.ai-novel/prompts/${KEY}.zh-CN.json`,
    isDir: false,
    content: JSON.stringify({ ...builtin, writingLanguage: 'zh-CN', taskGuidance: guidance }),
  })
  const files = { 'C:/novels/a': projectFile('C:/novels/a', '项目A指导'), 'C:/novels/b': projectFile('C:/novels/b', '项目B指导') }
  const invoke = vi.fn(async (channel: string, target: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    const file = Object.entries(files).find(([root]) => target.startsWith(root))?.[1]
    if (!file) throw new Error(`Unexpected IPC call: ${channel} ${target}`)
    if (channel === 'fs:check-exists') return true
    if (channel === 'fs:list-dir') {
      if (file === files['C:/novels/a']) await aListed
      return [file]
    }
    if (channel === 'fs:read-file') return { success: true, content: file.content }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  const open = (id: string) => useProjectStore.setState({
    currentProject: { id, name: id, path: `C:/novels/${id}`, sessionLease: `lease-${id}`, novelConfig: {} } as never,
  })

  open('a')
  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  const aRead = () => invoke.mock.calls.some(([channel, target]) => channel === 'fs:read-file' && target.startsWith('C:/novels/a'))
  const frames = await paintedFrames(async () => {
    open('b')
    await vi.waitFor(() => expect(frame()).toBe('项目|项目B指导'))
    releaseA()
    await vi.waitFor(() => expect(aRead()).toBe(true))
  }, seen => seen.at(-1) === '项目|项目B指导')
  expect(frame()).toBe('项目|项目B指导')
  expect(frames.filter(value => value.includes('项目A指导'))).toEqual([])
})


it('恢复默认只删掉项目覆盖、全局删除失败时（用前面用例没动过的英文覆盖），条目显示仍生效的全局覆盖，失败提示留着', async () => {
  const root = 'C:/novels/c'
  const projectPath = `${root}/.ai-novel/prompts/${KEY}.en-US.json`
  let projectContent = JSON.stringify({ ...builtin, writingLanguage: 'en-US', taskGuidance: '项目指导' })
  const invoke = vi.fn(async (channel: string, target: string, content?: string) => {
    if (channel === 'prompt:load-global') return { templates: globalOverrides, diagnostics: [] }
    if (channel === 'prompt:delete-global') return { success: false }
    if (channel === 'fs:check-exists') return target.endsWith('/prompts') || (target === projectPath && projectContent !== '')
    if (channel === 'fs:list-dir') return [{ name: `${KEY}.en-US.json`, path: projectPath, isDir: false }]
    if (channel === 'fs:read-file') return { success: true, content: projectContent }
    if (channel === 'fs:write-file') {
      projectContent = content ?? ''
      return { success: true }
    }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  useProjectStore.setState({ currentProject: { id: 'c', name: 'c', path: root, sessionLease: 'lease-c', novelConfig: { writingLanguage: 'en-US' } } as never })

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await vi.waitFor(() => expect(frame()).toBe('项目|项目指导'))
  await page.getByRole('button', { name: '恢复默认' }).click()

  await vi.waitFor(() => expect(frame()).toBe('全局|English guidance'))
  await expect.element(page.getByText('恢复默认失败')).toBeVisible()
})

it('有项目覆盖时保存到全局，编辑框回到仍生效的项目覆盖', async () => {
  const root = 'C:/novels/d'
  const projectPath = `${root}/.ai-novel/prompts/${KEY}.zh-CN.json`
  const invoke = vi.fn(async (channel: string, target: string) => {
    if (channel === 'prompt:load-global') return { templates: globalOverrides, diagnostics: [] }
    if (channel === 'prompt:save-global') return { success: true }
    if (channel === 'fs:check-exists') return true
    if (channel === 'fs:list-dir') return [{ name: `${KEY}.zh-CN.json`, path: projectPath, isDir: false }]
    if (channel === 'fs:read-file' && target === projectPath) return { success: true, content: JSON.stringify({ ...builtin, writingLanguage: 'zh-CN', taskGuidance: '项目指导' }) }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  useProjectStore.setState({ currentProject: { id: 'd', name: 'd', path: root, sessionLease: 'lease-d', novelConfig: {} } as never })

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await vi.waitFor(() => expect(frame()).toBe('项目|项目指导'))
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('只存到全局的指导')
  await page.getByRole('button', { name: '保存到全局' }).click()

  await expect.element(page.getByText('已保存到全局配置')).toBeVisible()
  await vi.waitFor(() => expect(frame()).toBe('项目|项目指导'))
})

it('一条保存未完成时去改另一条，保存完成后另一条的草稿不被清掉', async () => {
  let releaseSave!: () => void
  const saved = new Promise<void>(done => { releaseSave = done })
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'prompt:save-global') {
      await saved
      return { success: true }
    }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('A 的指导')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('B 的草稿')
  releaseSave()

  await new Promise(done => setTimeout(done, 300))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('B 的草稿')
})

it('另一条先保存过，本条保存未完成时回去改另一条，保存完成后另一条的草稿不被清掉', async () => {
  let releaseSave!: () => void
  const held = new Promise<void>(done => { releaseSave = done })
  let saves = 0
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'prompt:save-global') {
      saves += 1
      if (saves === 2) await held
      return { success: true }
    }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }

  mount()
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('B 存过的指导')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await expect.element(page.getByText('已保存到全局配置')).toBeVisible()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('A 的第二份指导')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('B 的新草稿')
  releaseSave()

  await vi.waitFor(() => expect(saves).toBe(2))
  await new Promise(done => setTimeout(done, 300))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('B 的新草稿')
})

it('保存后三秒内恢复默认失败，失败提示不被保存的定时清除提前抹掉', async () => {
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: globalOverrides, diagnostics: [] }
    if (channel === 'prompt:save-global') return { success: true }
    if (channel === 'prompt:delete-global') return { success: false }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }

  mount()
  await page.getByRole('combobox', { name: '编辑的写作语言' }).selectOptions('en-US')
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('先存一次')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await expect.element(page.getByText('已保存到全局配置')).toBeVisible()
  const savedAt = performance.now()
  await new Promise(done => setTimeout(done, 1000))
  await page.getByRole('button', { name: '恢复默认' }).click()
  await expect.element(page.getByText('恢复默认失败')).toBeVisible()
  await new Promise(done => setTimeout(done, Math.max(0, savedAt + 3300 - performance.now())))
  await expect.element(page.getByText('恢复默认失败')).toBeVisible()
})

it('本条保存途中继续输入，保存完成后后输入的字仍在、仍算未保存', async () => {
  let releaseSave!: () => void
  const held = new Promise<void>(done => { releaseSave = done })
  let saveFinished = false
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'prompt:save-global') {
      await held
      saveFinished = true
      return { success: true }
    }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('先存的指导')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('先存的指导，后补的字')
  releaseSave()

  await vi.waitFor(() => expect(saveFinished).toBe(true))
  await new Promise(done => setTimeout(done, 300))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('先存的指导，后补的字')
  const left = vi.fn()
  leaveSettings(left)
  expect(left).not.toHaveBeenCalled()
  expect(useSettingsLeave.getState().pending).not.toBeNull()
  settleSettingsLeave(false)
})

it('收起再展开、或改着去改另一条再切回来，草稿都还在，并且仍算未保存', async () => {
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('收起前的草稿')
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).not.toBeInTheDocument()
  const left = vi.fn()
  leaveSettings(left)
  expect(left).not.toHaveBeenCalled()
  expect(useSettingsLeave.getState().pending).not.toBeNull()
  settleSettingsLeave(false)

  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('收起前的草稿')
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('另一条的草稿')
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('收起前的草稿')
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('另一条的草稿')
})

it('两条的保存都在列表刷新前完成，两条的草稿都清掉，编辑框回到仍生效的内容', async () => {
  const root = 'C:/novels/e'
  const projectPath = `${root}/.ai-novel/prompts/${KEY}.zh-CN.json`
  const releases: Array<() => void> = []
  const invoke = vi.fn(async (channel: string, target: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'prompt:save-global') {
      await new Promise<void>(done => releases.push(done))
      return { success: true }
    }
    if (channel === 'fs:check-exists') return true
    if (channel === 'fs:list-dir') return [{ name: `${KEY}.zh-CN.json`, path: projectPath, isDir: false }]
    if (channel === 'fs:read-file' && target === projectPath) return { success: true, content: JSON.stringify({ ...builtin, writingLanguage: 'zh-CN', taskGuidance: '项目E指导' }) }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  useProjectStore.setState({ currentProject: { id: 'e', name: 'e', path: root, sessionLease: 'lease-e', novelConfig: {} } as never })

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await vi.waitFor(() => expect(frame()).toBe('项目|项目E指导'))
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('只存到全局的A')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await page.getByRole('button', { name: /^故事前提/ }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('B 的全局指导E')
  await page.getByRole('button', { name: '保存到全局' }).click()
  await vi.waitFor(() => expect(releases.length).toBe(2))
  for (const release of releases) release()

  await new Promise(done => setTimeout(done, 300))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('项目E指导')
  const left = vi.fn()
  leaveSettings(left)
  expect(left).toHaveBeenCalledTimes(1)
})

it('有草稿时切换写作语言先要确认；放弃后草稿不带到另一种语言，切回来也不复现', async () => {
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  const draftShown = () => frame().endsWith('|只属于中文的草稿')
  const language = page.getByRole('combobox', { name: '编辑的写作语言' })

  mount()
  await page.getByRole('button', { name: new RegExp(ROW) }).click()
  await page.getByRole('textbox', { name: '补充创作指导' }).fill('只属于中文的草稿')
  await language.selectOptions('en-US')
  expect(useSettingsLeave.getState().pending).not.toBeNull()
  settleSettingsLeave(false)
  await expect.element(language).toHaveValue('zh-CN')
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('只属于中文的草稿')

  await language.selectOptions('en-US')
  settleSettingsLeave(true)
  await expect.element(language).toHaveValue('en-US')
  await vi.waitFor(() => expect(draftShown()).toBe(false))
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  expect(draftShown()).toBe(false)
  const left = vi.fn()
  leaveSettings(left)
  expect(left).toHaveBeenCalledTimes(1)

  await language.selectOptions('zh-CN')
  await expect.element(language).toHaveValue('zh-CN')
  for (let settle = 0; settle < 5; settle += 1) await new Promise(done => requestAnimationFrame(done))
  expect(draftShown()).toBe(false)
})
