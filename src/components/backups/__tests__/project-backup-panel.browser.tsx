import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copyLocale } from '../../../i18n/core'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import ProjectBackupPanel from '../ProjectBackupPanel'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT = {
  id: 'book-1',
  sessionLease: 'lease-1',
  name: '第一部小说',
  path: 'C:\\novels\\book-1',
  novelConfig: {},
} as never
const SESSION = { projectId: 'book-1', leaseId: 'lease-1', projectPath: 'C:\\novels\\book-1' }
const ACCOUNT = { accountId: 'account-1', endpoint: 'https://dav.example.test', username: 'writer', persistence: 'os-backed' as const }
const BINDING = {
  localProjectId: 'book-1', cloudBookId: 'cloud-book', localEndpointAccountId: 'account-1',
  lastSelectedParentGenerationIds: [], mode: 'writable' as const, revision: 3,
}
const GENERATION = {
  cloudBookId: 'cloud-book', generationId: 'generation-1', parentGenerationIds: [],
  createdAt: '2026-09-21T01:02:03.000Z', originProjectId: 'book-1',
  portableSnapshotGeneration: 'snapshot-7', archiveSha256: 'abcdef0123456789',
  archiveByteSize: 4096, hasSibling: true, siblingGenerationIds: ['generation-sibling'],
}

const originalProject = useProjectStore.getState()
const originalLocale = useLocaleStore.getState()
let container: HTMLDivElement
let root: Root
let invoke: ReturnType<typeof vi.fn>
let listeners: Map<string, (payload: unknown) => void>

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(settle => { resolve = settle })
  return { promise, resolve }
}

function button(label: string) {
  const match = [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find(candidate => candidate.textContent?.includes(label))
  if (!match) throw new Error(`Missing button: ${label}`)
  return match
}

function input(label: string) {
  const node = [...container.querySelectorAll<HTMLLabelElement>('label')]
    .find(candidate => candidate.textContent?.includes(label))
  const field = node?.htmlFor ? container.querySelector<HTMLInputElement>(`#${node.htmlFor}`) : null
  if (!field) throw new Error(`Missing input: ${label}`)
  return field
}

async function fill(label: string, value: string) {
  await act(async () => {
    const field = input(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function renderPanel() {
  await act(async () => {
    root.render(<ProjectBackupPanel />)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: PROJECT })
  invoke = vi.fn(async (channel: string) => channel === 'cloud-backup:view'
    ? { success: true, state: 'unconfigured', binding: null, account: null }
    : { success: true })
  listeners = new Map()
  const on = vi.fn((channel: string, callback: (payload: unknown) => void) => {
    listeners.set(channel, callback)
    return () => { listeners.delete(channel) }
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useProjectStore.setState(originalProject, true)
  useLocaleStore.setState(originalLocale, true)
  Reflect.deleteProperty(window, 'aiNovelAPI')
})

describe('ProjectBackupPanel', () => {
  const receipt = { targetProjectId: 'internal-copy-id', targetProjectRoot: 'C:\\novels\\copy' }
  const restoreLabels = {
    'zh-CN': ['从本地存档恢复副本', '刷新云端世代', '恢复所选云端世代为副本'],
    'en-US': ['Restore a copy from local archive', 'Refresh cloud generations', 'Restore selected cloud generation as a copy'],
    'ja-JP': ['ローカルアーカイブからコピーを復元', 'クラウド世代を更新', '選んだクラウド世代をコピーとして復元'],
  } as const

  async function openRestorePanel(locale: keyof typeof restoreLabels) {
    useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:list') return { success: true, generations: [GENERATION] }
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'target' }
      if (channel === 'project:archive-restore' || channel === 'cloud-backup:restore-copy') return { success: true, receipt, bindingSaved: true }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
  }

  async function restoreGeneration(locale: keyof typeof restoreLabels) {
    await act(async () => button(restoreLabels[locale][1]).click())
    await act(async () => container.querySelector<HTMLInputElement>('input[value="generation-1"]')!.click())
    await act(async () => button(restoreLabels[locale][2]).click())
  }

  it.each([
    ['en-US', '第一部小说-Restored copy'],
    ['ja-JP', '第一部小说-復元したコピー'],
  ] as const)('%s 的本地与云端恢复都建议使用本界面语言的副本名', async (locale, name) => {
    await openRestorePanel(locale)
    await act(async () => button(restoreLabels[locale][0]).click())
    await restoreGeneration(locale)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'dialog:select-project-restore-target'))
      .toEqual([['dialog:select-project-restore-target', name], ['dialog:select-project-restore-target', name]])
  })

  it.each([
    ['zh-CN', '已恢复新副本：'], ['en-US', 'Restored copy: '], ['ja-JP', '新しいコピーとして復元しました：'],
  ] as const)('%s 本地恢复成功提示只显示副本路径', async (locale, prefix) => {
    await openRestorePanel(locale)
    await act(async () => button(restoreLabels[locale][0]).click())
    const notice = container.querySelector('p[role="status"]')?.textContent
    expect(notice).not.toContain(receipt.targetProjectId)
    expect(notice).toBe(prefix + receipt.targetProjectRoot)
  })

  it.each([
    ['zh-CN', '云端世代已恢复为新副本：'], ['en-US', 'Cloud generation restored as copy: '], ['ja-JP', 'クラウド世代を新しいコピーとして復元しました：'],
  ] as const)('%s 云端恢复成功提示只显示副本路径', async (locale, prefix) => {
    await openRestorePanel(locale)
    await restoreGeneration(locale)
    const notice = container.querySelector('p[role="status"]')?.textContent
    expect(notice).not.toContain(receipt.targetProjectId)
    expect(notice).toBe(prefix + receipt.targetProjectRoot)
  })

  it('导出时显示当前阶段，晚到的旧阶段不往回跳，资料被改整次重来时从读取作品重新显示，导出结束后不再显示（#702）', async () => {
    const exported = deferred<unknown>()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive-export') return { grantId: 'export-grant', displayName: 'book.anovel' }
      if (channel === 'project:archive-export') return exported.promise
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    const phase = () => container.querySelector('[data-testid="project-backup-panel"] section [role="status"]')?.textContent
    const exportId = () => (invoke.mock.calls.find(([channel]) => channel === 'project:archive-export')?.[1] as { exportId?: string } | undefined)?.exportId
    const emit = async (value: string, id = exportId(), round = 1) => act(async () => listeners.get('portable-export:progress')?.({ exportId: id, phase: value, round }))

    await act(async () => button('导出本地存档').click())
    expect(phase()).toBe('正在读取作品…')
    expect(exportId()).toEqual(expect.any(String))
    await emit('package', 'another-export')
    expect(phase()).toBe('正在读取作品…')
    await emit('check')
    expect(phase()).toBe('正在检查资料…')
    await emit('snapshot')
    expect(phase()).toBe('正在检查资料…')
    await emit('package')
    expect(phase()).toBe('正在打包存档…')
    await emit('snapshot', exportId(), 2)
    expect(phase()).toBe('正在读取作品…')
    await emit('check', exportId(), 2)
    expect(phase()).toBe('正在检查资料…')
    await emit('package', exportId(), 1)
    expect(phase()).toBe('正在检查资料…')

    await act(async () => exported.resolve({ success: true, receipt: { targetSha256: 'export-hash' } }))
    expect(phase()).toBeUndefined()
    expect(listeners.has('portable-export:progress')).toBe(false)
    expect(container.textContent).toContain('export-hash')
  })

  it('restores a local archive with no open project', async () => {
    useProjectStore.setState({ currentProject: null })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive-grant' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'restore-grant' }
      if (channel === 'project:archive-restore') return { success: true, receipt: { targetProjectId: 'restored-copy', targetProjectRoot: 'C:\\novels\\copy' } }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    expect(container.textContent).not.toContain('连接并绑定')
    expect(container.textContent).not.toContain('导出本地存档')
    await act(async () => button('从本地存档恢复副本').click())
    expect(invoke).toHaveBeenCalledWith('dialog:select-project-restore-target', '恢复副本')
    expect(invoke).toHaveBeenCalledWith('project:archive-restore', { archiveGrantId: 'archive-grant', targetGrantId: 'restore-grant' })
    expect(container.textContent).toContain('C:\\novels\\copy')
    expect(useProjectStore.getState().currentProject).toBeNull()
  })

  it.each(['same', 'book', 'account'] as const)('keeps parents only for the same cloud target: %s', async change => {
    const connectedAccount = change === 'account' ? { ...ACCOUNT, accountId: 'account-2' } : ACCOUNT
    const cloudBookId = change === 'book' ? 'another-book' : BINDING.cloudBookId
    invoke.mockImplementation(async (channel: string, request?: { cloudBookId?: string; lastSelectedParentGenerationIds: string[] }) => {
      if (channel === 'cloud-backup:view') return { success: true, binding: { ...BINDING, lastSelectedParentGenerationIds: [GENERATION.generationId] }, account: ACCOUNT }
      if (channel === 'cloud-backup:list') return { success: true, generations: [{ ...GENERATION, cloudBookId: request?.cloudBookId }] }
      if (channel === 'cloud-backup:connect') return { success: true, account: connectedAccount }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, binding: { ...BINDING, cloudBookId, localEndpointAccountId: connectedAccount.accountId, lastSelectedParentGenerationIds: request?.lastSelectedParentGenerationIds, revision: 4 } }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await act(async () => button('刷新云端世代').click())
    if (change === 'book') await fill('云书标识', cloudBookId)
    if (change === 'account') {
      await fill('密码或应用密钥', 'replacement-secret')
      await act(async () => button('连接并绑定').click())
    } else {
      await act(async () => button('确认父世代并重新绑定').click())
    }
    expect(invoke).toHaveBeenCalledWith('cloud-backup:confirm-binding', expect.objectContaining({
      localEndpointAccountId: connectedAccount.accountId, cloudBookId,
      lastSelectedParentGenerationIds: change === 'same' ? [GENERATION.generationId] : [],
    }))
    expect(container.querySelector('input[type="radio"]') !== null).toBe(change === 'same')
    if (change === 'book') {
      await act(async () => button('刷新云端世代').click())
      await act(async () => container.querySelector<HTMLInputElement>('li input[type="checkbox"]')!.click())
      await act(async () => button('确认父世代并重新绑定').click())
      expect(invoke).toHaveBeenLastCalledWith('cloud-backup:confirm-binding', expect.objectContaining({
        cloudBookId, lastSelectedParentGenerationIds: [GENERATION.generationId], expectedRevision: 4,
      }))
    }
  })

  it('uses the returned backup parent and revision when rebinding', async () => {
    const savedBinding = { ...BINDING, lastSelectedParentGenerationIds: [GENERATION.generationId], revision: 4 }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return { success: true, generation: GENERATION, binding: savedBinding, bindingSaved: true, backupPoint: 'point-1' }
      if (channel === 'cloud-backup:list') return { success: true, generations: [GENERATION] }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, binding: savedBinding }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await act(async () => container.querySelector<HTMLInputElement>('input[name="cloud-disclosure"]')!.click())
    await act(async () => button('立即云备份').click())
    await act(async () => button('刷新云端世代').click())
    expect(container.querySelector<HTMLInputElement>('li input[type="checkbox"]')?.checked).toBe(true)
    await act(async () => button('确认父世代并重新绑定').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:confirm-binding', expect.objectContaining({
      lastSelectedParentGenerationIds: [GENERATION.generationId], expectedRevision: 4,
    }))
  })

  it('reads the backup view once per project session across re-renders and locale changes', async () => {
    await renderPanel()
    await fill('WebDAV 地址', ACCOUNT.endpoint)
    await act(async () => { useProjectStore.setState({ currentProject: { ...(PROJECT as object) } as never }) })
    await act(async () => { useLocaleStore.setState({ interfaceLocale: 'en-US', locale: 'en-US' }) })
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)))

    expect(invoke.mock.calls.filter(([channel]) => channel === 'cloud-backup:view')).toEqual([['cloud-backup:view', SESSION]])

    await act(async () => { useProjectStore.setState({ currentProject: { ...(PROJECT as object), sessionLease: 'lease-2' } as never }) })
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)))

    expect(invoke.mock.calls.filter(([channel]) => channel === 'cloud-backup:view')).toEqual([
      ['cloud-backup:view', SESSION],
      ['cloud-backup:view', { ...SESSION, leaseId: 'lease-2' }],
    ])
  })

  it('guides an unconfigured project and connects before explicit binding', async () => {
    invoke.mockImplementation(async (channel: string, request?: unknown) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'cloud-backup:connect') return { success: true, state: 'connected', account: ACCOUNT }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, state: 'configured', binding: BINDING }
      throw new Error(`Unexpected IPC: ${channel} ${JSON.stringify(request)}`)
    })
    await renderPanel()
    expect(container.textContent).toContain('尚未配置 WebDAV')
    expect(invoke).toHaveBeenCalledWith('cloud-backup:view', SESSION)

    await fill('WebDAV 地址', ACCOUNT.endpoint)
    await fill('用户名', ACCOUNT.username)
    await fill('密码或应用密钥', 'secret-value')
    await fill('云书标识', 'cloud-book')
    await act(async () => button('连接并绑定').click())

    expect(invoke).toHaveBeenCalledWith('cloud-backup:connect', {
      endpoint: ACCOUNT.endpoint, username: ACCOUNT.username, secret: 'secret-value',
    })
    expect(invoke).toHaveBeenCalledWith('cloud-backup:confirm-binding', {
      projectSession: SESSION,
      localEndpointAccountId: 'account-1',
      cloudBookId: 'cloud-book',
      lastSelectedParentGenerationIds: [],
      expectedRevision: null,
    })
  })

  it('stages a new account for writable credential rotation without overwriting the old binding', async () => {
    const rotatedAccount = { ...ACCOUNT, accountId: 'account-2' }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:connect') return { success: true, state: 'connected', account: rotatedAccount }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, state: 'configured', binding: { ...BINDING, localEndpointAccountId: rotatedAccount.accountId, revision: 4 }, staleCredentialRetained: true }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await fill('密码或应用密钥', 'replacement-secret')
    await act(async () => button('连接并绑定').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:connect', {
      endpoint: ACCOUNT.endpoint, username: ACCOUNT.username, secret: 'replacement-secret',
    })
    expect(invoke).toHaveBeenCalledWith('cloud-backup:confirm-binding', expect.objectContaining({
      localEndpointAccountId: rotatedAccount.accountId, expectedRevision: BINDING.revision,
    }))
    expect(container.textContent).toContain('旧凭据未能清理')
  })

  const CONFLICT_SHOWN = '作品没有改动，也没有上传。云备份绑定刚被改过。请关闭并重新打开设置，再试一次。'
  const NOT_CLEARED = { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED' }
  it.each([
    ['清掉了', 'os-backed', { success: true, state: 'unconfigured', affectedBindings: 0 }, CONFLICT_SHOWN],
    ['也没清掉', 'os-backed', NOT_CLEARED, `${CONFLICT_SHOWN}刚填的密码没能从这台电脑上删掉，仍加密存在书童的数据文件夹里。`],
    ['也没清掉、密码只记在本次运行里', 'session-only', NOT_CLEARED, `${CONFLICT_SHOWN}刚填的密码没能清掉，还记在书童里，退出书童后就不在了。`],
  ] as const)('绑定确认撞上别处的改动、暂存账号%s：说出绑定刚被改过，没删掉的密码在哪也说清，不露码（#702）', async (_label, persistence, cleared, expected) => {
    const rotatedAccount = { ...ACCOUNT, accountId: 'account-2', persistence }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:connect') return { success: true, state: 'connected', account: rotatedAccount }
      if (channel === 'cloud-backup:confirm-binding') return { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BINDING_CONFLICT' }
      if (channel === 'cloud-backup:clear-credential') return cleared
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await fill('密码或应用密钥', 'replacement-secret')
    await act(async () => button('连接并绑定').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:clear-credential', rotatedAccount.accountId)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expected)
  })

  it('exports and restores a local copy with exact payloads without opening it', async () => {
    const openProject = vi.fn()
    useProjectStore.setState({ openProject })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive-export') return { grantId: 'export-grant', displayName: 'book.anovel' }
      if (channel === 'project:archive-export') return { success: true, receipt: { snapshotGeneration: '7', targetSha256: 'export-hash' } }
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive-grant', displayName: 'book.anovel' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'restore-target-grant', displayName: 'book-restored' }
      if (channel === 'project:archive-restore') return { success: true, receipt: { targetProjectId: 'copy-1', targetProjectRoot: 'C:\\novels\\book-restored' }, recentProjectUpdated: true }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('导出本地存档').click())
    expect(invoke).toHaveBeenCalledWith('dialog:select-project-archive-export', '第一部小说')
    expect(invoke).toHaveBeenCalledWith('project:archive-export', {
      targetArchiveGrantId: 'export-grant', projectSession: SESSION, exportId: expect.any(String),
    })
    expect(container.textContent).toContain('export-hash')

    await act(async () => button('从本地存档恢复副本').click())
    expect(invoke).toHaveBeenCalledWith('dialog:select-project-archive')
    expect(invoke).toHaveBeenCalledWith('dialog:select-project-restore-target', '第一部小说-恢复副本')
    expect(invoke).toHaveBeenCalledWith('project:archive-restore', {
      archiveGrantId: 'archive-grant', targetGrantId: 'restore-target-grant',
    })
    expect(container.textContent).toContain('C:\\novels\\book-restored')
    expect(openProject).not.toHaveBeenCalled()
    expect(useProjectStore.getState().currentProject).toBe(PROJECT)
    const archiveCalls = invoke.mock.calls.filter(([channel]) => String(channel).startsWith('project:archive-'))
    expect(archiveCalls).toHaveLength(2)
    for (const [channel, payload] of archiveCalls) {
      expect(JSON.stringify(payload), String(channel)).not.toMatch(/targetArchivePath|archivePath|targetProjectRoot|book\.anovel|book-restored/)
    }
  })

  it.each([
    ['正文里', { chapterNumber: 2, chapterTitle: '沉船', inTrash: false }, '第 2 章「沉船」'],
    ['回收站里', { chapterNumber: 2, chapterTitle: '沉船', inTrash: true }, '回收站里第 2 章「沉船」'],
  ])('导出存档去掉坏循环仍失败（%s）：指明章节并请作者反馈（#702）', async (_label, damagedReviewCycle, chapter) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive-export') return { grantId: 'export-grant', displayName: 'book.anovel' }
      if (channel === 'project:archive-export') return { success: false, errorCode: 'PORTABLE_UNSAFE_PROJECTION', error: 'PORTABLE_UNSAFE_PROJECTION', failure: { code: 'PORTABLE_UNSAFE_PROJECTION' }, damagedReviewCycle }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('导出本地存档').click())
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe(`作品没有改动。${chapter}有条审稿记录损坏，存档没生成。请把这条提示反馈给我们。`)
  })

  it.each([
    [{ errorCode: 'PORTABLE_CONTEXT_INVALID', error: 'PORTABLE_CONTEXT_INVALID' },
      '作品没有改动。导出途中作品被关掉或换掉了，存档没有生成。请重新打开这部作品，再点「导出本地存档」。'],
    [{ errorCode: 'PORTABLE_ASSET_UNSAFE', error: 'PORTABLE_ASSET_UNSAFE' },
      '作品没有改动。作品文件夹里有不认识的文件或链接，存档没有生成。请把这条提示反馈给我们。'],
    [{ errorCode: 'PORTABLE_ARCHIVE_SOURCE_UNSAFE', error: 'PORTABLE_ARCHIVE_SOURCE_UNSAFE' },
      '作品没有改动。作品文件夹里有不认识的文件或链接，存档没有生成。请把这条提示反馈给我们。'],
    [{ errorCode: 'PORTABLE_UNSAFE_PROJECTION', error: 'PORTABLE_UNSAFE_PROJECTION', failure: { code: 'PORTABLE_UNSAFE_PROJECTION' } },
      '作品没有改动。有一项数据无法安全打包，存档没有生成。请把这条提示反馈给我们。'],
    [{ errorCode: 'PORTABLE_EXPORT_AVATAR_DAMAGED', error: 'PORTABLE_EXPORT_AVATAR_DAMAGED' },
      '作品没有改动。有个角色头像文件坏了或不见了，存档没有生成。请在人物页给头像没显示的角色「选择头像」，再点「导出本地存档」。'],
    [{ errorCode: 'PORTABLE_EXPORT_UNRESOLVED_AVATAR_DAMAGED', error: 'PORTABLE_EXPORT_UNRESOLVED_AVATAR_DAMAGED' },
      '作品没有改动。一张没归到任何角色名下的旧头像文件坏了或不见了，存档没有生成。请把这条提示反馈给我们。'],
    [{ error: 'PORTABLE_PATH_UNSAFE' },
      '作品没有改动。有个文件的名字或位置放不进存档（提示词、技能、头像或定稿稿件），存档没有生成。请把这条提示反馈给我们。'],
    [{ error: 'PORTABLE_KNOWLEDGE_INVALID' },
      '作品没有改动。知识库里有份资料的记录不完整或已损坏，存档没有生成。请把这条提示反馈给我们。'],
  ])('导出存档失败时说出原因，不露原码：%o（#702）', async (failure, expected) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive-export') return { grantId: 'export-grant', displayName: 'book.anovel' }
      if (channel === 'project:archive-export') return { success: false, ...failure }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('导出本地存档').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expected)
  })

  it.each(['PORTABLE_ARCHIVE_SOURCE_CHANGED', 'PORTABLE_ARCHIVE_SOURCE_UNSAFE'])('从本地存档恢复时存档被改动或移走（%s）：说出原因，不露原码（#702）', async errorCode => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive-grant', displayName: 'book.anovel' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'restore-target-grant', displayName: 'book-restored' }
      if (channel === 'project:archive-restore') return { success: false, errorCode, error: errorCode }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('从本地存档恢复副本').click())
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('没有新建副本。恢复途中存档文件被改动或移走了。请确认存档还在原处，再点「从本地存档恢复副本」。')
  })

  it('恢复失败带着坏审稿循环的位置：仍说恢复的原因，不说「存档没生成」', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive-grant', displayName: 'book.anovel' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'restore-target-grant', displayName: 'book-restored' }
      if (channel === 'project:archive-restore') return {
        success: false, errorCode: 'PORTABLE_ARCHIVE_INVALID', error: 'PORTABLE_ARCHIVE_INVALID', failure: { code: 'PORTABLE_ARCHIVE_INVALID' },
        damagedReviewCycle: { chapterNumber: 2, chapterTitle: '沉船', inTrash: false },
      }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('从本地存档恢复副本').click())
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('没有新建副本。所选文件不是完整的书童存档，可能坏了或没下载完。请换一个存档，再点「从本地存档恢复副本」。')
  })

  it.each([
    ['PORTABLE_ARCHIVE_INVALID', '没有新建副本。所选文件不是完整的书童存档，可能坏了或没下载完。请换一个存档，再点「从本地存档恢复副本」。'],
    ['PORTABLE_SCHEMA_UNSUPPORTED', '没有新建副本。这个存档来自更新版本的书童。请先升级书童，再点「从本地存档恢复副本」。'],
    ['PORTABLE_ARCHIVE_TARGET_UNWRITABLE', '所选文件夹写不进去，可能没有权限或磁盘满了，里面可能留下没恢复完的副本文件夹，可以删掉。请换一个文件夹，再点「从本地存档恢复副本」。'],
  ])('从本地存档恢复失败（%s）：说出原因，不露原码（#702）', async (errorCode, expected) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive') return { grantId: 'archive-grant', displayName: 'book.anovel' }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'restore-target-grant', displayName: 'book-restored' }
      if (channel === 'project:archive-restore') return { success: false, errorCode, error: errorCode }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('从本地存档恢复副本').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expected)
  })

  it.each([
    ['CLOUD_BACKUP_AUTH_FAILED', '作品没有改动。WebDAV 没接受这组用户名和密码。请核对后重新填写，再点「连接并绑定」。'],
    ['CLOUD_BACKUP_NETWORK_FAILED', '作品没有改动。连不上 WebDAV 服务器。请检查网络和 WebDAV 地址，再试一次。'],
    ['CLOUD_BACKUP_PROXY_UNREACHABLE', '作品没有改动。连不上「网络代理」里设置的代理。请检查「主机地址」和「端口」，打开代理软件，或关掉「启用代理」，再试一次。'],
    ['CLOUD_BACKUP_REMOTE_INVALID', '作品没有改动。这个地址上的服务器没有按 WebDAV 回应。请核对 WebDAV 地址，再试一次。'],
    ['CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE', '作品没有改动。本机没存这个 WebDAV 账号的密码。请重新填写密码，再点「连接并绑定」。'],
    ['CLOUD_BACKUP_CANCELLED', '已取消，作品没有改动。'],
    ['CLOUD_BACKUP_RESTORE_FAILED', '云端存档已下载，但没能恢复成副本，所选文件夹里可能留下没恢复完的副本文件夹，可以删掉。请把这条提示反馈给我们。'],
    ['CLOUD_BACKUP_FAILED', '作品没有改动。云备份出了意外错误。请再试一次；还不行，请把这条提示反馈给我们。'],
    ['CLOUD_BACKUP_ENDPOINT_INVALID', '没有连接。WebDAV 地址要是 https:// 开头的完整网址，不能带 ?、# 或用户名密码。请改好地址，再点「连接并绑定」。'],
    ['CLOUD_BACKUP_BOOK_ID_INVALID', '作品没有改动。云书标识只能用英文字母、数字和 . _ : @ + -，且以字母或数字开头。请改好云书标识再试。'],
  ])('云备份操作失败（%s）：说出原因，不露原码（#702）', async (errorCode, expected) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:list') return { success: false, state: 'failed', errorCode }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('刷新云端世代').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expected)
  })

  it('读取云备份配置失败：说出原因，不露原码（#702）', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED' }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('作品没有改动。云备份出了意外错误。请再试一次；还不行，请把这条提示反馈给我们。')
  })

  it('云备份打包失败、指不出原因：说明没上传，并指向能看到具体原因的本地导出（#702）', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED', operationId: 'op-1' }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    const disclosure = container.querySelector<HTMLInputElement>('input[type="checkbox"][name="cloud-disclosure"]')!
    await act(async () => disclosure.click())
    await act(async () => button('立即云备份').click())
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('作品没有改动。打包这部作品时出了错，没有上传。点「导出本地存档」能看到具体原因。')
  })

  it('云备份遇到坏审修循环：英文界面指明章号并请作者反馈，不给删除办法（#702）', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED',
        operationId: 'op-1', damagedReviewCycle: { chapterNumber: 2, chapterTitle: '', inTrash: false } }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    const disclosure = container.querySelector<HTMLInputElement>('input[type="checkbox"][name="cloud-disclosure"]')!
    await act(async () => disclosure.click())
    await act(async () => button('Back up now').click())
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('Your book is unchanged. A review record in Chapter 2 is damaged, so no archive was made. Please report this message to us.')
  })

  it.each([
    ['zh-CN', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }],
      '本地存档已导出：sha-1。第 2 章「沉船」有条审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['en-US', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }],
      'Local archive exported: sha-1. A damaged review record in Chapter 2 "沉船" was left out of the archive. The text and other reviews are included.'],
    ['ja-JP', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: true }],
      'ローカルアーカイブをエクスポートしました：sha-1。ゴミ箱の第2章「沉船」のレビュー記録が破損していたため、アーカイブに含めませんでした。本文とその他のレビュー内容は含まれています。'],
  ] as const)('导出存档有坏循环没放进去（%s）：成功提示后面指明章节（#702）', async (locale, omittedReviewCycles, expected) => {
    useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'dialog:select-project-archive-export') return { grantId: 'export-grant', displayName: 'book.anovel' }
      if (channel === 'project:archive-export') return { success: true, receipt: { targetSha256: 'sha-1', omittedReviewCycles } }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button({ 'zh-CN': '导出本地存档', 'en-US': 'Export local archive', 'ja-JP': 'ローカルアーカイブをエクスポート' }[locale]).click())
    expect(container.querySelector('[role="status"]')?.textContent).toBe(expected)
  })

  it('云备份有多条坏循环没放进去：成功提示后面按章号列出（#702）', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return {
        success: true, state: 'backup-complete', operationId: 'op-1', generation: GENERATION,
        backupPoint: 'backup-point-7', bindingSaved: true, binding: BINDING,
        omittedReviewCycles: [{ chapterNumber: 5, chapterTitle: '', inTrash: false }, { chapterNumber: 2, chapterTitle: '沉船', inTrash: false }],
      }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    const disclosure = container.querySelector<HTMLInputElement>('input[type="checkbox"][name="cloud-disclosure"]')!
    await act(async () => disclosure.click())
    await act(async () => button('立即云备份').click())
    expect(container.querySelector('[role="status"]')?.textContent)
      .toBe('云备份完成：generation-1；备份点 backup-point-7。第 2 章「沉船」、第 5 章有审稿记录损坏，没放进存档。正文和其他审稿内容都在。')
  })

  it('requires disclosure before upload and shows the backup point and unsaved binding', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return {
        success: true, state: 'binding-not-saved', operationId: 'op-1', generation: GENERATION,
        backupPoint: 'backup-point-7', bindingSaved: false, binding: BINDING,
      }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('立即云备份').click())
    expect(invoke.mock.calls.filter(call => call[0] === 'cloud-backup:backup')).toHaveLength(0)
    expect(container.textContent).toContain('请先确认云端披露说明')

    const disclosure = container.querySelector<HTMLInputElement>('input[type="checkbox"][name="cloud-disclosure"]')!
    await act(async () => disclosure.click())
    await act(async () => button('立即云备份').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:backup', {
      operationId: expect.any(String), projectSession: SESSION, disclosureConfirmed: true,
    })
    expect(container.textContent).toContain('generation-1')
    expect(container.textContent).toContain('backup-point-7')
    expect(container.textContent).toContain('绑定未保存')
  })

  it('keeps origin-readonly unable to upload and exposes an explicit rebind path', async () => {
    invoke.mockImplementation(async (channel: string) => channel === 'cloud-backup:view'
      ? { success: true, state: 'configured', binding: { ...BINDING, mode: 'origin-readonly' }, account: null }
      : { success: true })
    await renderPanel()

    expect(container.textContent).toContain('来源只读')
    expect(button('立即云备份').disabled).toBe(true)
    expect(button('连接并绑定')).toBeTruthy()
    expect(invoke.mock.calls.filter(call => call[0] === 'cloud-backup:backup')).toHaveLength(0)
  })

  it('keeps the current project after list and restore-copy failures', async () => {
    let listAttempts = 0
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:list') {
        listAttempts += 1
        return listAttempts === 1
          ? { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_NETWORK_FAILED' }
          : { success: true, state: 'listed', generations: [GENERATION] }
      }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'cloud-target-grant', displayName: 'cloud-copy' }
      if (channel === 'cloud-backup:restore-copy') return { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_RESTORE_FAILED' }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('刷新云端世代').click())
    expect(container.textContent).toContain('连不上 WebDAV 服务器')
    expect(useProjectStore.getState().currentProject).toBe(PROJECT)

    await act(async () => button('刷新云端世代').click())
    const generationChoice = container.querySelector<HTMLInputElement>('input[type="radio"][value="generation-1"]')!
    await act(async () => generationChoice.click())
    await act(async () => button('恢复所选云端世代为副本').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:restore-copy', {
      operationId: expect.any(String), localEndpointAccountId: 'account-1', cloudBookId: 'cloud-book',
      generationId: 'generation-1', targetGrantId: 'cloud-target-grant',
    })
    expect(container.textContent).toContain('没能恢复成副本')
    expect(useProjectStore.getState().currentProject).toBe(PROJECT)
  })

  it('cancels deferred backup and restore-copy with each active operation id', async () => {
    const backup = deferred<unknown>()
    const restore = deferred<unknown>()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return backup.promise
      if (channel === 'cloud-backup:list') return { success: true, state: 'listed', generations: [GENERATION] }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'cloud-target-grant', displayName: 'cloud-copy' }
      if (channel === 'cloud-backup:restore-copy') return restore.promise
      if (channel === 'cloud-backup:cancel') return { success: true, cancelled: true }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => container.querySelector<HTMLInputElement>('input[name="cloud-disclosure"]')!.click())
    await act(async () => button('立即云备份').click())
    const backupOperationId = invoke.mock.calls.find(call => call[0] === 'cloud-backup:backup')?.[1].operationId
    await vi.waitFor(() => expect(button('取消当前云操作')).toBeTruthy())
    await act(async () => button('取消当前云操作').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:cancel', backupOperationId)
    expect(container.textContent).toContain('已发送取消请求')
    expect(container.textContent).not.toContain('云备份完成')
    await act(async () => backup.resolve({ success: false, state: 'cancelled', errorCode: 'CLOUD_BACKUP_CANCELLED' }))

    await act(async () => button('刷新云端世代').click())
    await act(async () => container.querySelector<HTMLInputElement>('input[value="generation-1"]')!.click())
    await act(async () => button('恢复所选云端世代为副本').click())
    const restoreOperationId = invoke.mock.calls.find(call => call[0] === 'cloud-backup:restore-copy')?.[1].operationId
    await vi.waitFor(() => expect(button('取消当前云操作')).toBeTruthy())
    await act(async () => button('取消当前云操作').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:cancel', restoreOperationId)
    expect(container.textContent).not.toContain('已恢复为新副本')
    await act(async () => restore.resolve({ success: false, state: 'cancelled', errorCode: 'CLOUD_BACKUP_CANCELLED' }))
  })

  it('clears a local credential only after the second confirmation and returns to unconfigured', async () => {
    let viewCount = 0
    const clearedBinding = {
      ...BINDING,
      mode: 'unconfigured' as const,
      revision: 4,
      lastSelectedParentGenerationIds: ['generation-parent'],
    }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') {
        viewCount += 1
        return viewCount === 1
          ? { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
          : { success: true, state: 'configured', binding: clearedBinding, account: null }
      }
      if (channel === 'cloud-backup:clear-credential') return { success: true, state: 'unconfigured', affectedBindings: 1 }
      if (channel === 'cloud-backup:connect') return { success: true, state: 'connected', account: ACCOUNT }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, state: 'configured', binding: { ...BINDING, revision: 5 } }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('清除本机凭据').click())
    expect(invoke.mock.calls.filter(call => call[0] === 'cloud-backup:clear-credential')).toHaveLength(0)
    expect(container.textContent).toContain('不会删除历史云世代')

    await act(async () => button('确认清除本机凭据').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:clear-credential', 'account-1')
    expect(container.textContent).toContain('尚未配置 WebDAV')
    expect(container.querySelector<HTMLInputElement>('input[name="cloud-disclosure"]')?.checked).toBe(false)
    expect(useProjectStore.getState().currentProject).toBe(PROJECT)

    await fill('密码或应用密钥', 'replacement-secret')
    await act(async () => button('连接并绑定').click())
    expect(invoke).toHaveBeenCalledWith('cloud-backup:confirm-binding', {
      projectSession: SESSION,
      localEndpointAccountId: 'account-1',
      cloudBookId: 'cloud-book',
      lastSelectedParentGenerationIds: ['generation-parent'],
      expectedRevision: 4,
    })
    expect(container.textContent).toContain('可写绑定')
    expect(useProjectStore.getState().currentProject).toBe(PROJECT)
  })

  it.each([
    ['session-only warning', { ...ACCOUNT, persistence: 'session-only' as const }, 'CLOUD_CREDENTIAL_SESSION_ONLY', true],
    ['os-backed credential', ACCOUNT, undefined, false],
  ] as const)('shows the correct persistence state after connect: %s', async (_label, connectedAccount, warning, expectsWarning) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'unconfigured', binding: null, account: null }
      if (channel === 'cloud-backup:connect') return { success: true, state: 'connected', account: connectedAccount, ...(warning ? { warning } : {}) }
      if (channel === 'cloud-backup:confirm-binding') return { success: true, state: 'configured', binding: BINDING }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await fill('WebDAV 地址', ACCOUNT.endpoint)
    await fill('用户名', ACCOUNT.username)
    await fill('密码或应用密钥', 'secret-value')
    await fill('云书标识', 'cloud-book')
    await act(async () => button('连接并绑定').click())

    const warningVisible = container.textContent?.includes('凭据仅当前会话保存，重启后需重新输入') ?? false
    expect(warningVisible).toBe(expectsWarning)
  })

  it('uses the unconfigured guidance for an explicit unconfigured binding', async () => {
    invoke.mockImplementation(async (channel: string) => channel === 'cloud-backup:view'
      ? { success: true, state: 'configured', binding: { ...BINDING, mode: 'unconfigured' }, account: null }
      : { success: true })
    await renderPanel()

    expect(container.textContent).toContain('尚未配置 WebDAV')
  })

  it('清凭据后刷新绑定状态失败：说明里不带码（#702）', async () => {
    let viewCount = 0
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') {
        viewCount += 1
        return viewCount === 1
          ? { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
          : { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED' }
      }
      if (channel === 'cloud-backup:clear-credential') return { success: true, state: 'unconfigured', affectedBindings: 1 }
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()

    await act(async () => button('清除本机凭据').click())
    await act(async () => button('确认清除本机凭据').click())

    expect(container.textContent).toContain('绑定状态刷新失败')
    expect(container.textContent).not.toContain('CLOUD_BACKUP_')
  })

  it('云备份刚完成时点取消：完成的提示留着，不被取消的回报盖掉（#702）', async () => {
    const backup = deferred<unknown>()
    const cancel = deferred<unknown>()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'cloud-backup:view') return { success: true, state: 'configured', binding: BINDING, account: ACCOUNT }
      if (channel === 'cloud-backup:backup') return backup.promise
      if (channel === 'cloud-backup:cancel') return cancel.promise
      throw new Error(`Unexpected IPC: ${channel}`)
    })
    await renderPanel()
    await act(async () => container.querySelector<HTMLInputElement>('input[name="cloud-disclosure"]')!.click())
    await act(async () => button('立即云备份').click())
    await vi.waitFor(() => expect(button('取消当前云操作')).toBeTruthy())
    await act(async () => button('取消当前云操作').click())

    await act(async () => backup.resolve({
      success: true, state: 'backup-complete', operationId: 'op', generation: GENERATION, backupPoint: 'snapshot-7',
      bindingSaved: true, binding: { ...BINDING, revision: 4 },
    }))
    await act(async () => cancel.resolve({ success: true, cancelled: false }))

    expect(container.textContent).toContain('云备份完成')
    expect(container.textContent).not.toContain('无法取消')
  })
})
