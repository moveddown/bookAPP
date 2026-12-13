import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { CloudBackupFailure, CloudBackupProjectSessionContext } from '../../../src/shared/cloud-backup'
import { damagedReviewCycleMessage, displayedErrorMessage, failureText, receivedIpcResult, resultFailure } from '../../../src/i18n/app-errors'
import type { Failure } from '../../../src/shared/failure'
import { publicIpcResult } from '../../ipc/handle'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import { ExternalFileGrantService } from '../../services/external-file-grant-service'
import { WebDavBackupError, WebDavBackupService } from '../../services/webdav-backup-service'
import { CloudProjectBindingStore, type CloudProjectBinding } from '../../services/cloud-project-binding-store'
import {
  registerCloudBackupController,
  type CloudBackupControllerDependencies,
} from '../cloud-backup-controller'
import { removeDirectoryWithWindowsRetry } from '../../utils/remove-directory'
import { ProjectArchiveServiceError } from '../../services/project-archive-service'
import { exportPortableProjectInWorker, portableExportsRunning, type PortableExportWorkerOptions } from '../../services/portable-export-host'
import { portableExportWorkerForTest } from '../../../test/helpers/portable-export-worker'
import { restorePortableProject } from '../../services/project-restore-service'
import { closeProjectDatabase, getProjectDb, initProjectDatabase } from '../../database'
import { importText } from '../../knowledge-base'
import { closeConnection } from '../../vector-store'
import { resolveManuscriptTarget } from '../../services/manuscript-publisher'
import { CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { SchemaMigrationError } from '../../migrations/registry'
import { continuityBaseline, SCHEMA8_CONTINUITY_ARCHIVE, SCHEMA8_EXPECTED_BASELINE } from '../../../test/helpers/schema8-continuity-archive'
import { createProjectArchiveRoundtripFixture } from '../../../test/desktop/project-archive.fixture'
import { breakReviewProof, seedReviewedBook } from '../../../test/helpers/review-cycle-fixture'
import { extractPortableProjectArchive, PortableProjectArchiveError } from '../../services/portable-project-archive'

vi.mock('../../utils/remove-directory', async importOriginal => {
  const actual = await importOriginal<typeof import('../../utils/remove-directory')>()
  return { removeDirectoryWithWindowsRetry: vi.fn(actual.removeDirectoryWithWindowsRetry) }
})

function busyError(): NodeJS.ErrnoException {
  const lockedPath = 'C:\\private\\cloud-backup-staging\\x'
  return Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${lockedPath}'`), {
    code: 'EBUSY', syscall: 'rmdir', path: lockedPath,
  })
}

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const PROJECT = '11111111-1111-4111-8111-111111111111'
const TARGET_PROJECT = '22222222-2222-4222-8222-222222222222'
const ACCOUNT = '33333333-3333-4333-8333-333333333333'
const ROTATED_ACCOUNT = '99999999-9999-4999-8999-999999999999'
const BOOK = '44444444-4444-4444-8444-444444444444'
const GENERATED_BOOK = '55555555-5555-4555-8555-555555555555'
const OPERATION = '66666666-6666-4666-8666-666666666666'
const OTHER_OPERATION = '77777777-7777-4777-8777-777777777777'
const GENERATION = '88888888-8888-4888-8888-888888888888'
const PARENT = 'parent-generation'
const roots: string[] = []

const session: CloudBackupProjectSessionContext = {
  projectId: PROJECT,
  leaseId: 'lease-a',
  projectPath: 'C:\\books\\source',
}

const writable: CloudProjectBinding = {
  localProjectId: PROJECT,
  cloudBookId: BOOK,
  localEndpointAccountId: ACCOUNT,
  lastSelectedParentGenerationIds: [PARENT],
  mode: 'writable',
  revision: 7,
}

const generation = {
  cloudBookId: BOOK,
  generationId: GENERATION,
  parentGenerationIds: [PARENT],
  createdAt: '2026-09-21T00:00:00.000Z',
  originProjectId: PROJECT,
  portableSnapshotGeneration: 'snapshot-a',
  archiveSha256: 'a'.repeat(64),
  archiveByteSize: 42,
  hasSibling: false,
  siblingGenerationIds: [],
}

type Handler = (_event: unknown, argument: unknown) => unknown

const SENDER_ID = 17
const OTHER_SENDER_ID = 18

function fixture(overrides: Partial<CloudBackupControllerDependencies> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-backup-controller-'))
  roots.push(root)
  const handlers = new Map<string, Handler>()
  const order: string[] = []
  const clock = { now: 1_000 }
  const grants = new ExternalFileGrantService({ now: () => clock.now })
  const ipc = { handle: vi.fn((channel: string, handler: Handler) => handlers.set(channel, handler)) }
  const deps: CloudBackupControllerDependencies = {
    ipc,
    credentialStore: {
      list: vi.fn(() => [{ accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' as const }]),
      save: vi.fn(input => ({ metadata: { accountId: input.accountId ?? ACCOUNT, endpoint: input.endpoint, username: input.username, persistence: 'os-backed' as const } })),
      resolveSecret: vi.fn(() => ({
        metadata: { accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' as const },
        secret: 'top-secret',
      })),
      clear: vi.fn(() => true),
    },
    bindingStore: {
      get: vi.fn(() => writable),
      list: vi.fn(() => [writable]),
      saveWritable: vi.fn(input => ({ ...writable, ...input, mode: 'writable' as const, revision: input.expectedRevision === null ? 1 : input.expectedRevision + 1 })),
      saveOriginReadonly: vi.fn(input => ({ ...input, mode: 'origin-readonly' as const, revision: 1 })),
      markAccountUnconfigured: vi.fn(() => 1),
    },
    webDav: {
      checkConnection: vi.fn(async () => { order.push('check') }),
      appendGeneration: vi.fn(async () => { order.push('append'); return generation }),
      listGenerations: vi.fn(async () => [generation]),
      downloadGeneration: vi.fn(async input => {
        order.push('download')
        fs.writeFileSync(input.targetArchivePath, 'archive')
        return { generationId: GENERATION, targetArchivePath: input.targetArchivePath, archiveSha256: 'a'.repeat(64), archiveByteSize: 7 }
      }),
    },
    exportPortableProject: vi.fn(async input => {
      order.push('export')
      fs.writeFileSync(input.targetArchivePath, 'archive')
      return {
        originProjectId: PROJECT,
        snapshotGeneration: 'snapshot-a',
        targetSha256: 'a'.repeat(64),
        targetByteSize: 7,
        sourceEvidence: { schemaVersion: 1, schemaFingerprint: 'fingerprint', tableCount: 1, fieldCount: 1 },
        entryCount: 1,
        requiresRuntimeFreezeGuard: true as const,
      }
    }),
    restorePortableProject: vi.fn(async input => {
      order.push('restore')
      return {
        originProjectId: PROJECT,
        targetProjectId: TARGET_PROJECT,
        targetProjectRoot: input.targetProjectRoot,
        snapshotGeneration: 'snapshot-a',
        portableDatabaseSha256: 'b'.repeat(64),
        requiresRuntimeFreezeGuard: true as const,
      }
    }),
    assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: 'lease-a', rootPath: session.projectPath })),
    getCurrentProjectPath: vi.fn(() => session.projectPath),
    sameCanonicalProjectRoot: vi.fn(() => true),
    getGlobalDataRoot: vi.fn(() => root),
    resolveRestoreTargetGrant: vi.fn((event, grantId) => grants.resolveExactPath({
      grantId, webContentsId: (event as { sender: { id: number } }).sender.id, operation: 'create',
    })),
    readRestoredProjectName: vi.fn(() => '恢复后的真实书名'),
    registerRecentProject: vi.fn(),
    idFactory: vi.fn(() => GENERATED_BOOK),
    now: vi.fn(() => new Date('2026-09-21T01:00:00.000Z')),
    ...overrides,
  }
  registerCloudBackupController(deps)
  const invoke = async (channel: string, argument: unknown, senderId = SENDER_ID) => (
    handlers.get(channel)!({ sender: { id: senderId } }, argument)
  )
  const restoreTarget = (name: string, options: { senderId?: number; operations?: Array<'read' | 'create'> } = {}) => {
    const grant = grants.issueNewChild({
      webContentsId: options.senderId ?? SENDER_ID,
      filePath: path.join(root, name),
      operations: options.operations ?? ['create'],
      ttlMs: 60_000,
      maxUses: 1,
    })
    return { grantId: grant.grantId, path: path.join(fs.realpathSync.native(root), name) }
  }
  return { deps, invoke, order, root, grants, clock, restoreTarget }
}

let worker: PortableExportWorkerOptions
beforeAll(async () => { worker = await portableExportWorkerForTest() }, 60_000)

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('registerCloudBackupController', () => {
  it('checks a connection before saving and returns only renderer-safe credential metadata', async () => {
    const f = fixture()
    vi.mocked(f.deps.credentialStore.save).mockImplementation(input => {
      f.order.push('save')
      return {
        metadata: { accountId: ACCOUNT, endpoint: input.endpoint, username: input.username, persistence: 'session-only' },
        warning: 'CLOUD_CREDENTIAL_SESSION_ONLY',
      }
    })

    const result = await f.invoke('cloud-backup:connect', {
      endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret',
    })

    expect(f.order).toEqual(['check', 'save'])
    expect(result).toEqual({
      success: true,
      state: 'connected',
      account: { accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'session-only' },
      warning: 'CLOUD_CREDENTIAL_SESSION_ONLY',
    })
    expect(JSON.stringify(result)).not.toContain('top-secret')
  })

  it('does not persist a credential when the controlled connection check fails', async () => {
    const f = fixture()
    vi.mocked(f.deps.webDav.checkConnection).mockRejectedValue(new WebDavBackupError('WEBDAV_AUTH'))

    const result = await f.invoke('cloud-backup:connect', {
      endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret',
    })

    expect(result).toEqual({ success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_AUTH_FAILED', failure: { code: 'CLOUD_BACKUP_AUTH_FAILED' } })
    expect(f.deps.credentialStore.save).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain('top-secret')
  })

  it.each(['http://dav.example.test/root/', 'dav.example.test/root', 'https://dav.example.test/root/?token=1', 'https://writer:pw@dav.example.test/root/'])(
    '作者填的 WebDAV 地址不合规（%s）：说清地址要求，不露原码（#702）', async endpoint => {
      const fetchImpl = vi.fn()
      const f = fixture({ webDav: new WebDavBackupService({ fetchImpl }) })

      const result = await f.invoke('cloud-backup:connect', { endpoint, username: 'writer', secret: 'top-secret' }) as CloudBackupFailure

      expect(displayedErrorMessage(shown('zh-CN'), new Error(result.errorCode)))
        .toBe('没有连接。WebDAV 地址要是 https:// 开头的完整网址，不能带 ?、# 或用户名密码。请改好地址，再点「连接并绑定」。')
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(f.deps.credentialStore.save).not.toHaveBeenCalled()
    })

  it('作者粘贴的密码带了制表符：说是用户名或密码的问题，不叫作者改地址（#702）', async () => {
    const fetchImpl = vi.fn()
    const f = fixture({ webDav: new WebDavBackupService({ fetchImpl }) })

    const result = await f.invoke('cloud-backup:connect', { endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret	' }) as CloudBackupFailure

    expect(displayedErrorMessage(shown('zh-CN'), new Error(result.errorCode)))
      .toBe('没有连接。用户名或密码里带了看不见的字符（比如复制时带进来的制表符）。请重新输入，再点「连接并绑定」。')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('作者填的云书标识有中文：绑定和刷新云端世代都说清标识要求，不露原码（#702）', async () => {
    const fetchImpl = vi.fn()
    const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-binding-store-'))
    roots.push(storeRoot)
    const f = fixture({ webDav: new WebDavBackupService({ fetchImpl }), bindingStore: new CloudProjectBindingStore(storeRoot) })
    const expected = '作品没有改动。云书标识只能用英文字母、数字和 . _ : @ + -，且以字母或数字开头。请改好云书标识再试。'

    const bound = await f.invoke('cloud-backup:confirm-binding', {
      projectSession: session, localEndpointAccountId: ACCOUNT, cloudBookId: '我的书', lastSelectedParentGenerationIds: [], expectedRevision: null,
    }) as CloudBackupFailure
    const listed = await f.invoke('cloud-backup:list', { localEndpointAccountId: ACCOUNT, cloudBookId: '我的书' }) as CloudBackupFailure

    expect(displayedErrorMessage(shown('zh-CN'), new Error(bound.errorCode))).toBe(expected)
    expect(displayedErrorMessage(shown('zh-CN'), new Error(listed.errorCode))).toBe(expected)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('revalidates the current project for view and explicit binding confirmation', async () => {
    const f = fixture()

    await expect(f.invoke('cloud-backup:view', session)).resolves.toMatchObject({
      success: true, state: 'configured', binding: writable,
    })
    await expect(f.invoke('cloud-backup:confirm-binding', {
      projectSession: session,
      localEndpointAccountId: ACCOUNT,
      lastSelectedParentGenerationIds: [PARENT],
      expectedRevision: null,
    })).resolves.toMatchObject({
      success: true,
      state: 'configured',
      binding: { cloudBookId: GENERATED_BOOK, mode: 'writable', revision: 1 },
    })
    expect(f.deps.assertCurrentProjectContext).toHaveBeenCalledTimes(2)
    expect(f.deps.bindingStore.saveWritable).toHaveBeenCalledWith(expect.objectContaining({
      localProjectId: PROJECT,
      cloudBookId: GENERATED_BOOK,
      expectedRevision: null,
    }))
  })

  it('retires the old credential only after a successful account rotation leaves it unreferenced', async () => {
    const f = fixture()
    const rotated = { ...writable, localEndpointAccountId: ROTATED_ACCOUNT, revision: 8 }
    vi.mocked(f.deps.credentialStore.resolveSecret).mockImplementation(accountId => ({
      metadata: { accountId, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' },
      secret: 'replacement-secret',
    }))
    vi.mocked(f.deps.bindingStore.saveWritable).mockReturnValue(rotated)
    vi.mocked(f.deps.bindingStore.list).mockReturnValue([rotated])

    await expect(f.invoke('cloud-backup:confirm-binding', {
      projectSession: session, localEndpointAccountId: ROTATED_ACCOUNT,
      cloudBookId: BOOK, lastSelectedParentGenerationIds: [], expectedRevision: writable.revision,
    })).resolves.toMatchObject({ success: true, binding: rotated })
    expect(f.deps.credentialStore.clear).toHaveBeenCalledWith(ACCOUNT)
  })

  it('preserves the old credential while another project still uses it', async () => {
    const f = fixture()
    const rotated = { ...writable, localEndpointAccountId: ROTATED_ACCOUNT, revision: 8 }
    vi.mocked(f.deps.credentialStore.resolveSecret).mockImplementation(accountId => ({
      metadata: { accountId, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' },
      secret: 'replacement-secret',
    }))
    vi.mocked(f.deps.bindingStore.saveWritable).mockReturnValue(rotated)
    vi.mocked(f.deps.bindingStore.list).mockReturnValue([rotated, { ...writable, localProjectId: TARGET_PROJECT }])

    await expect(f.invoke('cloud-backup:confirm-binding', {
      projectSession: session, localEndpointAccountId: ROTATED_ACCOUNT,
      cloudBookId: BOOK, lastSelectedParentGenerationIds: [], expectedRevision: writable.revision,
    })).resolves.toMatchObject({ success: true, binding: rotated })
    expect(f.deps.credentialStore.clear).not.toHaveBeenCalled()
  })

  it('shows retained binding history as unconfigured when its secret is unavailable', async () => {
    const f = fixture()
    vi.mocked(f.deps.credentialStore.resolveSecret).mockReturnValue({
      metadata: { accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' },
      secret: null,
    })

    await expect(f.invoke('cloud-backup:view', session)).resolves.toEqual({
      success: true,
      state: 'unconfigured',
      binding: writable,
      account: { accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' },
    })
  })

  it('never upgrades an origin-readonly binding through view or backup', async () => {
    const readonly = { ...writable, mode: 'origin-readonly' as const }
    const f = fixture({ bindingStore: {
      get: vi.fn(() => readonly),
      list: vi.fn(() => [readonly]),
      saveWritable: vi.fn(),
      saveOriginReadonly: vi.fn(),
      markAccountUnconfigured: vi.fn(() => 0),
    } })

    await expect(f.invoke('cloud-backup:view', session)).resolves.toMatchObject({ binding: readonly })
    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BINDING_READ_ONLY', failure: { code: 'CLOUD_BACKUP_BINDING_READ_ONLY' }, operationId: OPERATION,
    })
    expect(f.deps.bindingStore.saveWritable).not.toHaveBeenCalled()
    expect(f.deps.exportPortableProject).not.toHaveBeenCalled()
  })

  it('exports before networking and advances only the captured binding revision and parents', async () => {
    const f = fixture()

    const result = await f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })

    expect(f.order).toEqual(['export', 'append'])
    expect(f.deps.webDav.appendGeneration).toHaveBeenCalledWith(expect.objectContaining({
      cloudBookId: BOOK,
      originProjectId: PROJECT,
      portableSnapshotGeneration: 'snapshot-a',
      parentGenerationIds: [PARENT],
    }))
    expect(f.deps.bindingStore.saveWritable).toHaveBeenCalledWith({
      localProjectId: PROJECT,
      cloudBookId: BOOK,
      localEndpointAccountId: ACCOUNT,
      lastSelectedParentGenerationIds: [GENERATION],
      expectedRevision: 7,
    })
    expect(result).toMatchObject({
      success: true, state: 'backup-complete', operationId: OPERATION,
      backupPoint: 'snapshot-a', bindingSaved: true,
    })
    expect(fs.readdirSync(path.join(f.root, 'cloud-backup-staging'))).toEqual([])
  })

  it('导出途中取消：worker 终止，不上传，暂存目录里不留临时目录（#702）', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker({
          ...input,
          onProgress: phase => { if (phase === 'snapshot') void f.invoke('cloud-backup:cancel', OPERATION) },
        }, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION,
        projectSession: { ...session, projectPath: project.sourceRoot }, disclosureConfirmed: true })

      expect(result).toMatchObject({ success: false, errorCode: 'CLOUD_BACKUP_CANCELLED', failure: { code: 'CLOUD_BACKUP_CANCELLED' } })
      expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
      expect(fs.readdirSync(path.join(f.root, 'cloud-backup-staging'))).toEqual([])
      expect(portableExportsRunning()).toBe(0)
    } finally { project.dispose() }
  })

  it('backs up a real project whose author import left several effect receipts (#607)', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      expect(project.sourceProjectId).toBe(PROJECT)
      const projectSession = { ...session, projectPath: project.sourceRoot }
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker(input, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION, projectSession, disclosureConfirmed: true })

      expect(result).toMatchObject({ success: true, state: 'backup-complete', operationId: OPERATION })
      expect(f.deps.webDav.appendGeneration).toHaveBeenCalledWith(expect.objectContaining({ originProjectId: project.sourceProjectId }))
    } finally { project.dispose() }
  })

  it('章名含全角「？：」的定稿：稿件名和知识库文档名都带标点，照常上传（#723）', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      const title = '为什么？真相：开始'
      const fileName = resolveManuscriptTarget({ projectRoot: project.sourceRoot, chapterNumber: 20, chapterTitle: title,
        finalizationId: project.chapter20FinalizationId, reserved: new Set() }).fileName
      const db = new Sqlite(project.sourceDatabasePath)
      try {
        db.prepare('UPDATE finalization_outbox_all SET chapter_title=?, target_file_name=? WHERE finalization_id=?')
          .run(title, fileName, project.chapter20FinalizationId)
      } finally { db.close() }
      initProjectDatabase(project.sourceRoot)
      try {
        await importText(project.chapter20Body, `第20章 ${title}.txt`, project.sourceRoot, 'openai',
          { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', modelName: 'none' }, { mode: 'fts-only' })
      } finally { closeProjectDatabase(); closeConnection(project.sourceRoot) }
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker(input, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION,
        projectSession: { ...session, projectPath: project.sourceRoot }, disclosureConfirmed: true })

      expect(result).toMatchObject({ success: true, state: 'backup-complete', operationId: OPERATION })
      expect(f.deps.webDav.appendGeneration).toHaveBeenCalledOnce()
    } finally { project.dispose() }
  })

  it('真实项目有一条坏审修循环：照常上传，上传的存档里没有这条循环，成功结果指明章节（#702）', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      initProjectDatabase(project.sourceRoot)
      const items = seedReviewedBook(getProjectDb()!, 2, { firstChapter: 31 })
      for (const item of items) getProjectDb()!.prepare('UPDATE generation_roots SET budget_json=? WHERE root_action_id=?').run(JSON.stringify({
        maxPhysicalRequests: 1, maxTokenLiability: 100, maxOutputPerRequest: 100, maxActiveElapsedMs: 1000 }), item.seeded.call.rootActionId)
      getProjectDb()!.prepare("INSERT INTO blueprints(chapter_number,title) VALUES(32,'沉船') ON CONFLICT(chapter_number) DO UPDATE SET title=excluded.title").run()
      breakReviewProof(getProjectDb()!, items[1]!)
      closeProjectDatabase()
      const projectSession = { ...session, projectPath: project.sourceRoot }
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker(input, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })
      let uploadedCycles: unknown[] = []
      vi.mocked(f.deps.webDav.appendGeneration).mockImplementationOnce(async input => {
        const unpacked = await extractPortableProjectArchive({ archivePath: input.archivePath, stagingParentPath: fs.mkdtempSync(path.join(f.root, 'unpack-')) })
        const archived = new Sqlite(path.join(unpacked.stagingPath, 'project.db'), { readonly: true })
        try { uploadedCycles = archived.prepare('SELECT review_id FROM review_cycles ORDER BY review_id').pluck().all() } finally { archived.close() }
        return generation
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION, projectSession, disclosureConfirmed: true })

      expect(result).toMatchObject({ success: true, state: 'backup-complete', operationId: OPERATION,
        omittedReviewCycles: [{ chapterNumber: 32, chapterTitle: '沉船', inTrash: false }] })
      expect(uploadedCycles).toEqual([items[0]!.seeded.reviewId])
    } finally { closeProjectDatabase(); project.dispose() }
  })

  it('真实项目有主键为 NULL、又指不出章节的循环：作者看到「有一项数据无法安全打包」，不是错误码（#702）', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      initProjectDatabase(project.sourceRoot)
      const db = getProjectDb()!
      const items = seedReviewedBook(db, 2, { firstChapter: 31 })
      db.prepare('UPDATE generation_roots SET budget_json=?').run(JSON.stringify({
        maxPhysicalRequests: 1, maxTokenLiability: 100, maxOutputPerRequest: 100, maxActiveElapsedMs: 1000 }))
      const cycleId = db.prepare('SELECT cycle_id FROM review_cycles WHERE review_id=?').pluck().get(items[1]!.seeded.reviewId)
      db.prepare('DELETE FROM review_cycle_merges WHERE cycle_id=?').run(cycleId)
      db.prepare('DELETE FROM review_findings WHERE cycle_id=?').run(cycleId)
      db.prepare('UPDATE review_cycles SET cycle_id=NULL WHERE cycle_id=?').run(cycleId)
      db.prepare('UPDATE reviews SET source_draft_version=source_draft_version+1 WHERE id=?').run(items[1]!.seeded.reviewId)
      closeProjectDatabase()
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker(input, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION,
        projectSession: { ...session, projectPath: project.sourceRoot }, disclosureConfirmed: true }) as CloudBackupFailure

      expect(result).toMatchObject({ success: false, errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED', failure: { code: 'CLOUD_BACKUP_ARCHIVE_FAILED' } })
      expect(result.damagedReviewCycle && damagedReviewCycleMessage(shown('zh-CN'), result.damagedReviewCycle))
        .toBe('作品没有改动。有一项数据无法安全打包，存档没有生成。请把这条提示反馈给我们。')
      expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
    } finally { closeProjectDatabase(); project.dispose() }
  })

  it('真实项目去掉坏循环仍过不了投影、又指不出章节：作者看到「有一项数据无法安全打包」，不是错误码（#702）', async () => {
    const project = await createProjectArchiveRoundtripFixture()
    try {
      initProjectDatabase(project.sourceRoot)
      const items = seedReviewedBook(getProjectDb()!, 2, { firstChapter: 31 })
      getProjectDb()!.prepare('UPDATE generation_roots SET budget_json=? WHERE root_action_id=?').run(JSON.stringify({
        maxPhysicalRequests: 1, maxTokenLiability: 100, maxOutputPerRequest: 100, maxActiveElapsedMs: 1000 }), items[0]!.seeded.call.rootActionId)
      getProjectDb()!.prepare('UPDATE reviews SET base_draft_id=?, review_index=99 WHERE id=?').run(items[0]!.seeded.draftId, items[1]!.seeded.reviewId)
      getProjectDb()!.prepare("UPDATE generation_roots SET action_json='{}' WHERE root_action_id=?").run(items[1]!.seeded.call.rootActionId)
      closeProjectDatabase()
      const f = fixture({
        exportPortableProject: input => exportPortableProjectInWorker(input, worker),
        assertCurrentProjectContext: vi.fn(() => ({ projectId: PROJECT, leaseId: session.leaseId, rootPath: project.sourceRoot })),
        getCurrentProjectPath: vi.fn(() => project.sourceRoot),
      })

      const result = await f.invoke('cloud-backup:backup', { operationId: OPERATION,
        projectSession: { ...session, projectPath: project.sourceRoot }, disclosureConfirmed: true }) as CloudBackupFailure

      expect(result).toMatchObject({ success: false, errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED', failure: { code: 'CLOUD_BACKUP_ARCHIVE_FAILED' } })
      expect(result.damagedReviewCycle && damagedReviewCycleMessage(shown('zh-CN'), result.damagedReviewCycle))
        .toBe('作品没有改动。有一项数据无法安全打包，存档没有生成。请把这条提示反馈给我们。')
      expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
    } finally { closeProjectDatabase(); project.dispose() }
  })

  it('restores a backup uploaded before M08 as a current project with its continuity baseline', async () => {
    const f = fixture({ restorePortableProject })
    vi.mocked(f.deps.webDav.downloadGeneration).mockImplementation(async input => {
      fs.copyFileSync(SCHEMA8_CONTINUITY_ARCHIVE, input.targetArchivePath)
      return { generationId: GENERATION, targetArchivePath: input.targetArchivePath, archiveSha256: 'a'.repeat(64), archiveByteSize: 1 }
    })
    const target = f.restoreTarget('restored')

    const result = await f.invoke('cloud-backup:restore-copy', {
      operationId: OPERATION, localEndpointAccountId: ACCOUNT, cloudBookId: BOOK, generationId: GENERATION, targetGrantId: target.grantId,
    })

    expect(result).toMatchObject({ success: true })
    initProjectDatabase(target.path)
    try {
      expect(getProjectDb()!.pragma('user_version', { simple: true })).toBe(CURRENT_DESKTOP_SCHEMA_VERSION)
      expect(continuityBaseline(getProjectDb()!)).toEqual(SCHEMA8_EXPECTED_BASELINE)
      expect(getProjectDb()!.prepare('SELECT stable_fact_key,chapter_number,reason,revoked FROM consistency_exemptions').all())
        .toEqual([{ stable_fact_key: 'death:老周', chapter_number: null, reason: '作者安排：老周假死', revoked: 0 }])
    } finally { closeProjectDatabase() }
  })

  it('requires disclosure before export and resolves the upload secret only after export', async () => {
    const f = fixture()

    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: false,
    })).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED', failure: { code: 'CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED' }, operationId: OPERATION,
    })
    vi.mocked(f.deps.credentialStore.resolveSecret).mockReturnValue({
      metadata: { accountId: ACCOUNT, endpoint: 'https://dav.example.test/root/', username: 'writer', persistence: 'os-backed' },
      secret: null,
    })
    await expect(f.invoke('cloud-backup:backup', {
      operationId: OTHER_OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE', failure: { code: 'CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE' }, operationId: OTHER_OPERATION,
    })
    expect(f.deps.exportPortableProject).toHaveBeenCalledOnce()
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('does not upload with a credential cleared while export is in flight', async () => {
    let finishExport!: () => void
    const exportGate = new Promise<void>(resolve => { finishExport = resolve })
    let current: CloudProjectBinding = writable
    const f = fixture()
    vi.mocked(f.deps.bindingStore.get).mockImplementation(() => current)
    vi.mocked(f.deps.exportPortableProject).mockImplementation(async input => {
      await exportGate
      fs.writeFileSync(input.targetArchivePath, 'archive')
      return {
        originProjectId: PROJECT, snapshotGeneration: 'snapshot-a', targetSha256: 'a'.repeat(64), targetByteSize: 7,
        sourceEvidence: { schemaVersion: 1, schemaFingerprint: 'x', tableCount: 1, fieldCount: 1 },
        entryCount: 1, requiresRuntimeFreezeGuard: true,
      }
    })
    const pending = f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })
    await vi.waitFor(() => expect(f.deps.exportPortableProject).toHaveBeenCalledOnce())
    expect(f.deps.credentialStore.resolveSecret).not.toHaveBeenCalled()
    current = { ...writable, mode: 'unconfigured', revision: 8 }
    vi.mocked(f.deps.credentialStore.resolveSecret).mockReturnValue(null)

    finishExport()
    await expect(pending).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_NOT_CONFIGURED', failure: { code: 'CLOUD_BACKUP_NOT_CONFIGURED' }, operationId: OPERATION,
    })
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
    expect(f.deps.assertCurrentProjectContext).toHaveBeenCalledTimes(2)
  })

  it('does not upload to an old account or book after a rebind during export', async () => {
    let finishExport!: () => void
    const exportGate = new Promise<void>(resolve => { finishExport = resolve })
    let current: CloudProjectBinding = writable
    const f = fixture()
    vi.mocked(f.deps.bindingStore.get).mockImplementation(() => current)
    vi.mocked(f.deps.exportPortableProject).mockImplementation(async input => {
      await exportGate
      fs.writeFileSync(input.targetArchivePath, 'archive')
      return {
        originProjectId: PROJECT, snapshotGeneration: 'snapshot-a', targetSha256: 'a'.repeat(64), targetByteSize: 7,
        sourceEvidence: { schemaVersion: 1, schemaFingerprint: 'x', tableCount: 1, fieldCount: 1 },
        entryCount: 1, requiresRuntimeFreezeGuard: true,
      }
    })
    const pending = f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })
    await vi.waitFor(() => expect(f.deps.exportPortableProject).toHaveBeenCalledOnce())
    current = {
      ...writable,
      cloudBookId: GENERATED_BOOK,
      localEndpointAccountId: TARGET_PROJECT,
      lastSelectedParentGenerationIds: ['new-parent'],
      revision: 8,
    }

    finishExport()
    await expect(pending).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BINDING_CONFLICT', failure: { code: 'CLOUD_BACKUP_BINDING_CONFLICT' }, operationId: OPERATION,
    })
    expect(f.deps.credentialStore.resolveSecret).not.toHaveBeenCalled()
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('keeps a successful remote generation when saving the advanced binding conflicts', async () => {
    const f = fixture()
    vi.mocked(f.deps.bindingStore.saveWritable).mockImplementation(() => { throw new Error('CLOUD_BINDING_REVISION_CONFLICT') })

    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toMatchObject({
      success: true,
      state: 'binding-not-saved',
      operationId: OPERATION,
      generation,
      bindingSaved: false,
      binding: null,
    })
    expect(f.deps.webDav.appendGeneration).toHaveBeenCalledOnce()
  })

  it('waits for an in-flight export after cancellation and never starts the network upload', async () => {
    let finishExport!: () => void
    const exportGate = new Promise<void>(resolve => { finishExport = resolve })
    const f = fixture()
    vi.mocked(f.deps.exportPortableProject).mockImplementation(async input => {
      await exportGate
      fs.writeFileSync(input.targetArchivePath, 'archive')
      return {
        originProjectId: PROJECT, snapshotGeneration: 'snapshot-a', targetSha256: 'a'.repeat(64), targetByteSize: 7,
        sourceEvidence: { schemaVersion: 1, schemaFingerprint: 'x', tableCount: 1, fieldCount: 1 },
        entryCount: 1, requiresRuntimeFreezeGuard: true,
      }
    })
    const pending = f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })
    await vi.waitFor(() => expect(f.deps.exportPortableProject).toHaveBeenCalledOnce())

    await expect(f.invoke('cloud-backup:cancel', OPERATION)).resolves.toEqual({ success: true, cancelled: true })
    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_OPERATION_CONFLICT', failure: { code: 'CLOUD_BACKUP_OPERATION_CONFLICT' }, operationId: OPERATION,
    })
    finishExport()
    await expect(pending).resolves.toEqual({
      success: false, state: 'cancelled', errorCode: 'CLOUD_BACKUP_CANCELLED', failure: { code: 'CLOUD_BACKUP_CANCELLED' }, operationId: OPERATION,
    })
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('打包时全书审修循环校验失败：错误码不变，带上坏循环所在的章，不上传（#702）', async () => {
    const f = fixture()
    const damagedReviewCycle = { chapterNumber: 2, chapterTitle: '沉船', inTrash: false }
    vi.mocked(f.deps.exportPortableProject).mockRejectedValueOnce(
      new SchemaMigrationError('MIGRATION_VERIFICATION_FAILED', damagedReviewCycle))

    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED', failure: { code: 'CLOUD_BACKUP_ARCHIVE_FAILED' }, operationId: OPERATION, damagedReviewCycle,
    })
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('打包时资料重来一次仍被改：作者看到「备份时资料被改了」和该点的按钮，不是错误码，不上传（#744）', async () => {
    const f = fixture()
    vi.mocked(f.deps.exportPortableProject).mockRejectedValueOnce(new ProjectArchiveServiceError('PORTABLE_EXPORT_SOURCE_CHANGED'))

    const result = await f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    }) as CloudBackupFailure

    expect(result).toMatchObject({ success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_SOURCE_CHANGED', failure: { code: 'CLOUD_BACKUP_SOURCE_CHANGED' } })
    expect(displayedErrorMessage(shown('zh-CN'), new Error(result.errorCode)))
      .toBe('作品没有改动。备份时资料被改了，没有上传。请再点「立即云备份」。')
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('头像文件坏了：作者看到「头像文件损坏了」和该点的按钮，不说资料被改，不上传（#744）', async () => {
    const f = fixture()
    vi.mocked(f.deps.exportPortableProject).mockRejectedValueOnce(new ProjectArchiveServiceError('PORTABLE_EXPORT_AVATAR_DAMAGED'))

    const result = await f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    }) as CloudBackupFailure

    expect(result).toMatchObject({ success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_AVATAR_DAMAGED', failure: { code: 'CLOUD_BACKUP_AVATAR_DAMAGED' } })
    expect(displayedErrorMessage(shown('zh-CN'), new Error(result.errorCode)))
      .toBe('作品没有改动。有个角色头像文件坏了或不见了，没有上传。请在人物页给头像没显示的角色「选择头像」，再点「立即云备份」。')
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('打包时有审修循环没放进存档：照常上传，成功结果带上这些循环所在的章（#702）', async () => {
    const f = fixture()
    const omittedReviewCycles = [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }]
    const exported = vi.mocked(f.deps.exportPortableProject).getMockImplementation()!
    vi.mocked(f.deps.exportPortableProject).mockImplementationOnce(async input => ({ ...await exported(input), omittedReviewCycles }))

    await expect(f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })).resolves.toMatchObject({ success: true, state: 'backup-complete', operationId: OPERATION, omittedReviewCycles })
    expect(f.deps.webDav.appendGeneration).toHaveBeenCalledOnce()
  })

  it('lists every explicit book generation with resolved main-process credentials', async () => {
    const f = fixture()

    await expect(f.invoke('cloud-backup:list', {
      localEndpointAccountId: ACCOUNT, cloudBookId: BOOK,
    })).resolves.toEqual({ success: true, state: 'listed', generations: [generation] })
    expect(f.deps.webDav.listGenerations).toHaveBeenCalledWith({
      account: { endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret' },
      cloudBookId: BOOK,
    })
  })

  it('所选云端世代的存档文件对不上校验：说世代坏了、换一个世代，不叫作者改地址（#702）', async () => {
    const f = fixture()
    const target = f.restoreTarget('damaged-generation')
    vi.mocked(f.deps.webDav.downloadGeneration).mockRejectedValue(new WebDavBackupError('WEBDAV_REMOTE_INVALID'))

    const result = await f.invoke('cloud-backup:restore-copy', {
      operationId: OTHER_OPERATION, localEndpointAccountId: ACCOUNT, cloudBookId: BOOK, generationId: GENERATION, targetGrantId: target.grantId,
    }) as CloudBackupFailure

    expect(displayedErrorMessage(shown('zh-CN'), new Error(result.errorCode)))
      .toBe('没有新建副本。所选云端世代的存档文件坏了。请选另一个云端世代，再点「恢复所选云端世代为副本」。')
    expect(f.deps.restorePortableProject).not.toHaveBeenCalled()
  })

  it('restores a copy without switching sessions and reports independent binding and recent-list failures', async () => {
    const f = fixture()
    const restored = f.restoreTarget('restored')
    const restoredAgain = f.restoreTarget('restored-2')
    vi.mocked(f.deps.bindingStore.saveOriginReadonly).mockImplementation(() => { throw new Error('CLOUD_BINDING_REVISION_CONFLICT') })

    const result = await f.invoke('cloud-backup:restore-copy', {
      operationId: OTHER_OPERATION,
      localEndpointAccountId: ACCOUNT,
      cloudBookId: BOOK,
      generationId: GENERATION,
      targetGrantId: restored.grantId,
    })

    expect(f.order).toEqual(['download', 'restore'])
    expect(f.deps.restorePortableProject).toHaveBeenCalledWith(expect.objectContaining({
      targetProjectRoot: restored.path, signal: expect.any(AbortSignal),
    }))
    expect(f.deps.bindingStore.saveOriginReadonly).toHaveBeenCalledWith({
      localProjectId: TARGET_PROJECT,
      cloudBookId: BOOK,
      localEndpointAccountId: ACCOUNT,
      lastSelectedParentGenerationIds: [GENERATION],
    })
    expect(f.deps.readRestoredProjectName).toHaveBeenCalledWith(restored.path)
    expect(f.deps.registerRecentProject).toHaveBeenCalledWith({
      name: '恢复后的真实书名', path: restored.path, projectId: TARGET_PROJECT, updatedAt: '2026-09-21T01:00:00.000Z',
    })
    expect(result).toMatchObject({
      success: true, state: 'binding-not-saved', bindingSaved: false, binding: null, recentProjectUpdated: true,
      receipt: { targetProjectId: TARGET_PROJECT },
    })
    expect(f.deps.assertCurrentProjectContext).not.toHaveBeenCalled()

    vi.mocked(f.deps.bindingStore.saveOriginReadonly).mockReturnValue({
      ...writable, localProjectId: TARGET_PROJECT, mode: 'origin-readonly', revision: 1,
      lastSelectedParentGenerationIds: [GENERATION],
    })
    vi.mocked(f.deps.registerRecentProject).mockImplementation(() => { throw new Error('recent list locked') })
    await expect(f.invoke('cloud-backup:restore-copy', {
      operationId: OPERATION,
      localEndpointAccountId: ACCOUNT,
      cloudBookId: BOOK,
      generationId: GENERATION,
      targetGrantId: restoredAgain.grantId,
    })).resolves.toMatchObject({
      success: true, state: 'restore-complete', bindingSaved: true, recentProjectUpdated: false,
    })
  })

  describe('restore-copy target grants', () => {
    const request = (targetGrantId?: string, extra: Record<string, unknown> = {}) => ({
      operationId: OTHER_OPERATION,
      localEndpointAccountId: ACCOUNT,
      cloudBookId: BOOK,
      generationId: GENERATION,
      ...(targetGrantId === undefined ? {} : { targetGrantId }),
      ...extra,
    })
    const refused = { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' }, operationId: OTHER_OPERATION }

    function expectNothingReached(f: ReturnType<typeof fixture>) {
      expect(f.deps.webDav.downloadGeneration).not.toHaveBeenCalled()
      expect(f.deps.restorePortableProject).not.toHaveBeenCalled()
      expect(f.deps.bindingStore.saveOriginReadonly).not.toHaveBeenCalled()
      expect(f.deps.registerRecentProject).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(f.root, 'cloud-backup-staging'))).toBe(false)
    }

    it('refuses a renderer-supplied raw target path before any download or restore', async () => {
      const f = fixture()

      await expect(f.invoke('cloud-backup:restore-copy', request(undefined, {
        targetProjectRoot: path.join(f.root, 'attacker-copy'),
      }))).resolves.toEqual(refused)
      await expect(f.invoke('cloud-backup:restore-copy', request('forged-grant', {
        targetProjectRoot: path.join(f.root, 'attacker-copy'),
      }))).resolves.toEqual(refused)

      expectNothingReached(f)
      expect(fs.existsSync(path.join(f.root, 'attacker-copy'))).toBe(false)
    })

    it('restores only to the granted target even when a raw path accompanies a valid grant', async () => {
      const f = fixture()
      const target = f.restoreTarget('chosen-copy')

      await expect(f.invoke('cloud-backup:restore-copy', request(target.grantId, {
        targetProjectRoot: path.join(f.root, 'attacker-copy'),
      }))).resolves.toMatchObject({ success: true })

      expect(f.deps.restorePortableProject).toHaveBeenCalledOnce()
      expect(f.deps.restorePortableProject).toHaveBeenCalledWith(expect.objectContaining({ targetProjectRoot: target.path }))
    })

    it('refuses grants of another window, without the create operation, or already consumed', async () => {
      const f = fixture()

      await expect(f.invoke('cloud-backup:restore-copy', request(f.restoreTarget('other-window').grantId), OTHER_SENDER_ID))
        .resolves.toEqual(refused)
      await expect(f.invoke('cloud-backup:restore-copy', request(f.restoreTarget('read-only', { operations: ['read'] }).grantId)))
        .resolves.toEqual(refused)
      expectNothingReached(f)

      const once = f.restoreTarget('once')
      await expect(f.invoke('cloud-backup:restore-copy', request(once.grantId))).resolves.toMatchObject({ success: true })
      await expect(f.invoke('cloud-backup:restore-copy', request(once.grantId))).resolves.toEqual(refused)
      expect(f.deps.restorePortableProject).toHaveBeenCalledOnce()
    })

    it('refuses an expired grant and a directory-scope grant issued for another purpose', async () => {
      const f = fixture()
      const expired = f.restoreTarget('expired')
      const directory = f.grants.issueDirectory({
        webContentsId: SENDER_ID, directoryPath: f.root, operations: ['create', 'write'], ttlMs: 60_000, maxUses: 1,
      })
      await expect(f.invoke('cloud-backup:restore-copy', request(directory.grantId))).resolves.toEqual(refused)
      f.clock.now += 60_001

      await expect(f.invoke('cloud-backup:restore-copy', request(expired.grantId))).resolves.toEqual(refused)

      expectNothingReached(f)
    })
  })

  it('does not create an origin binding when the credential is cleared during download', async () => {
    let finishDownload!: () => void
    const downloadGate = new Promise<void>(resolve => { finishDownload = resolve })
    const f = fixture()
    const target = f.restoreTarget('restored-after-clear')
    vi.mocked(f.deps.webDav.downloadGeneration).mockImplementation(async input => {
      await downloadGate
      fs.writeFileSync(input.targetArchivePath, 'archive')
      return { generationId: GENERATION, targetArchivePath: input.targetArchivePath, archiveSha256: 'a'.repeat(64), archiveByteSize: 7 }
    })
    const pending = f.invoke('cloud-backup:restore-copy', {
      operationId: OPERATION,
      localEndpointAccountId: ACCOUNT,
      cloudBookId: BOOK,
      generationId: GENERATION,
      targetGrantId: target.grantId,
    })
    await vi.waitFor(() => expect(f.deps.webDav.downloadGeneration).toHaveBeenCalledOnce())
    vi.mocked(f.deps.credentialStore.resolveSecret).mockReturnValue(null)

    finishDownload()
    await expect(pending).resolves.toMatchObject({
      success: true,
      state: 'binding-not-saved',
      bindingSaved: false,
      binding: null,
      recentProjectUpdated: true,
      receipt: { targetProjectId: TARGET_PROJECT },
    })
    expect(f.deps.restorePortableProject).toHaveBeenCalledOnce()
    expect(f.deps.bindingStore.saveOriginReadonly).not.toHaveBeenCalled()
    expect(f.deps.credentialStore.resolveSecret).toHaveBeenCalledTimes(2)
  })

  it('marks every account binding unconfigured before clearing its secret', async () => {
    const f = fixture()
    vi.mocked(f.deps.bindingStore.markAccountUnconfigured).mockImplementation(() => {
      f.order.push('unbind')
      throw new Error('disk locked')
    })
    vi.mocked(f.deps.credentialStore.clear).mockImplementation(() => { f.order.push('clear'); return true })

    await expect(f.invoke('cloud-backup:clear-credential', ACCOUNT)).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED', failure: { code: 'CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED' },
    })
    expect(f.order).toEqual(['unbind'])
    expect(f.deps.credentialStore.clear).not.toHaveBeenCalled()

    vi.mocked(f.deps.bindingStore.markAccountUnconfigured).mockImplementation(() => { f.order.push('unbind'); return 2 })
    await expect(f.invoke('cloud-backup:clear-credential', ACCOUNT)).resolves.toEqual({
      success: true, state: 'unconfigured', affectedBindings: 2,
    })
    expect(f.order.slice(-2)).toEqual(['unbind', 'clear'])
  })

  it('rejects malformed cancellation identifiers without creating operation state', async () => {
    const f = fixture()

    await expect(f.invoke('cloud-backup:cancel', 'not-a-uuid')).resolves.toEqual({
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' },
    })
  })

  it('keeps a completed backup successful when Windows staging cleanup stays busy', async () => {
    const f = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(removeDirectoryWithWindowsRetry).mockRejectedValueOnce(busyError())

    const result = await f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })

    expect(result).toMatchObject({
      success: true, state: 'backup-complete', operationId: OPERATION, bindingSaved: true,
      generation: { generationId: GENERATION },
    })
    expect(f.deps.bindingStore.saveWritable).toHaveBeenCalledTimes(1)
    expect(removeDirectoryWithWindowsRetry).toHaveBeenCalledWith(
      expect.stringContaining(path.join(f.root, 'cloud-backup-staging', `${OPERATION}-`)),
    )
    expect(warn).toHaveBeenCalledWith('[cloud-backup] staging cleanup deferred', 'EBUSY')
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|cloud-backup-staging|resource busy/u)
  })

  it('keeps a completed restore copy successful when Windows staging cleanup stays busy', async () => {
    const f = fixture()
    const target = f.restoreTarget('restored')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(removeDirectoryWithWindowsRetry).mockRejectedValueOnce(busyError())

    const result = await f.invoke('cloud-backup:restore-copy', {
      operationId: OTHER_OPERATION,
      localEndpointAccountId: ACCOUNT,
      cloudBookId: BOOK,
      generationId: GENERATION,
      targetGrantId: target.grantId,
    })

    expect(result).toMatchObject({
      success: true, state: 'restore-complete', operationId: OTHER_OPERATION, bindingSaved: true,
      receipt: { targetProjectId: TARGET_PROJECT },
    })
    expect(warn).toHaveBeenCalledWith('[cloud-backup] staging cleanup deferred', 'EBUSY')
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|resource busy/u)
  })

  it('logs only name, code and syscall for a genuinely unmapped failure', async () => {
    const f = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(f.deps.webDav.appendGeneration).mockRejectedValueOnce(Object.assign(
      new Error("EACCES: permission denied, open 'C:\\private\\backup.ainovel' top-secret"),
      { code: 'EACCES', syscall: 'open', path: 'C:\\private\\backup.ainovel' },
    ))

    const result = await f.invoke('cloud-backup:backup', {
      operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
    })

    expect(result).toEqual({ success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED', failure: { code: 'CLOUD_BACKUP_FAILED' }, operationId: OPERATION })
    expect(f.deps.bindingStore.saveWritable).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('[cloud-backup] unmapped failure', { name: 'Error', code: 'EACCES', syscall: 'open' })
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|top-secret|permission denied/u)
    expect(fs.readdirSync(path.join(f.root, 'cloud-backup-staging'))).toEqual([])
  })

  it('returns fixed failure codes without leaking secrets or raw server errors', async () => {
    const f = fixture()
    vi.mocked(f.deps.webDav.listGenerations).mockRejectedValue(new Error('server echoed top-secret at https://private.example'))

    const result = await f.invoke('cloud-backup:list', {
      localEndpointAccountId: ACCOUNT, cloudBookId: BOOK,
    })

    expect(result).toEqual({ success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED', failure: { code: 'CLOUD_BACKUP_FAILED' } })
    expect(JSON.stringify(result)).not.toMatch(/top-secret|private\.example/u)
  })
})

describe('云备份报错说出真正的原因（#702）', () => {
  const zh = (result: unknown) => displayedErrorMessage(shown('zh-CN'), (result as CloudBackupFailure).errorCode)
  const backup = (f: ReturnType<typeof fixture>) => f.invoke('cloud-backup:backup', {
    operationId: OPERATION, projectSession: session, disclosureConfirmed: true,
  })
  const restoreCopy = (f: ReturnType<typeof fixture>) => f.invoke('cloud-backup:restore-copy', {
    operationId: OPERATION, localEndpointAccountId: ACCOUNT, cloudBookId: BOOK, generationId: GENERATION,
    targetGrantId: f.restoreTarget('restored').grantId,
  })
  const diskFull = (file?: string) => Object.assign(new Error('ENOSPC: no space left on device, write'), {
    code: 'ENOSPC', syscall: 'write', ...(file ? { path: file } : {}),
  })

  it('书童数据文件夹盘满、建不了暂存目录：说数据文件夹写不进，不说意外错误', async () => {
    const f = fixture()
    vi.spyOn(fs, 'mkdtempSync').mockImplementation(() => { throw diskFull() })

    const result = await backup(f)

    expect(zh(result)).toBe('作品没有改动。书童的数据文件夹写不进去，可能磁盘满了或没有权限。请腾出磁盘空间，再试一次。')
    expect(f.deps.exportPortableProject).not.toHaveBeenCalled()
  })

  it('打包写进暂存目录时盘满：说数据文件夹写不进，不叫作者去「导出本地存档」看原因', async () => {
    const f = fixture()
    vi.mocked(f.deps.exportPortableProject).mockImplementation(async input => {
      throw diskFull(path.join(input.attemptParentPath, 'attempt', 'project.db'))
    })

    const result = await backup(f)

    expect(zh(result)).toContain('数据文件夹写不进去')
    expect(zh(result)).not.toContain('导出本地存档')
    expect(f.deps.webDav.appendGeneration).not.toHaveBeenCalled()
  })

  it('下载云端世代时本机盘满：说数据文件夹写不进，不说连不上服务器', async () => {
    const f = fixture()
    vi.mocked(f.deps.webDav.downloadGeneration).mockRejectedValue(diskFull())

    const result = await restoreCopy(f)

    expect(zh(result)).toContain('数据文件夹写不进去')
    expect(f.deps.restorePortableProject).not.toHaveBeenCalled()
  })

  const denied = (code: string, file?: string) => Object.assign(new Error(`${code}: denied`), {
    code, ...(file ? { path: file } : {}),
  })

  it.each(['EACCES', 'EPERM', 'EROFS'])('书童数据文件夹没有写权限（%s）：建暂存目录、打包、下载都说数据文件夹写不进', async code => {
    const mkdtemp = fixture()
    vi.spyOn(fs, 'mkdtempSync').mockImplementationOnce(() => { throw denied(code) })
    expect(zh(await backup(mkdtemp))).toContain('数据文件夹写不进去')

    const pack = fixture()
    vi.mocked(pack.deps.exportPortableProject).mockImplementation(async input => {
      throw denied(code, path.join(input.attemptParentPath, 'attempt', 'project.db'))
    })
    expect(zh(await backup(pack))).toContain('数据文件夹写不进去')

    const download = fixture()
    vi.mocked(download.deps.webDav.downloadGeneration).mockRejectedValue(denied(code))
    expect(zh(await restoreCopy(download))).toContain('数据文件夹写不进去')
  })

  it('打包时读作品文件被拒（路径不在暂存目录）：仍叫作者去「导出本地存档」看原因，不怪数据文件夹', async () => {
    const f = fixture()
    vi.mocked(f.deps.exportPortableProject).mockRejectedValue(denied('EPERM', path.join(os.tmpdir(), 'my-book', 'chapters', '1.md')))

    const result = await backup(f)

    expect(result).toMatchObject({ errorCode: 'CLOUD_BACKUP_ARCHIVE_FAILED', failure: { code: 'CLOUD_BACKUP_ARCHIVE_FAILED' } })
  })

  it('云端世代来自更新版本的书童：说先升级，没有新建副本', async () => {
    const f = fixture()
    vi.mocked(f.deps.restorePortableProject).mockRejectedValue(new PortableProjectArchiveError('PORTABLE_SCHEMA_UNSUPPORTED'))

    const result = await restoreCopy(f)

    expect(zh(result)).toBe('没有新建副本。这个云端世代来自更新版本的书童。请先升级书童，再点「恢复所选云端世代为副本」。')
  })

  it.each([
    ['解包暂存写不进', () => new PortableProjectArchiveError('PORTABLE_ARCHIVE_TARGET_UNWRITABLE')],
    ['装副本时盘满', () => diskFull(path.join(os.tmpdir(), 'restored', '.ai-novel', 'project.db'))],
  ])('恢复时所选文件夹写不进（%s）：说换个文件夹，提醒可能留下没恢复完的副本', async (_label, error) => {
    const f = fixture()
    vi.mocked(f.deps.restorePortableProject).mockRejectedValue(error())

    const result = await restoreCopy(f)

    expect(zh(result)).toBe('所选文件夹写不进去，可能没有权限或磁盘满了，里面可能留下没恢复完的副本文件夹，可以删掉。请换一个文件夹，再点「恢复所选云端世代为副本」。')
  })

  it.each([
    ['所选位置不安全', async () => { throw new Error('PORTABLE_RESTORE_UNSAFE_TARGET') }],
    ['暂存目录里下载的存档被占用', async (input: { archivePath: string }) => {
      throw Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM', path: input.archivePath })
    }],
  ])('其余恢复失败（%s）仍按装到一半处理：不说没有新建副本，也不怪所选文件夹', async (_label, restore) => {
    const f = fixture()
    vi.mocked(f.deps.restorePortableProject).mockImplementation(restore)

    const result = await restoreCopy(f)

    expect(result).toMatchObject({ errorCode: 'CLOUD_BACKUP_RESTORE_FAILED', failure: { code: 'CLOUD_BACKUP_RESTORE_FAILED' } })
    expect(zh(result)).toContain('没恢复完的副本文件夹')
  })

  it('云操作刚结束时点取消：回报已无法取消，不当成失败', async () => {
    const f = fixture()
    await backup(f)

    await expect(f.invoke('cloud-backup:cancel', OPERATION)).resolves.toEqual({ success: true, cancelled: false })
  })

  it('清凭据半途失败后面板仍显示可写、点立即云备份：说还没绑定好，不说意外问题', async () => {
    const f = fixture()
    vi.mocked(f.deps.bindingStore.get).mockReturnValue({ ...writable, mode: 'unconfigured', revision: 8 })

    const result = await backup(f)

    expect(zh(result)).toBe('作品没有改动，也没有上传。这本书的云备份还没绑定好。请关闭并重新打开设置，再点「连接并绑定」。')
  })

  it('绑定刚被别处改过：说没有上传，请重新打开设置', async () => {
    const f = fixture()
    vi.mocked(f.deps.bindingStore.saveWritable).mockImplementation(() => { throw new Error('CLOUD_BINDING_REVISION_CONFLICT') })

    const result = await f.invoke('cloud-backup:confirm-binding', {
      projectSession: session, localEndpointAccountId: ACCOUNT, cloudBookId: BOOK,
      lastSelectedParentGenerationIds: [], expectedRevision: 7,
    })

    expect(zh(result)).toBe('作品没有改动，也没有上传。云备份绑定刚被改过。请关闭并重新打开设置，再试一次。')
  })

  it('连上了但本机存不下凭据：说数据文件夹写不进', async () => {
    const f = fixture()
    vi.mocked(f.deps.credentialStore.save).mockImplementation(() => { throw diskFull() })

    const result = await f.invoke('cloud-backup:connect', {
      endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret',
    })

    expect(zh(result)).toContain('数据文件夹写不进去')
  })
})

describe('作品、归档、更新与云备份失败的说明与 master 逐字相同', () => {
  it.each(['zh-CN', 'en-US'] as const)('%s', async locale => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const shownText = async (raw: unknown) => {
      const result = receivedIpcResult(publicIpcResult(await raw)) as { success: boolean; failure?: Failure; errorCode?: string }
      expect(result.success).toBe(false)
      return failureText(shown(locale), resultFailure(result))
    }
    vi.mocked(f.deps.webDav.checkConnection).mockRejectedValueOnce(new WebDavBackupError('WEBDAV_AUTH'))
    expect({
      connectAuth: await shownText(f.invoke('cloud-backup:connect', { endpoint: 'https://dav.example.test/root/', username: 'writer', secret: 'top-secret' })),
      connectInputInvalid: await shownText(f.invoke('cloud-backup:connect', null)),
      cancelInputInvalid: await shownText(f.invoke('cloud-backup:cancel', 'not-a-uuid')),
      backupWithoutDisclosure: await shownText(f.invoke('cloud-backup:backup', { operationId: '33333333-3333-4333-8333-333333333333', disclosureConfirmed: false })),
      listCredentialUnavailable: await shownText(f.invoke('cloud-backup:list', { localEndpointAccountId: 'missing', cloudBookId: 'book' })),
    }).toMatchSnapshot()
  })
})
