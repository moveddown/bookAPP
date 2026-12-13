import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import {
  captureSecureRootIdentity,
  createSecureFileSystem,
  createSecureFileCapability,
} from '../windows-safe-file-system'

const disk = vi.hoisted(() => ({ beforeChange: () => {} }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const watched = <Args extends unknown[], Result>(call: (...args: Args) => Result) => (...args: Args): Result => {
    disk.beforeChange()
    return call(...args)
  }
  return { ...actual, open: watched(actual.open), link: watched(actual.link), rename: watched(actual.rename), unlink: watched(actual.unlink), rm: watched(actual.rm) }
})

describe.runIf(process.platform === 'linux')('Linux 安全文件层', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-linux-fs-'))
    fs.mkdirSync(path.join(root, 'nested'))
    fs.writeFileSync(path.join(root, 'secret.txt'), 'secret', 'utf8')
  })

  afterEach(() => {
    disk.beforeChange = () => {}
    fs.rmSync(root, { recursive: true, force: true })
  })

  const capability = (relative: string) => createSecureFileCapability(root, path.join(root, relative))
  const system = () => createSecureFileSystem({ platform: 'linux' })

  it('拒绝指向根目录之外的符号链接', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-outside-'))
    fs.writeFileSync(path.join(outside, 'data.txt'), 'outside', 'utf8')
    fs.symlinkSync(path.join(outside, 'data.txt'), path.join(root, 'link.txt'))
    try {
      await expect(system().readText(capability('link.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('拒绝祖先目录是符号链接的路径', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-outside-'))
    fs.writeFileSync(path.join(outside, 'data.txt'), 'outside', 'utf8')
    fs.rmSync(path.join(root, 'nested'), { recursive: true })
    fs.symlinkSync(outside, path.join(root, 'nested'))
    try {
      await expect(system().readText(capability('nested/data.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      await expect(system().exists(capability('nested/data.txt'))).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      await expect(system().writeTextAtomically(capability('nested/data.txt'), 'x', undefined))
        .rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
      expect(fs.readFileSync(path.join(outside, 'data.txt'), 'utf8')).toBe('outside')
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('提交守卫拒绝时不改动目标文件', async () => {
    const target = path.join(root, 'chapter.txt')
    fs.writeFileSync(target, 'old content', 'utf8')
    await expect(system().writeTextAtomically(capability('chapter.txt'), 'new content', () => {
      throw new Error('lease-revalidation-rejected')
    })).rejects.toThrow('lease-revalidation-rejected')
    expect(fs.readFileSync(target, 'utf8')).toBe('old content')
    expect(listTemporaryDirectory(root).map(entry => entry.name).filter(name => name.startsWith('.pagekin-') && name.endsWith('.tmp'))).toEqual([])
  })

  it('根目录被替换后拒绝写入', async () => {
    const stale = capability('chapter.txt')
    const moved = `${root}-old`
    fs.renameSync(root, moved)
    fs.mkdirSync(root)
    try {
      await expect(system().writeTextAtomically(stale, 'x', undefined)).rejects.toThrow(/^SECURE_FS_ROOT_CHANGED$/)
      expect(listTemporaryDirectory(root).map(entry => entry.name).filter(name => name.startsWith('.pagekin-'))).toEqual([])
    } finally {
      fs.rmSync(moved, { recursive: true, force: true })
    }
  })

  it('写入保留目标文件的权限位', async () => {
    const target = path.join(root, 'private.txt')
    fs.writeFileSync(target, 'old', 'utf8')
    fs.chmodSync(target, 0o600)
    await system().writeTextAtomically(capability('private.txt'), 'new', undefined)
    expect(fs.statSync(target).mode & 0o777).toBe(0o600)
  })

  it('读取遵守 maxBytes 限制', async () => {
    fs.writeFileSync(path.join(root, 'long.txt'), 'x'.repeat(1024), 'utf8')
    await expect(system().readText(capability('long.txt'), 10)).rejects.toThrow(/^SECURE_FS_FILE_TOO_LARGE$/)
    expect(await system().readText(capability('long.txt'), 2048)).toHaveLength(1024)
  })

  it('rename 不覆盖已存在的目标', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a', 'utf8')
    fs.writeFileSync(path.join(root, 'b.txt'), 'b', 'utf8')
    await expect(system().renameWithoutReplacing(capability('a.txt'), 'b.txt'))
      .rejects.toThrow(/^SECURE_FS_ALREADY_EXISTS$/)
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('a')
    expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('b')
  })

  it('根目录身份变化时拒绝操作', async () => {
    const stale = createSecureFileCapability(root, path.join(root, 'secret.txt'))
    const moved = `${root}-old`
    fs.renameSync(root, moved)
    fs.mkdirSync(root)
    try {
      expect(captureSecureRootIdentity(root)).not.toEqual(stale.rootIdentity)
      await expect(system().readText(stale)).rejects.toThrow(/^SECURE_FS_ROOT_CHANGED$/)
    } finally {
      fs.rmSync(moved, { recursive: true, force: true })
    }
  })

  it('超过 MAX_TEXT_BYTES 的写入被拒绝', async () => {
    const oversized = 'x'.repeat(64 * 1024 * 1024 + 1)
    await expect(system().writeTextAtomically(capability('big.txt'), oversized, undefined))
      .rejects.toThrow(/^SECURE_FS_FILE_TOO_LARGE$/)
    expect(fs.existsSync(path.join(root, 'big.txt'))).toBe(false)
  })

  it('建目录、写入、列出、读回和改名', async () => {
    await system().mkdir(capability('正文/第一卷'))
    await system().writeTextAtomically(capability('正文/第一卷/第1章.md'), '雾钟响了三次。')
    await system().writeTextAtomically(capability('正文/第一卷/第1章.md'), '雾钟响了四次。')
    expect(await system().listDirectory(capability('正文/第一卷'))).toEqual([{ name: '第1章.md', isDirectory: false }])
    expect(await system().readText(capability('正文/第一卷/第1章.md'))).toBe('雾钟响了四次。')

    await system().renameWithoutReplacing(capability('正文/第一卷/第1章.md'), '正文/旧稿.md')
    expect(await system().exists(capability('正文/第一卷/第1章.md'))).toBe(false)
    expect(await system().readText(capability('正文/旧稿.md'))).toBe('雾钟响了四次。')
  })

  it.skipIf(process.getuid?.() === 0)('换上新内容后目录落盘失败，报告提交状态未知', async () => {
    const directory = path.join(root, 'nested')
    fs.writeFileSync(path.join(directory, 'chapter.txt'), 'old', 'utf8')
    fs.chmodSync(directory, 0o300)
    try {
      await expect(system().writeTextAtomically(capability('nested/chapter.txt'), 'new'))
        .rejects.toMatchObject({ message: 'SECURE_FS_WRITE_FAILED', commitState: 'unknown' })
      expect(fs.readFileSync(path.join(directory, 'chapter.txt'), 'utf8')).toBe('new')
    } finally {
      fs.chmodSync(directory, 0o700)
    }
  })

  it.skipIf(process.getuid?.() === 0)('没有权限打开的文件报打开失败', async () => {
    fs.chmodSync(path.join(root, 'secret.txt'), 0o000)
    await expect(system().readText(capability('secret.txt'))).rejects.toThrow(/^SECURE_FS_OPEN_FAILED$/)
  })

  it('根目录不在了，写入报找不到且不带路径', async () => {
    const gone = capability('chapter.txt')
    fs.rmSync(root, { recursive: true, force: true })
    await expect(system().writeTextAtomically(gone, 'x')).rejects.toThrow(/^SECURE_FS_NOT_FOUND$/)
  })

  it('不能把根目录本身当文件写', async () => {
    await expect(system().writeTextAtomically(capability(''), 'x')).rejects.toThrow(/^SECURE_FS_INVALID_PATH$/)
  })

  it.each([1, 2, 3])('改名时第 %i 步之前别的程序存了新内容，新内容不会丢', async step => {
    const source = path.join(root, 'draft.json')
    fs.writeFileSync(source, '旧内容', 'utf8')
    const external = path.join(root, 'editor.tmp')
    fs.writeFileSync(external, '外部编辑', 'utf8')
    let steps = 0
    disk.beforeChange = () => {
      steps += 1
      if (steps === step) fs.renameSync(external, source)
    }
    await system().renameWithoutReplacing(capability('draft.json'), 'draft.bak').catch(() => undefined)
    const kept = ['draft.json', 'draft.bak', 'editor.tmp'].map(name => path.join(root, name)).filter(file => fs.existsSync(file))
    expect(kept.map(file => fs.readFileSync(file, 'utf8'))).toContain('外部编辑')
  })

  it.each([1, 2, 3])('改名时第 %i 步之前别的程序占用了备份名，它的文件不会被覆盖', async step => {
    fs.writeFileSync(path.join(root, 'draft.json'), '旧内容', 'utf8')
    const external = path.join(root, 'editor.tmp')
    fs.writeFileSync(external, '别的备份', 'utf8')
    let steps = 0
    disk.beforeChange = () => {
      steps += 1
      if (steps === step) fs.renameSync(external, path.join(root, 'draft.bak'))
    }
    await system().renameWithoutReplacing(capability('draft.json'), 'draft.bak').catch(() => undefined)
    const kept = ['draft.json', 'draft.bak', 'editor.tmp'].map(name => path.join(root, name)).filter(file => fs.existsSync(file))
    expect(kept.map(file => fs.readFileSync(file, 'utf8'))).toContain('别的备份')
  })

  it('原文件不在时改名失败，不留下空文件', async () => {
    await expect(system().renameWithoutReplacing(capability('gone.json'), 'gone.bak')).rejects.toThrow(/^SECURE_FS_NOT_FOUND$/)
    expect(fs.existsSync(path.join(root, 'gone.bak'))).toBe(false)
  })

  it('复验租约时，新内容只有自己能读', async () => {
    const target = path.join(root, 'chapter.txt')
    fs.writeFileSync(target, 'old', 'utf8')
    fs.chmodSync(target, 0o644)
    const modes: number[] = []
    await system().writeTextAtomically(capability('chapter.txt'), 'new', () => {
      for (const { name } of listTemporaryDirectory(root)) {
        if (name.startsWith('.pagekin-')) modes.push(fs.statSync(path.join(root, name)).mode & 0o777)
      }
    })
    expect(modes).toEqual([0o600])
    expect(fs.statSync(target).mode & 0o777).toBe(0o644)
  })

  it('列目录时略过名字用不了的文件，其余照常列出', async () => {
    fs.writeFileSync(path.join(root, 'nested', 'notes: draft.md'), '')
    fs.writeFileSync(Buffer.concat([Buffer.from(`${root}/nested/`), Buffer.from([0xb5, 0xda, 0x31]), Buffer.from('.json')]), '')
    fs.writeFileSync(path.join(root, 'nested', '第1章.md'), '')
    expect(await system().listDirectory(capability('nested'))).toEqual([{ name: '第1章.md', isDirectory: false }])
  })
})
