import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { BUILTIN_PROMPTS } from '../../../services/prompt-templates'
import PromptSettings from '../PromptSettings'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  useProjectStore.setState({ currentProject: null })
  useLocaleStore.setState({ locale: 'zh-CN' })
})

it('全局提示词读不出时，项目覆盖的条目仍显示项目来源和内容', async () => {
  const builtin = BUILTIN_PROMPTS.find(template => template.key === 'generate_global_config')!
  const file = 'C:/novels/project-g/.ai-novel/prompts/generate_global_config.zh-CN.json'
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'prompt:load-global') throw new Error('global denied')
    if (channel === 'fs:check-exists') return true
    if (channel === 'fs:list-dir') return [{ name: 'generate_global_config.zh-CN.json', path: file, isDir: false }]
    if (channel === 'fs:read-file') return { success: true, content: JSON.stringify({ ...builtin, writingLanguage: 'zh-CN', taskGuidance: '项目自己的指导' }) }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  ;(window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({
    currentProject: { id: 'project-g', name: 'Project G', path: 'C:/novels/project-g', sessionLease: 'lease-g', novelConfig: {} } as never,
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root?.render(<PromptSettings />) })

  await expect.element(page.getByText(/全局提示词加载失败/)).toBeVisible()
  const row = page.getByRole('button', { name: /全文配置生成/ })
  await expect.element(row.getByText('项目', { exact: true })).toBeVisible()
  await act(async () => { await row.click() })
  await expect.element(page.getByRole('textbox', { name: '补充创作指导' })).toHaveValue('项目自己的指导')
  await expect.element(page.getByText(/项目提示词加载失败/)).not.toBeInTheDocument()
})
