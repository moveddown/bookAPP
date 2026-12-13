import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSecureFileSystem, type SecureFileSystem } from '../../security/windows-safe-file-system'
import { nodeTestSecureFileSystem } from '../../../test/helpers/node-test-secure-file-system'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { normalizeProjectPrompts } from '../prompt-file-normalization'
import { PROMPT_FILE_READ_CONCURRENCY } from '../../../src/shared/bounded-map'

let projectRoot = ''
let promptsDirectory = ''

beforeEach(() => {
  projectRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'project-prompts-')))
  promptsDirectory = path.join(projectRoot, '.ai-novel', 'prompts')
  fs.mkdirSync(promptsDirectory, { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(projectRoot, { recursive: true, force: true })
})

function seed(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(promptsDirectory, name)), { recursive: true })
    fs.writeFileSync(path.join(promptsDirectory, name), content)
  }
}

function snapshot(directory = promptsDirectory, prefix = ''): Record<string, string> {
  const files: Record<string, string> = {}
  for (const entry of listTemporaryDirectory(directory)) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) Object.assign(files, snapshot(absolute, `${prefix}${entry.name}/`))
    else files[`${prefix}${entry.name}`] = fs.readFileSync(absolute, 'utf8')
  }
  return files
}

function recordingFileSystem(failRename?: string) {
  const writes: string[] = []
  const renames: string[] = []
  const fileSystem: SecureFileSystem = {
    ...nodeTestSecureFileSystem,
    async writeTextAtomically(capability, content, beforeReplace) {
      writes.push(content)
      await nodeTestSecureFileSystem.writeTextAtomically(capability, content, beforeReplace)
    },
    async renameWithoutReplacing(capability, targetRelativePath) {
      renames.push(targetRelativePath)
      if (path.win32.basename(capability.relativePath) === failRename) throw new Error('SECURE_FS_OPEN_FAILED')
      await nodeTestSecureFileSystem.renameWithoutReplacing(capability, targetRelativePath)
    },
  }
  return { fileSystem, writes, renames }
}

describe('作品提示词规整（主进程打开时）', () => {
  const original = ' { "key": "draft", "content": "作者原文" }\r\n'
  const tagged = { key: 'draft', content: '作者原文', writingLanguage: 'zh-CN' }
  const converted = JSON.stringify(tagged, null, 2)
  const edited = JSON.stringify({ ...tagged, content: 'edited' })

  it.each([
    ['legacy only', original, undefined, converted],
    ['coexisting', original, edited, edited],
    ['missing marker', undefined, original, converted],
    ['interrupted after write', original, converted, converted],
  ] as const)('一次规整到位并且重跑不再写：%s', async (_state, legacy, localized, expected) => {
    seed({ ...(legacy && { 'draft.json': legacy }), ...(localized && { 'draft.zh-CN.json': localized }) })
    const first = recordingFileSystem()
    await normalizeProjectPrompts(projectRoot, first.fileSystem)
    expect(first.writes).not.toContain('')
    const after = snapshot()
    expect(after).toEqual({
      ...(legacy && { '.legacy/draft.json.bak': legacy }),
      'draft.zh-CN.json': expected,
    })
    const rerun = recordingFileSystem()
    await normalizeProjectPrompts(projectRoot, rerun.fileSystem)
    expect(snapshot()).toEqual(after)
    expect(rerun.writes).toEqual([])
    expect(rerun.renames).toEqual([])
  })

  it('没有要规整的文件时不写', async () => {
    seed({ 'draft.zh-CN.json': edited, 'draft.json': '  ' })
    const { fileSystem, writes } = recordingFileSystem()
    await normalizeProjectPrompts(projectRoot, fileSystem)
    expect(snapshot()['draft.json']).toBe('  ')
    expect(writes).toEqual([])
  })

  it('没有提示词目录时不报错、不写', async () => {
    fs.rmSync(promptsDirectory, { recursive: true })
    const logged = vi.spyOn(console, 'error')
    const { fileSystem, writes } = recordingFileSystem()
    await normalizeProjectPrompts(projectRoot, fileSystem)
    expect(logged).not.toHaveBeenCalled()
    expect(writes).toEqual([])
    expect(fs.existsSync(promptsDirectory)).toBe(false)
  })

  it('同时进行的安全层读取不超过上限', async () => {
    seed({ 'draft.json': original, ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`key${index}.zh-CN.json`, edited])) })
    const { fileSystem } = recordingFileSystem()
    let inFlight = 0
    let peak = 0
    const counting: SecureFileSystem = { ...fileSystem, readText: async (capability, maxBytes) => {
      peak = Math.max(peak, ++inFlight)
      try {
        await new Promise(resolve => setTimeout(resolve, 5))
        return await fileSystem.readText(capability, maxBytes)
      } finally {
        inFlight--
      }
    } }
    await normalizeProjectPrompts(projectRoot, counting)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(PROMPT_FILE_READ_CONCURRENCY)
  })

  it.each([original, 'older'])('已有备份时改名到下一个序号，已有备份不变', async previous => {
    seed({ 'draft.json': original, 'draft.zh-CN.json': edited, '.legacy/draft.json.bak': previous, '.legacy/draft.json.1.bak': 'first' })
    const { fileSystem, writes } = recordingFileSystem()
    await normalizeProjectPrompts(projectRoot, fileSystem)
    expect(writes).toEqual([])
    expect(snapshot()).toEqual({
      'draft.zh-CN.json': edited,
      '.legacy/draft.json.bak': previous,
      '.legacy/draft.json.1.bak': 'first',
      '.legacy/draft.json.2.bak': original,
    })
  })

  it('旧文件离开原位前一刻的外部编辑不会被清掉', async () => {
    seed({ 'draft.json': original, 'draft.zh-CN.json': edited })
    const externalEdit = '{"key":"draft","content":"外部编辑"}'
    const editDraft = (capability: { relativePath: string }) => {
      if (capability.relativePath.split(/[\\/]/).at(-1) === 'draft.json') fs.writeFileSync(path.join(promptsDirectory, 'draft.json'), externalEdit)
    }
    const helper = createSecureFileSystem()
    const racing: SecureFileSystem = {
      ...helper,
      writeTextAtomically: (capability, content, beforeReplace) => helper.writeTextAtomically(capability, content, async () => {
        await beforeReplace?.()
        editDraft(capability)
      }),
      renameWithoutReplacing: async (capability, targetRelativePath) => {
        editDraft(capability)
        await helper.renameWithoutReplacing(capability, targetRelativePath)
      },
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await normalizeProjectPrompts(projectRoot, racing)
    expect(Object.values(snapshot())).toContain(externalEdit)
  })

  it('一组备份失败时保留原文件，其他组照常规整', async () => {
    const next = '{"key":"next","content":"next"}'
    seed({ 'draft.json': original, 'next.json': next })
    const { fileSystem } = recordingFileSystem('next.json')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await normalizeProjectPrompts(projectRoot, fileSystem)
    const after = snapshot()
    expect(after['next.json']).toBe(next)
    expect(after['draft.json']).toBeUndefined()
    expect(after['.legacy/draft.json.bak']).toBe(original)
  })

  it('提示词目录是链接时不读链接指向的作品外文件', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-prompts-'))
    try {
      fs.writeFileSync(path.join(outside, 'draft.json'), original)
      fs.rmSync(promptsDirectory, { recursive: true })
      fs.symlinkSync(outside, promptsDirectory, 'junction')
      const reads = vi.spyOn(fs, 'readFileSync')
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const { fileSystem, writes } = recordingFileSystem()
      await normalizeProjectPrompts(projectRoot, fileSystem)
      expect(reads.mock.calls.map(([file]) => String(file)).filter(file => file.includes('draft.json'))).toEqual([])
      expect(writes).toEqual([])
    } finally {
      fs.unlinkSync(promptsDirectory)
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('有文件读不出时这一轮不规整', async () => {
    seed({ 'draft.json': original, 'other.zh-CN.json': edited })
    const { fileSystem, writes } = recordingFileSystem()
    const failing: SecureFileSystem = { ...fileSystem, readText: async () => { throw new Error('SECURE_FS_READ_FAILED') } }
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await normalizeProjectPrompts(projectRoot, failing)
    expect(writes).toEqual([])
    expect(snapshot()['draft.json']).toBe(original)
  })
})
