import { afterEach, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../ipc-client', () => ({ ipc: { invoke } }))

import { appErrorMessage } from '../../i18n/app-errors'
import { shown } from '../../i18n/__tests__/shown-locale'
import { useLocaleStore } from '../../stores/locale-store'
import { selectPlanningMaterials } from '../knowledge-service'

const original = useLocaleStore.getState()
afterEach(() => {
  useLocaleStore.setState(original, true)
  vi.restoreAllMocks()
  invoke.mockReset()
})

it('读不了选中的资料又说不出原因时，按界面语言说出是哪个文件，不露英文原文', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'dialog:select-knowledge-files') return [{ grantId: 'g1', displayName: '人物设定.md' }]
    return { success: false, content: '' }
  })

  const thrown = await selectPlanningMaterials().catch((error: unknown) => error)

  expect(appErrorMessage(shown('zh-CN'), thrown)).toBe('读不了「人物设定.md」，请重新选择。')
  expect(appErrorMessage(shown('en-US'), thrown)).toBe('Could not read “人物设定.md”. Choose it again.')
})

it('主进程只回笼统的 IPC_HANDLER_FAILED 时，同样说出是哪个文件', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'dialog:select-knowledge-files') return [{ grantId: 'g1', displayName: '人物设定.md' }]
    return { success: false, failure: { code: 'IPC_HANDLER_FAILED' } }
  })

  const thrown = await selectPlanningMaterials().catch((error: unknown) => error)

  expect(appErrorMessage(shown('zh-CN'), thrown)).toBe('读不了「人物设定.md」，请重新选择。')
})

it('主进程说得出原因时显示那条原因，不换成文件名的兜底句', async () => {
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'dialog:select-knowledge-files') return [{ grantId: 'g1', displayName: '人物设定.md' }]
    return { success: false, failure: { code: 'PROJECT_SESSION_STALE' } }
  })

  const thrown = await selectPlanningMaterials().catch((error: unknown) => error)

  expect(appErrorMessage(shown('zh-CN'), thrown)).toBe(appErrorMessage(shown('zh-CN'), new Error('PROJECT_SESSION_STALE')))
  expect(appErrorMessage(shown('zh-CN'), thrown)).not.toContain('人物设定.md')
})
