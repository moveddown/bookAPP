import { createStore } from 'zustand/vanilla'
import { describe, expect, it, vi } from 'vitest'
import { createLocaleState } from '../locale-store'

describe('locale store', () => {
  it('prefers a saved locale over the operating-system locale', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'zh-CN' }),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'en-US',
      setDocumentLanguage: vi.fn(),
    }))

    await state.getState().init()

    expect(state.getState()).toMatchObject({ locale: 'zh-CN', initialized: true })
  })

  it('uses the operating-system locale without persisting it on first launch', async () => {
    const saveLocale = vi.fn(async () => ({ success: true }))
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale,
      systemLocale: () => 'zh-TW',
      setDocumentLanguage: vi.fn(),
    }))

    await state.getState().init()

    expect(state.getState().locale).toBe('zh-CN')
    expect(saveLocale).not.toHaveBeenCalled()
  })

  it('persists a manual choice and updates the document language', async () => {
    const saveLocale = vi.fn().mockResolvedValue({ success: true })
    const setDocumentLanguage = vi.fn()
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale,
      systemLocale: () => 'zh-CN',
      setDocumentLanguage,
    }))

    await state.getState().setLocale('en-US')

    expect(saveLocale).toHaveBeenCalledWith('en-US')
    expect(setDocumentLanguage).toHaveBeenCalledWith('en-US')
    expect(state.getState().locale).toBe('en-US')
  })

  it('selects a Japanese interface from a Japanese system locale and keeps English as the run language', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'ja-JP',
      setDocumentLanguage: vi.fn(),
    }))

    await state.getState().init()

    expect(state.getState()).toMatchObject({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    expect(state.getState().t('error.projectNotOpen')).toBe('先にプロジェクトを開いてください。')
  })

  it('persists a Japanese choice and sets the document language to Japanese', async () => {
    const saveLocale = vi.fn().mockResolvedValue({ success: true })
    const setDocumentLanguage = vi.fn()
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale,
      systemLocale: () => 'zh-CN',
      setDocumentLanguage,
    }))

    await state.getState().setLocale('ja-JP')

    expect(saveLocale).toHaveBeenCalledWith('ja-JP')
    expect(setDocumentLanguage).toHaveBeenCalledWith('ja-JP')
    expect(state.getState()).toMatchObject({ interfaceLocale: 'ja-JP', locale: 'en-US' })
  })

  it('ignores an unknown stored locale and falls back to the operating-system locale', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'ko-KR' as never }),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'zh-CN',
      setDocumentLanguage: vi.fn(),
    }))

    await state.getState().init()

    expect(state.getState()).toMatchObject({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  })

  it('lets a locale set on its own win over a stale interface language', async () => {
    const saveLocale = vi.fn(async () => ({ success: true }))
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'ja-JP' }),
      saveLocale,
      systemLocale: () => 'ja-JP',
      setDocumentLanguage: vi.fn(),
    }))
    await state.getState().init()

    state.setState({ locale: 'zh-CN' })

    expect(state.getState().t('error.projectNotOpen')).toBe('请先打开项目。')
    await state.getState().setLocale('ja-JP')
    expect(saveLocale).toHaveBeenCalledWith('ja-JP')
    expect(state.getState()).toMatchObject({ interfaceLocale: 'ja-JP', locale: 'en-US' })
  })

  it('notifies components that subscribe only to locale readers', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'zh-CN',
      setDocumentLanguage: vi.fn(),
    }))
    const initialText = state.getState().text
    const initialTranslate = state.getState().t

    await state.getState().setLocale('en-US')

    expect(state.getState().text).not.toBe(initialText)
    expect(state.getState().t).not.toBe(initialTranslate)
  })

  it('localizes colocated component copy with the active locale', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'en-US',
      setDocumentLanguage: vi.fn(),
    }))

    expect(state.getState().text('中文', 'English', '日本語')).toBe('English')
    await state.getState().setLocale('zh-CN')
    expect(state.getState().text('中文', 'English', '日本語')).toBe('中文')
  })

  it('reads Japanese component copy for a Japanese interface', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'ja-JP' }),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'zh-CN',
      setDocumentLanguage: vi.fn(),
    }))
    await state.getState().init()
    const { text } = state.getState()

    expect(text('第 {n} 章', 'Chapter {n}', '第 {n} 話', { n: 2 })).toBe('第 2 話')
    expect(text('保存', 'Save', '保存する')).toBe('保存する')
    await state.getState().setLocale('zh-CN')
    expect(state.getState().text('保存', 'Save', '保存する')).toBe('保存')
    await state.getState().setLocale('en-US')
    expect(state.getState().text('保存', 'Save', '保存する')).toBe('Save')
  })

  it('lets a copy language set on its own win over a Japanese interface', async () => {
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'ja-JP' }),
      saveLocale: vi.fn(async () => ({ success: true })),
      systemLocale: () => 'ja-JP',
      setDocumentLanguage: vi.fn(),
    }))
    await state.getState().init()

    state.setState({ locale: 'zh-CN' })

    expect(state.getState().text('保存', 'Save', '保存する')).toBe('保存')
  })

  it('keeps a later choice when an earlier save of the same language fails last', async () => {
    let failFirstSave: (error: Error) => void = () => {}
    const saveLocale = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirstSave = reject }))
      .mockResolvedValue({ success: true })
    const reportError = vi.fn()
    const state = createStore(createLocaleState({
      loadConfig: async () => ({}),
      saveLocale,
      systemLocale: () => 'en-US',
      setDocumentLanguage: vi.fn(),
      reportError,
    }))

    const firstJapanese = state.getState().setLocale('ja-JP')
    await state.getState().setLocale('zh-CN')
    await state.getState().setLocale('ja-JP')
    failFirstSave(new Error('disk full'))
    await firstJapanese

    expect(state.getState()).toMatchObject({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    expect(reportError).not.toHaveBeenCalled()
  })

  const outcomes = [true, false].flatMap(first => [true, false].flatMap(second =>
    [false, true].map(secondSettlesFirst => [first, second, secondSettlesFirst] as const)))
  it.each(outcomes)('shows the saved language once both saves settle (first ok %s, second ok %s, second settles first %s)', async (firstOk, secondOk, secondSettlesFirst) => {
    const settle: Array<() => void> = []
    const saveLocale = vi.fn(() => new Promise<{ success: boolean; failure?: { code: 'CONFIG_WRITE_FAILED' } }>(resolve => {
      const ok = settle.length === 0 ? firstOk : secondOk
      settle.push(() => resolve(ok ? { success: true } : { success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }))
    }))
    const reportError = vi.fn()
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'zh-CN' }),
      saveLocale,
      systemLocale: () => 'zh-CN',
      setDocumentLanguage: vi.fn(),
      reportError,
    }))
    await state.getState().init()

    const first = state.getState().setLocale('en-US')
    const second = state.getState().setLocale('ja-JP')
    await vi.waitFor(() => expect(saveLocale).toHaveBeenCalledTimes(2))
    for (const index of secondSettlesFirst ? [1, 0] : [0, 1]) settle[index]()
    await Promise.all([first, second])

    const saved = secondOk ? 'ja-JP' : firstOk ? 'en-US' : 'zh-CN'
    expect(state.getState().interfaceLocale).toBe(saved)
    expect(reportError).toHaveBeenCalledTimes(saved === 'ja-JP' ? 0 : 1)
  })

  it.each([
    ['business failure', async () => ({ success: false, failure: { code: 'CONFIG_WRITE_FAILED' } as const })],
    ['transport rejection', async () => { throw new Error('IPC unavailable') }],
  ] as const)('rolls back and reports a visible error after a %s', async (_label, saveLocale) => {
    const setDocumentLanguage = vi.fn()
    const reportError = vi.fn()
    const state = createStore(createLocaleState({
      loadConfig: async () => ({ locale: 'zh-CN' }),
      saveLocale,
      systemLocale: () => 'zh-CN',
      setDocumentLanguage,
      reportError,
    }))

    await expect(state.getState().setLocale('en-US')).resolves.toBeUndefined()

    expect(state.getState().locale).toBe('zh-CN')
    expect(setDocumentLanguage).toHaveBeenLastCalledWith('zh-CN')
    expect(reportError).toHaveBeenCalledWith(
      expect.stringMatching(/语言设置保存失败：(?:设置没能写进配置文件。请确认磁盘还有空间、应用数据目录可写，再重试。|出了意外问题，暂时说不清原因。请再试一次。)$/u),
      '语言设置保存失败',
    )
  })
})

it('语言设置保存失败后，按回退后的日文显示原因和标题', async () => {
  const reportError = vi.fn()
  const state = createStore(createLocaleState({
    loadConfig: async () => ({ locale: 'ja-JP' }),
    saveLocale: async () => ({ success: false, failure: { code: 'PROJECT_NOT_OPEN' } }),
    systemLocale: () => 'zh-CN',
    setDocumentLanguage: vi.fn(),
    reportError,
  }))
  await state.getState().init()
  await state.getState().setLocale('en-US')
  expect(reportError).toHaveBeenCalledWith('言語設定を保存できませんでした：先にプロジェクトを開いてください。', '言語設定を保存できませんでした')
})
