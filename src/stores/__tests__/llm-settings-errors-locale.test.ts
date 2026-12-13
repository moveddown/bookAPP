import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyLocale } from '../../i18n/core'
import type { InterfaceLocale } from '../../i18n/types'
import { useLocaleStore } from '../locale-store'
import { useLLMStore } from '../llm-store'

const { invoke, alertError } = vi.hoisted(() => ({ invoke: vi.fn(), alertError: vi.fn() }))

vi.mock('../../services/ipc-client', () => ({
  ipc: { invoke, get isElectron() { return true } },
}))

vi.mock('../../components/ui/AlertDialog', () => ({ alertError }))

const { locale, interfaceLocale } = useLocaleStore.getState()

afterEach(() => {
  useLocaleStore.setState({ locale, interfaceLocale })
})

async function shownError(language: InterfaceLocale, run: () => Promise<unknown>): Promise<string> {
  useLocaleStore.setState({ interfaceLocale: language, locale: copyLocale(language) })
  alertError.mockClear()
  await run()
  expect(alertError).toHaveBeenCalledOnce()
  return String(alertError.mock.calls[0]![0])
}

describe('model settings refusals from the main process (#474 B6)', () => {
  it.each([
    ['setDefaultModel', 'llm:set-default-model'],
    ['setDefaultEmbeddingModel', 'llm:set-default-embedding-model'],
  ] as const)('explains a damaged settings file from %s in the interface language', async (action, channel) => {
    invoke.mockImplementation(async (called: string) => (
      called === channel ? { success: false, failure: { code: 'LLM_GLOBAL_CONFIG_CORRUPT' } } : undefined
    ))

    const english = await shownError('en-US', () => useLLMStore.getState()[action]('model-1'))
    expect(english).toContain('The model settings file is damaged')
    expect(english).not.toMatch(/LLM_|\p{Script=Han}/u)

    const chinese = await shownError('zh-CN', () => useLLMStore.getState()[action]('model-1'))
    expect(chinese).toContain('模型设置文件已损坏')
    expect(chinese).not.toContain('LLM_')
  })

  it('shows the model deletion failure in Japanese', async () => {
    invoke.mockResolvedValueOnce({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })
    await expect(shownError('ja-JP', () => useLLMStore.getState().deleteModel('model-1'))).resolves.toBe('モデルを削除できませんでした。予期しない問題が発生しました。もう一度お試しください。')
  })

  it.each([
    ['LLM_DEFAULT_MODEL_ROLLBACK_FAILED', 'The model was not deleted', '模型没有删除'],
    ['LLM_MODEL_CONFIG_CORRUPT', 'The model settings file is damaged', '模型设置文件已损坏'],
  ])('explains a refused model deletion (%s) in the interface language', async (code, english, chinese) => {
    invoke.mockImplementation(async (called: string) => (called === 'llm:delete-model' ? { success: false, failure: { code } } : undefined))

    const shownEnglish = await shownError('en-US', () => useLLMStore.getState().deleteModel('model-1'))
    expect(shownEnglish).toContain(english)
    expect(shownEnglish).not.toMatch(/LLM_|\p{Script=Han}/u)

    const shownChinese = await shownError('zh-CN', () => useLLMStore.getState().deleteModel('model-1'))
    expect(shownChinese).toContain(chinese)
    expect(shownChinese).not.toContain('LLM_')
  })

  it('模型设置失败不显示主进程交来的异常原文，删除模型改说删除失败，设默认模型说出动作', async () => {
    invoke.mockImplementation(async (called: string) => (called.startsWith('llm:') ? { success: false, failure: { code: 'IPC_HANDLER_FAILED' } } : undefined))
    await expect(shownError('en-US', () => useLLMStore.getState().deleteModel('model-1'))).resolves.toBe('Could not delete the model. Something unexpected went wrong. Try again.')
    await expect(shownError('zh-CN', () => useLLMStore.getState().setDefaultModel('model-1'))).resolves.toBe('没能保存默认模型，请再试一次。')
    await expect(shownError('en-US', () => useLLMStore.getState().setStageModel('planning', 'model-1'))).resolves.toBe('The stage setting was not saved. Try again.')
  })
})
