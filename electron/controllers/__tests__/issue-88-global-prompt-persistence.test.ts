import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
}))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    }),
  },
}))

vi.mock('../../i18n', () => ({
  mainText: (_locale: string, zh: string) => zh,
}))

let fixtureRoot = ''
let velaHome: string

function handler(channel: string): IpcHandler {
  const registered = mocks.handlers.get(channel)
  if (!registered) throw new Error(`Missing IPC handler: ${channel}`)
  return registered
}

describe('global prompt app-data persistence', () => {
  beforeEach(async () => {
    vi.resetModules()
    mocks.handlers.clear()
    velaHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-issue-88-'))
    fixtureRoot = velaHome
    velaHome = await (await import('../../services/__tests__/global-data-fixture')).prepareGlobalDataFixture(fixtureRoot)
    const { registerAppDataController } = await import('../app-data-controller')
    registerAppDataController()
  })

  afterEach(() => {
    delete process.env.AI_NOVEL_VELA_HOME
    delete process.env.AI_NOVEL_APP_DATA_HOME
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
  })

  it('round-trips a globally saved template through the public IPC boundary', async () => {
    const template = {
      key: 'generate_global_config',
      content: 'persisted global prompt',
    }

    await expect(handler('prompt:save-global')({}, template)).resolves.toMatchObject({ success: false })
    await expect(handler('prompt:save-global')({}, { ...template, writingLanguage: 'zh-CN' })).resolves.toEqual({ success: true })
    await expect(handler('prompt:load-global')({})).resolves.toEqual({
      templates: [{ ...template, writingLanguage: 'zh-CN' }],
      diagnostics: [],
    })
  })

  it('returns a per-key diagnostic for one corrupt file while retaining unrelated valid prompts', async () => {
    const promptsDirectory = path.join(velaHome, 'prompts')
    fs.mkdirSync(promptsDirectory, { recursive: true })
    fs.writeFileSync(path.join(promptsDirectory, 'broken.json'), '{not json', 'utf8')
    fs.writeFileSync(path.join(promptsDirectory, 'valid.zh-CN.json'), JSON.stringify({
      key: 'valid', writingLanguage: 'zh-CN',
      content: 'still available',
    }), 'utf8')

    await expect(handler('prompt:load-global')({})).resolves.toEqual({
      templates: [{ key: 'valid', writingLanguage: 'zh-CN', content: 'still available' }],
      diagnostics: [{
        key: 'broken',
        path: 'broken.json',
        error: expect.any(String),
      }],
    })
  })

  it('reports a missing language marker for a localized prompt filename', async () => {
    const promptsDirectory = path.join(velaHome, 'prompts')
    fs.mkdirSync(promptsDirectory, { recursive: true })
    fs.writeFileSync(path.join(promptsDirectory, 'premise.en-US.json'), JSON.stringify({ key: 'premise' }), 'utf8')

    await expect(handler('prompt:load-global')({})).resolves.toMatchObject({
      diagnostics: [{
        key: 'premise',
        writingLanguage: 'en-US',
        path: 'premise.en-US.json',
      }],
    })
  })

  it('stores Chinese and English overrides for the same prompt independently', async () => {
    await handler('prompt:save-global')({}, {
      key: 'premise',
      writingLanguage: 'zh-CN',
      content: '中文创作指导',
    })
    await handler('prompt:save-global')({}, {
      key: 'premise',
      writingLanguage: 'en-US',
      content: 'English creative guidance',
    })

    expect(fs.existsSync(path.join(velaHome, 'prompts', 'premise.zh-CN.json'))).toBe(true)
    expect(fs.existsSync(path.join(velaHome, 'prompts', 'premise.en-US.json'))).toBe(true)
    await expect(handler('prompt:load-global')({})).resolves.toMatchObject({
      templates: expect.arrayContaining([
        expect.objectContaining({ key: 'premise', writingLanguage: 'zh-CN', content: '中文创作指导' }),
        expect.objectContaining({ key: 'premise', writingLanguage: 'en-US', content: 'English creative guidance' }),
      ]),
      diagnostics: [],
    })
  })

  it('backs up a damaged untagged prompt when saving or deleting a Chinese override', async () => {
    const promptsDirectory = path.join(velaHome, 'prompts')
    fs.mkdirSync(promptsDirectory, { recursive: true })
    const legacyPath = path.join(promptsDirectory, 'premise.json')
    const original = Buffer.from('  {作者原文\r\n')
    fs.writeFileSync(legacyPath, original)

    await expect(handler('prompt:save-global')({}, {
      key: 'premise',
      writingLanguage: 'zh-CN',
      content: '迁移后的中文提示词',
    })).resolves.toEqual({ success: true })

    expect(fs.existsSync(legacyPath)).toBe(false)
    const backup = path.join(promptsDirectory, '.legacy', 'premise.json.bak')
    expect(fs.readFileSync(backup)).toEqual(original)
    await expect(handler('prompt:load-global')({})).resolves.toMatchObject({
      templates: [expect.objectContaining({ writingLanguage: 'zh-CN', content: '迁移后的中文提示词' })],
      diagnostics: [],
    })
    const changed = Buffer.from('  {第二份原文\r\n')
    fs.writeFileSync(legacyPath, changed)
    await expect(handler('prompt:delete-global')({}, 'premise', 'zh-CN')).resolves.toEqual({ success: true })
    expect(fs.existsSync(legacyPath)).toBe(false)
    expect(fs.existsSync(path.join(promptsDirectory, 'premise.zh-CN.json'))).toBe(false)
    expect(fs.readFileSync(backup)).toEqual(original)
    expect(fs.readFileSync(path.join(promptsDirectory, '.legacy', 'premise.json.1.bak'))).toEqual(changed)
  })

  it('keeps the global override when deleting it cannot back up the legacy file', async () => {
    const dir = path.join(velaHome, 'prompts')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.legacy'), '')
    fs.writeFileSync(path.join(dir, 'draft.json'), original)
    const localized = path.join(dir, 'draft.zh-CN.json')
    fs.writeFileSync(localized, edited)

    await expect(handler('prompt:delete-global')({}, 'draft', 'zh-CN')).resolves.toMatchObject({ success: false })
    expect(fs.readFileSync(localized, 'utf8')).toBe(edited)
    expect(fs.readFileSync(path.join(dir, 'draft.json'), 'utf8')).toBe(original)
  })

  it('saves and loads the global override when the legacy backup fails', async () => {
    const dir = path.join(velaHome, 'prompts')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.legacy'), '')
    fs.writeFileSync(path.join(dir, 'draft.json'), original)
    const template = JSON.parse(edited)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(handler('prompt:save-global')({}, template)).resolves.toEqual({ success: true })
    expect(logged).toHaveBeenCalledWith(expect.any(String), path.join(dir, 'draft.json'), expect.any(Error))
    logged.mockRestore()
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'draft.zh-CN.json'), 'utf8'))).toEqual(template)
    expect(fs.readFileSync(path.join(dir, 'draft.json'), 'utf8')).toBe(original)
    await expect(handler('prompt:load-global')({})).resolves.toEqual({ templates: [template], diagnostics: [] })
  })

  it('reports a Chinese override without content and the legacy file it does not replace', async () => {
    const dir = path.join(velaHome, 'prompts')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'draft.json'), original)
    fs.writeFileSync(path.join(dir, 'draft.zh-CN.json'), JSON.stringify({ key: 'draft', writingLanguage: 'zh-CN' }))

    const receipt = await handler('prompt:load-global')({}) as { templates: unknown[]; diagnostics: { path: string }[] }
    expect(receipt.templates).toEqual([])
    expect(receipt.diagnostics.map(item => item.path).sort()).toEqual(['draft.json', 'draft.zh-CN.json'])
  })

  it('does not touch a damaged untagged Chinese prompt when saving English', async () => {
    const promptsDirectory = path.join(velaHome, 'prompts')
    fs.mkdirSync(promptsDirectory, { recursive: true })
    const legacyPath = path.join(promptsDirectory, 'premise.json')
    fs.writeFileSync(legacyPath, '{not json', 'utf8')

    await expect(handler('prompt:save-global')({}, {
      key: 'premise',
      writingLanguage: 'en-US',
      content: 'English prompt',
    })).resolves.toEqual({ success: true })

    expect(fs.readFileSync(legacyPath, 'utf8')).toBe('{not json')
    await expect(handler('prompt:load-global')({})).resolves.toMatchObject({
      templates: [expect.objectContaining({ writingLanguage: 'en-US', content: 'English prompt' })],
      diagnostics: [expect.objectContaining({ key: 'premise', path: 'premise.json' })],
    })
    await expect(handler('prompt:delete-global')({}, 'premise', 'en-US')).resolves.toEqual({ success: true })
    expect(fs.readFileSync(legacyPath, 'utf8')).toBe('{not json')
  })
  const original = ' { "key": "draft", "content": "作者原文" }\r\n'
  const converted = JSON.stringify({ ...JSON.parse(original), writingLanguage: 'zh-CN' }, null, 2)
  const edited = JSON.stringify({ key: 'draft', content: 'new version', writingLanguage: 'zh-CN' })
  it.each([
    ['legacy only', original, undefined, converted],
    ['coexisting', original, edited, edited],
    ['missing marker', undefined, original, converted],
    ['interrupted after write', original, converted, converted],
  ] as const)('normalizes %s idempotently', async (_state, legacy, localized, expected) => {
    const { normalizeGlobalPrompts } = await import('../../services/prompt-file-normalization')
    const dir = path.join(velaHome, 'prompts')
    fs.mkdirSync(dir, { recursive: true })
    if (legacy) fs.writeFileSync(path.join(dir, 'draft.json'), legacy)
    if (localized) fs.writeFileSync(path.join(dir, 'draft.zh-CN.json'), localized)
    const snapshot = () => Object.fromEntries([dir, path.join(dir, '.legacy')].filter(folder => fs.existsSync(folder))
      .flatMap(folder => listTemporaryDirectory(folder).filter(entry => entry.isFile())
        .map(entry => [path.relative(dir, path.join(folder, entry.name)), fs.readFileSync(path.join(folder, entry.name))])))
    const expectedFiles = {
      'draft.zh-CN.json': Buffer.from(expected),
      ...(legacy && { [path.join('.legacy', 'draft.json.bak')]: Buffer.from(legacy) }),
    }
    normalizeGlobalPrompts(dir)
    expect(snapshot()).toEqual(expectedFiles)
    normalizeGlobalPrompts(dir)
    expect(snapshot()).toEqual(expectedFiles)
  })

  it('changes nothing when a prompt file cannot be read', async () => {
    const { normalizeGlobalPrompts } = await import('../../services/prompt-file-normalization')
    const dir = path.join(velaHome, 'prompts')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'draft.json'), original)
    fs.writeFileSync(path.join(dir, 'draft.zh-CN.json'), edited)
    const read = fs.readFileSync
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).endsWith('draft.zh-CN.json')) throw new Error('EBUSY')
      return (read as (...args: unknown[]) => unknown)(file, ...rest)
    }) as typeof fs.readFileSync)
    normalizeGlobalPrompts(dir)
    spy.mockRestore()
    expect(fs.readFileSync(path.join(dir, 'draft.json'))).toEqual(Buffer.from(original))
    expect(fs.readFileSync(path.join(dir, 'draft.zh-CN.json'), 'utf8')).toBe(edited)
    expect(fs.existsSync(path.join(dir, '.legacy'))).toBe(false)
  })

  it('moves a conflicting backup to the first free name and tolerates a failed directory read', async () => {
    const { normalizeGlobalPrompts } = await import('../../services/prompt-file-normalization')
    const dir = path.join(velaHome, 'prompts')
    const previous = path.join(dir, '.legacy', 'draft.json.bak')
    fs.mkdirSync(path.dirname(previous), { recursive: true })
    fs.writeFileSync(previous, 'previous')
    fs.writeFileSync(path.join(dir, 'draft.json'), original)
    normalizeGlobalPrompts(dir)
    expect(fs.readFileSync(previous, 'utf8')).toBe('previous')
    expect(fs.readFileSync(path.join(dir, '.legacy', 'draft.json.1.bak'))).toEqual(Buffer.from(original))
    expect(() => normalizeGlobalPrompts(previous)).not.toThrow()
  })
})
