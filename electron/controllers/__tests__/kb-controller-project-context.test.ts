import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  currentProjectPath: 'C:/projects/A',
  handlers: new Map<string, IpcHandler>(),
  run: vi.fn(),
  assertCurrentProjectContext: vi.fn(),
  assertKnowledgeBaseStoragePathSupported: vi.fn(),
  projectStoragePreflightFailure: vi.fn(),
  readJsonFile: vi.fn(),
  resolveReferenceImportAuthority: vi.fn(),
  commitReferenceImportReceipt: vi.fn(),
  getRun: vi.fn(),
  knowledgeDocumentChapters: vi.fn(() => new Map<string, number>()),
}))

vi.mock('electron', () => ({
  app: { getLocale: vi.fn(() => 'zh-CN') },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    }),
  },
}))

vi.mock('../../database', () => ({
  getCurrentProjectPath: () => mocks.currentProjectPath,
}))

vi.mock('../../services/project-access', () => ({
  projectAccess: {
    assertCurrentProjectContext: mocks.assertCurrentProjectContext,
  },
}))

vi.mock('../../services/project-storage-preflight', () => ({
  assertKnowledgeBaseStoragePathSupported: mocks.assertKnowledgeBaseStoragePathSupported,
  projectStoragePreflightFailure: mocks.projectStoragePreflightFailure,
}))

vi.mock('../../utils/config-utils', () => ({
  readJsonFile: mocks.readJsonFile,
  GLOBAL_CONFIG_PATH: 'global.json',
  DEFAULT_GLOBAL_CONFIG: {},
  MODELS_CONFIG_PATH: 'models.json',
}))

vi.mock('../../services/knowledge-base-loader', () => ({
  knowledgeBaseLoader: { run: mocks.run },
}))

vi.mock('../../repositories/import-run-repository', () => ({
  ImportRunRepository: {
    resolveReferenceImportAuthority: mocks.resolveReferenceImportAuthority,
    commitReferenceImportReceipt: mocks.commitReferenceImportReceipt,
    get: mocks.getRun,
  },
}))

vi.mock('../../repositories/finalization-repository', () => ({
  FinalizationRepository: { knowledgeDocumentChapters: mocks.knowledgeDocumentChapters },
}))

vi.mock('../../i18n', () => ({
  mainText: vi.fn((_locale: string, zh: string) => zh),
  mainErrorDisplayLocale: vi.fn((locale: string | undefined) => locale ?? 'zh-CN'),
}))

import { getEmbeddingConfig, getRerankConfig, registerKBController } from '../kb-controller'

function rawHandler(channel: string): IpcHandler {
  const registered = mocks.handlers.get(channel)
  if (!registered) throw new Error(`Missing IPC handler: ${channel}`)
  return registered
}

function handler(channel: string): IpcHandler {
  const registered = rawHandler(channel)
  return async (event, ...args) => {
    const expectedProjectPath = args.at(-1)
    if (typeof expectedProjectPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(expectedProjectPath)) {
      return registered(event, ...args)
    }
    return registered(event, ...args, {
      projectId: 'project-A',
      leaseId: 'lease-A',
      projectPath: mocks.currentProjectPath,
    })
  }
}

beforeAll(() => {
  registerKBController()
})

beforeEach(() => {
  mocks.currentProjectPath = 'C:/projects/A'
  vi.clearAllMocks()
  mocks.readJsonFile.mockImplementation((_path: string, fallback: unknown) => fallback)
  mocks.resolveReferenceImportAuthority.mockReturnValue({
    chapterNumber: 1,
    title: 'Chapter 1',
    content: 'frozen text',
    contentFingerprint: 'a'.repeat(64),
    stableKey: 'reference:key:1:fingerprint',
  })
  mocks.assertCurrentProjectContext.mockImplementation((context: { projectPath?: string } | undefined, currentProjectPath: string) => {
    if (!context?.projectPath) throw new Error('PROJECT_SESSION_REQUIRED')
    if (context.projectPath !== currentProjectPath) {
      throw new Error('PROJECT_SESSION_DATABASE_MISMATCH')
    }
    return { rootPath: currentProjectPath }
  })
  mocks.assertKnowledgeBaseStoragePathSupported.mockImplementation(() => undefined)
  mocks.projectStoragePreflightFailure.mockImplementation((error: unknown) => (
    error instanceof Error
    && 'code' in error
    && error.code === 'PROJECT_STORAGE_PATH_UNSUPPORTED'
      ? { success: false, errorCode: 'PROJECT_STORAGE_PATH_UNSUPPORTED', error: error.message }
      : undefined
  ))
})

describe('knowledge-base controller project context guard', () => {
  it('marks documents that a finalization linked as finalized chapters, leaving imported copies unmarked', async () => {
    const listDocuments = vi.fn(async () => [
      { id: 'chapter-doc', fileName: '第2章 旧照片.txt', importedAt: '', chunkCount: 4, filePath: 'knowledge-copy:chapter-doc' },
      { id: 'notes-doc', fileName: '人物小传.txt', importedAt: '', chunkCount: 2, filePath: 'knowledge-copy:notes-doc' },
    ])
    mocks.run.mockImplementation(async (operation: (kb: { listDocuments: typeof listDocuments }) => unknown) => operation({ listDocuments }))
    mocks.knowledgeDocumentChapters.mockReturnValue(new Map([['chapter-doc', 2]]))

    await expect(handler('kb:list-documents')({}, 'C:/projects/A')).resolves.toEqual([
      { id: 'chapter-doc', fileName: '第2章 旧照片.txt', importedAt: '', chunkCount: 4, filePath: 'knowledge-copy:chapter-doc', finalizedChapter: 2 },
      { id: 'notes-doc', fileName: '人物小传.txt', importedAt: '', chunkCount: 2, filePath: 'knowledge-copy:notes-doc' },
    ])
  })

  it('requires active import-run authority before reference text reaches the knowledge base', async () => {
    const importReferenceText = vi.fn<(
      text: string, fileName: string, ...args: unknown[]
    ) => Promise<{ success: boolean; docId: string }>>()
      .mockResolvedValue({ success: true, docId: 'reference-doc' })
    mocks.run.mockImplementation(async (operation: (kb: {
      importReferenceText: typeof importReferenceText
    }) => unknown) => operation({ importReferenceText }))
    const authority = { owner: 'renderer-a', epoch: 3 }

    await expect(rawHandler('kb:import-reference-text')(
      {}, 1, 'run-1', authority, {
        projectId: 'project-A',
        leaseId: 'lease-A',
        projectPath: mocks.currentProjectPath,
      },
    )).resolves.toEqual({ success: true, docId: 'reference-doc' })

    expect(mocks.resolveReferenceImportAuthority).toHaveBeenCalledWith(
      'run-1', authority, 1,
    )
    expect(importReferenceText).toHaveBeenCalledWith(
      'frozen text', '第1章 Chapter 1.txt', 'reference:key:1:fingerprint',
      1, 'run-1', authority, 'C:/projects/A', 'openai', expect.any(Object),
    )
    expect(mocks.commitReferenceImportReceipt).toHaveBeenCalledWith(
      'run-1', authority, 1, 'reference-doc',
    )
  })

  it('derives a stable, control-free bounded KB label from a long main-owned title', async () => {
    const title = `Persisted\u0000title\n${'x'.repeat(500)}`
    mocks.resolveReferenceImportAuthority.mockReturnValue({
      chapterNumber: 1,
      title,
      content: 'frozen text',
      contentFingerprint: 'a'.repeat(64),
      stableKey: 'reference:key:1:fingerprint',
    })
    const importReferenceText = vi.fn<(
      text: string, fileName: string, ...args: unknown[]
    ) => Promise<{ success: boolean; docId: string }>>()
      .mockResolvedValue({ success: true, docId: 'reference-doc' })
    mocks.run.mockImplementation(async (operation: (kb: {
      importReferenceText: typeof importReferenceText
    }) => unknown) => operation({ importReferenceText }))
    const invoke = () => rawHandler('kb:import-reference-text')(
      {}, 1, 'run-1', { owner: 'renderer-a', epoch: 3 }, {
        projectId: 'project-A', leaseId: 'lease-A', projectPath: mocks.currentProjectPath,
      },
    )

    await expect(invoke()).resolves.toEqual({ success: true, docId: 'reference-doc' })
    await expect(invoke()).resolves.toEqual({ success: true, docId: 'reference-doc' })

    const labels = importReferenceText.mock.calls.map(call => call[1])
    expect(labels).toHaveLength(2)
    expect(labels[0]).toBe(labels[1])
    expect(Array.from(labels[0])).toHaveLength(160)
    expect(Array.from(labels[0]).every(character => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint > 0x1f && (codePoint < 0x7f || codePoint > 0x9f)
    })).toBe(true)
    expect(labels[0]).toMatch(/^第1章 Persistedtitlex/u)
    expect(labels[0]).toMatch(/\.txt$/u)
  })

  it('rejects a matching project path that omits its session context', async () => {
    await expect(rawHandler('kb:clear-all')({}, 'C:/projects/A'))
      .rejects.toThrow('PROJECT_SESSION_REQUIRED')
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it.each([
    ['kb:import-text', ['text', 'book.txt']],
    ['kb:import-planning-text', ['text', 'planning.md']],
    ['kb:search', ['query', 5]],
    ['kb:list-documents', []],
    ['kb:clear-all', []],
    ['kb:stats', []],
    ['kb:get-vectorless-count', []],
    ['kb:get-vector-rebuild-status', []],
    ['kb:backfill-vectors', []],
  ])('rejects stale and missing project identity for %s', async (channel, args) => {
    mocks.currentProjectPath = 'C:/projects/B'

    await expect(handler(channel)({}, ...args, 'C:/projects/A'))
      .rejects.toThrow('PROJECT_CONTEXT_CHANGED')
    await expect(rawHandler(channel)({}, ...args))
      .rejects.toThrow(/PROJECT_(?:CONTEXT|SESSION)_REQUIRED/)
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('forces planning material imports through the FTS-only knowledge path', async () => {
    const importText = vi.fn().mockResolvedValue({ success: true, docId: 'planning-doc' })
    mocks.run.mockImplementation(async operation => operation({ importText }))

    await expect(handler('kb:import-planning-text')(
      {}, '作者设定', 'planning.md', 'C:/projects/A',
    )).resolves.toEqual({ success: true, docId: 'planning-doc' })

    expect(importText).toHaveBeenCalledWith(
      '作者设定',
      'planning.md',
      'C:/projects/A',
      'openai',
      expect.any(Object),
      { mode: 'fts-only' },
    )
  })

  it('reports no rebuild action and makes no knowledge-base call without a usable embedding configuration', async () => {
    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toEqual({
      embeddingConfigured: false,
      canRebuild: false,
      totalChunks: 0,
      vectorlessCount: 0,
      activeVectorDimension: 0,
    })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('keeps a deep existing project open but rejects knowledge-base work with a typed relocation error', async () => {
    mocks.assertKnowledgeBaseStoragePathSupported.mockImplementationOnce(() => {
      throw Object.assign(new Error('请将整个项目文件夹移动到更靠近磁盘根目录的位置'), {
        code: 'PROJECT_STORAGE_PATH_UNSUPPORTED',
      })
    })

    await expect(handler('kb:import-text')({}, 'text', 'book.txt', 'C:/projects/A')).resolves.toEqual({
      success: false,
      errorCode: 'PROJECT_STORAGE_PATH_UNSUPPORTED',
      error: '请将整个项目文件夹移动到更靠近磁盘根目录的位置',
    })
    expect(mocks.run).not.toHaveBeenCalled()
    expect(mocks.readJsonFile).not.toHaveBeenCalled()
  })

  it('returns a provider-free rebuild status when a usable embedding configuration exists', async () => {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') {
        return [{
          id: 'embedding-model',
          protocol: 'openai',
          baseUrl: 'https://embedding.example/v1',
          apiKey: 'configured-key',
          modelName: 'embedding-model',
        }]
      }
      return fallback
    })
    mocks.run.mockImplementation(async (operation: (kb: {
      getKnowledgeStats: () => Promise<{ totalChunks: number; vectorDimension: number }>
      getVectorlessCount: () => Promise<{ count: number }>
    }) => unknown) => operation({
      getKnowledgeStats: async () => ({ totalChunks: 12, vectorDimension: 768 }),
      getVectorlessCount: async () => ({ count: 0 }),
    }))

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toEqual({
      embeddingConfigured: true,
      canRebuild: true,
      totalChunks: 12,
      vectorlessCount: 0,
      activeVectorDimension: 768,
    })
  })

  it.each([
    ['model-b', 12],
    ['model-a', 0],
  ])('counts passages missing an index for the configured model %s', async (modelName, vectorlessCount) => {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') {
        return [{ id: 'embedding-model', protocol: 'openai', baseUrl: 'https://embedding.example/v1', apiKey: 'configured-key', modelName }]
      }
      return fallback
    })
    mocks.run.mockImplementation(async (operation: (kb: unknown) => unknown) => operation({
      getKnowledgeStats: async () => ({ totalChunks: 12, vectorDimension: 768 }),
      getVectorlessCount: async (_projectPath: string, protocol?: string, model?: { baseUrl: string; modelName?: string }) => ({
        count: protocol === 'openai' && model?.baseUrl === 'https://embedding.example/v1' && model.modelName === 'model-a' ? 0 : 12,
      }),
    }))

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({ totalChunks: 12, vectorlessCount })
    await expect(handler('kb:get-vectorless-count')({}, 'C:/projects/A')).resolves.toEqual({ count: vectorlessCount })
  })

  it('refuses the vectorless count without a usable embedding model', async () => {
    await expect(handler('kb:get-vectorless-count')({}, 'C:/projects/A'))
      .resolves.toMatchObject({ success: false, errorCode: 'EMBEDDING_MODEL_NOT_CONFIGURED' })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  function useEmbeddingModel(provider: string, baseUrl: string) {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') return [{ id: 'embedding-model', provider, protocol: 'openai', baseUrl, apiKey: '', modelName: 'nomic-embed-text' }]
      return fallback
    })
    const backfillVectors = vi.fn(async () => ({ success: true, processed: 3, failed: 0 }))
    mocks.run.mockImplementation(async (operation: (kb: unknown) => unknown) => operation({
      getKnowledgeStats: async () => ({ totalChunks: 3, vectorDimension: 0 }),
      getVectorlessCount: async () => ({ count: 3 }),
      backfillVectors,
    }))
    return backfillVectors
  }

  it.each([
    ['ollama', 'http://192.168.1.20:11434/v1'],
    ['custom', 'http://localhost:1234/v1'],
    ['custom', 'http://127.0.0.1:1234/v1'],
    ['custom', 'http://[::1]:1234/v1'],
  ])('accepts a keyless %s embedding model at %s for the index', async (provider, baseUrl) => {
    const backfillVectors = useEmbeddingModel(provider, baseUrl)

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({ embeddingConfigured: true, canRebuild: true })
    await expect(handler('kb:backfill-vectors')({}, 'C:/projects/A')).resolves.toEqual({ success: true, processed: 3, failed: 0 })
    expect(backfillVectors).toHaveBeenCalledWith('C:/projects/A', 'openai', expect.objectContaining({ baseUrl, apiKey: '' }))
  })

  it.each([
    ['ollama', true],
    ['openai', false],
  ] as const)('reads a legacy %s embedding profile saved without an apiKey field', async (provider, configured) => {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') return [{ id: 'embedding-model', provider, protocol: 'openai', baseUrl: 'http://192.168.1.20:11434/v1', modelName: 'nomic-embed-text' }]
      return fallback
    })
    mocks.run.mockImplementation(async (operation: (kb: unknown) => unknown) => operation({
      getKnowledgeStats: async () => ({ totalChunks: 3, vectorDimension: 0 }),
      getVectorlessCount: async () => ({ count: 3 }),
    }))

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({ embeddingConfigured: configured })
  })

  it('still refuses a keyless cloud embedding model without contacting the provider', async () => {
    const backfillVectors = useEmbeddingModel('openai', 'https://api.openai.com/v1')

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({ embeddingConfigured: false, canRebuild: false })
    await expect(handler('kb:backfill-vectors')({}, 'C:/projects/A')).resolves.toMatchObject({ success: false, errorCode: 'EMBEDDING_MODEL_NOT_CONFIGURED' })
    expect(backfillVectors).not.toHaveBeenCalled()
  })

  function useDefaultGenerationModel(purposes?: string[]) {
    const importText = vi.fn(async () => ({ success: true, docId: 'generation-only-doc' }))
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultModelId: 'generation-model' }
      if (filePath === 'models.json') {
        return [{
          id: 'generation-model',
          provider: 'openai',
          protocol: 'openai',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'configured-key',
          modelName: 'chat-model',
          ...(purposes ? { purposes } : {}),
        }]
      }
      return fallback
    })
    mocks.run.mockImplementation(async (operation: (kb: unknown) => unknown) => operation({
      getKnowledgeStats: async () => ({ totalChunks: 0, vectorDimension: 0 }),
      getVectorlessCount: async () => ({ count: 0 }),
      importText,
    }))
    return importText
  }

  it('does not fall back to a generation-only default model for embeddings (#520)', async () => {
    const importText = useDefaultGenerationModel(['generation'])

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({
      embeddingConfigured: false,
      canRebuild: false,
    })
    expect(mocks.run).not.toHaveBeenCalled()

    await expect(handler('kb:import-text')({}, 'text', 'book.txt', 'C:/projects/A'))
      .resolves.toEqual({ success: true, docId: 'generation-only-doc' })
    expect(importText).toHaveBeenCalledWith(
      'text',
      'book.txt',
      'C:/projects/A',
      'openai',
      expect.objectContaining({ provider: '', baseUrl: '', apiKey: '' }),
    )
  })

  it('still falls back to a default model that declares the embedding purpose (#520)', async () => {
    useDefaultGenerationModel(['generation', 'embedding'])

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({
      embeddingConfigured: true,
    })
  })

  it.each([
    ['openai-responses', 'openai'],
    ['openai', 'openai'],
    ['gemini', 'gemini'],
    ['anthropic', null],
  ])('embeds with a %s profile through the %s embeddings protocol', (protocol, expected) => {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') {
        return [{ id: 'embedding-model', provider: 'custom', protocol, baseUrl: 'https://relay.example/v1', apiKey: 'k', modelName: 'embed', purposes: ['embedding'] }]
      }
      return fallback
    })

    expect(getEmbeddingConfig()?.protocol ?? null).toBe(expected)
  })

  it.each([
    ['https://relay.example/v1/responses', 'https://relay.example/v1'],
    ['https://relay.example', 'https://relay.example/v1'],
  ])('hands the embeddings client the API root of a Responses profile saved as %s', (baseUrl, expected) => {
    mocks.readJsonFile.mockImplementation((filePath: string, fallback: unknown) => {
      if (filePath === 'global.json') return { defaultEmbeddingModelId: 'embedding-model' }
      if (filePath === 'models.json') {
        return [{ id: 'embedding-model', provider: 'custom', protocol: 'openai-responses', baseUrl, apiKey: 'k', modelName: 'embed', purposes: ['embedding'] }]
      }
      return fallback
    })

    expect(getEmbeddingConfig()?.model.baseUrl).toBe(expected)
  })

  it('reports embeddings as unconfigured for a default profile saved without purposes', async () => {
    useDefaultGenerationModel()

    await expect(handler('kb:get-vector-rebuild-status')({}, 'C:/projects/A')).resolves.toMatchObject({
      embeddingConfigured: false,
    })
  })

  it('does not clear project B when a confirmation opened for project A resolves later', async () => {
    const confirmedProjectPath = 'C:/projects/A'
    mocks.currentProjectPath = 'C:/projects/B'

    await expect(handler('kb:clear-all')({}, confirmedProjectPath))
      .rejects.toThrow('PROJECT_CONTEXT_CHANGED')
    expect(mocks.run).not.toHaveBeenCalled()
  })

})
describe('reference import failures', () => {
  it.each([
    ['en-US', 'EMBEDDING_RESPONSE_INVALID', 'returned an unusable result'],
    ['zh-CN', 'EMBEDDING_RESPONSE_INVALID', '返回的结果不对'],
    ['en-US', 'KNOWLEDGE_BASE_TEXT_EMPTY', 'The material is empty'],
    ['zh-CN', 'EMBEDDING_SPACE_REINDEX_REQUIRED', '检查并重建索引'],
  ])('explains %s %s in the run language', async (locale, code, expected) => {
    mocks.getRun.mockReturnValue({ locale })
    mocks.run.mockImplementation(async (operation: (kb: { importReferenceText: () => Promise<unknown> }) => unknown) =>
      operation({ importReferenceText: async () => ({ success: false, error: code }) }))
    const result = await rawHandler('kb:import-reference-text')({}, 1, 'run-1', { owner: 'renderer-a', epoch: 3 }, {
      projectId: 'project-A', leaseId: 'lease-A', projectPath: mocks.currentProjectPath,
    }) as { success: boolean; error: string; errorCode: string }
    expect(result).toMatchObject({ success: false, errorCode: code, failure: { code } })
    expect(result.error).toContain(expected)
    expect(result.error).not.toMatch(locale === 'en-US' ? /[A-Z]{3,}_|\p{Script=Han}/u : /[A-Z]{3,}_/u)
    expect(mocks.commitReferenceImportReceipt).not.toHaveBeenCalled()
  })
  it.each([
    ['en-US', 'KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT', 'could not be added to the knowledge base'],
    ['zh-CN', 'KNOWLEDGE_BASE_REFERENCE_VERIFY_FAILED', '没能写进知识库'],
  ])('summarizes %s %s in the run language without showing the code', async (locale, code, expected) => {
    mocks.getRun.mockReturnValue({ locale })
    mocks.run.mockImplementation(async (operation: (kb: { importReferenceText: () => Promise<unknown> }) => unknown) =>
      operation({ importReferenceText: async () => ({ success: false, error: code }) }))
    const result = await rawHandler('kb:import-reference-text')({}, 1, 'run-1', { owner: 'renderer-a', epoch: 3 }, {
      projectId: 'project-A', leaseId: 'lease-A', projectPath: mocks.currentProjectPath,
    }) as { success: boolean; error: string; errorCode: string }
    expect(result).toMatchObject({ success: false, errorCode: code, failure: { code } })
    expect(result.error).toContain(expected)
    expect(result.error).not.toMatch(locale === 'en-US' ? /[A-Z]{3,}_|\p{Script=Han}/u : /[A-Z]{3,}_/u)
  })
  it('explains an expired import execution in the run language before anything is written', async () => {
    mocks.getRun.mockReturnValue({ locale: 'en-US' })
    mocks.resolveReferenceImportAuthority.mockImplementationOnce(() => { throw new Error('IMPORT_RUN_EXECUTION_STALE') })
    const result = await rawHandler('kb:import-reference-text')({}, 1, 'run-1', { owner: 'renderer-a', epoch: 3 }, {
      projectId: 'project-A', leaseId: 'lease-A', projectPath: mocks.currentProjectPath,
    })
    expect(result).toEqual({
      success: false,
      errorCode: 'IMPORT_RUN_EXECUTION_STALE',
      failure: { code: 'IMPORT_RUN_EXECUTION_STALE' },
      error: 'This import was taken over by another window, or it paused after going unresponsive, so this window can no longer write to it. Resume the import from the import dialog.',
    })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('hides an unregistered import-run code returned by the knowledge base behind the generic code', async () => {
    mocks.getRun.mockReturnValue({ locale: 'zh-CN' })
    mocks.run.mockImplementation(async (operation: (kb: { importReferenceText: () => Promise<unknown> }) => unknown) =>
      operation({ importReferenceText: async () => ({ success: false, error: 'IMPORT_RUN_REFERENCE_UNBOUND' }) }))
    const result = await rawHandler('kb:import-reference-text')({}, 1, 'run-1', { owner: 'renderer-a', epoch: 3 }, {
      projectId: 'project-A', leaseId: 'lease-A', projectPath: mocks.currentProjectPath,
    })
    expect(result).toEqual({ success: false, errorCode: 'IPC_HANDLER_FAILED', error: 'IPC_HANDLER_FAILED' })
  })
})

describe('embedding config fallback by protocol', () => {
  const generationModel = {
    id: 'default', name: 'Default', provider: 'custom', modelName: 'm', apiKey: 'k', baseUrl: 'https://gateway.example/v1',
    temperature: 0.7, maxTokens: 1024,
  }
  const withModel = (model: Record<string, unknown>) => mocks.readJsonFile.mockImplementation((file: string, fallback: unknown) =>
    file === 'global.json' ? { defaultModelId: 'default' } : file === 'models.json' ? [model] : fallback)

  it('uses OpenAI for an embedding profile without a protocol field', () => {
    withModel({ ...generationModel, purposes: ['embedding'] })
    expect(getEmbeddingConfig()).toMatchObject({ protocol: 'openai', model: { modelName: 'm', baseUrl: 'https://gateway.example/v1' } })
  })

  it('passes the same embedding space inputs for missing and explicit OpenAI protocols', () => {
    const model = { ...generationModel, purposes: ['embedding'] }
    withModel(model)
    const implicit = getEmbeddingConfig()
    withModel({ ...model, protocol: 'openai' })
    expect(getEmbeddingConfig()).toEqual(implicit)
  })

  it('does not fall back to a default profile without purposes', () => {
    withModel(generationModel)
    expect(getEmbeddingConfig()).toBeNull()
  })

  it('never falls back to an Anthropic-protocol profile, which has no embedding endpoint', () => {
    withModel({ ...generationModel, protocol: 'anthropic', purposes: ['embedding'] })
    expect(getEmbeddingConfig()).toBeNull()
  })
})

describe('rerank config from the saved global config', () => {
  const embeddingProfile = {
    id: 'embedding', name: 'Embedding', provider: 'siliconflow', protocol: 'openai', modelName: 'BAAI/bge-m3',
    apiKey: 'sk-fake-embedding', baseUrl: 'https://api.siliconflow.cn/v1', temperature: 0.7, maxTokens: 0, purposes: ['embedding'],
  }
  const rerankProfile = {
    id: 'rerank', name: 'Rerank', provider: 'custom', protocol: 'openai', modelName: 'my-reranker',
    apiKey: 'sk-fake-rerank', baseUrl: 'https://rerank.example/v1', temperature: 0.7, maxTokens: 0, purposes: ['rerank'],
  }
  const saved = (config: Record<string, unknown>, models: Record<string, unknown>[]) =>
    mocks.readJsonFile.mockImplementation((file: string, fallback: unknown) =>
      file === 'global.json' ? config : file === 'models.json' ? models : fallback)

  it('does not rerank for a legacy config whose retrieval model is not SiliconFlow', () => {
    saved({ defaultModelId: null, defaultEmbeddingModelId: 'embedding' },
      [{ ...embeddingProfile, provider: 'openai', baseUrl: 'https://api.openai.com/v1' }])
    expect(getRerankConfig()).toEqual({ kind: 'none', reason: 'embedding-not-siliconflow' })
  })

  it('does not rerank when neither retrieval nor rerank is configured', () => {
    saved({ defaultModelId: null }, [])
    expect(getRerankConfig()).toEqual({ kind: 'none', reason: 'not-configured' })
  })

  it('does not yet reuse the SiliconFlow retrieval endpoint and key for rerank', () => {
    saved({ defaultModelId: null, defaultEmbeddingModelId: 'embedding' }, [embeddingProfile])
    expect(getRerankConfig()).toEqual({ kind: 'none', reason: 'auto-reuse-not-enabled' })
  })

  it('refuses reuse when a SiliconFlow profile points at another host', () => {
    saved({ defaultModelId: null, defaultEmbeddingModelId: 'embedding' }, [{ ...embeddingProfile, baseUrl: 'https://proxy.example/v1' }])
    expect(getRerankConfig()).toEqual({ kind: 'none', reason: 'embedding-not-siliconflow' })
  })

  it('sends only the explicit rerank profile endpoint and key', () => {
    saved({ defaultModelId: null, defaultEmbeddingModelId: 'embedding', defaultRerankModelId: 'rerank' }, [embeddingProfile, rerankProfile])
    expect(getRerankConfig()).toEqual({
      kind: 'explicit',
      profileId: 'rerank',
      endpoint: { baseUrl: 'https://rerank.example/v1', apiKey: 'sk-fake-rerank', modelName: 'my-reranker' },
    })
  })
})

describe('kb:search reranking', () => {
  const siliconflowEmbedding = {
    id: 'embedding', name: 'Embedding', provider: 'siliconflow', protocol: 'openai', modelName: 'BAAI/bge-m3',
    apiKey: 'sk-fake-embedding', baseUrl: 'https://api.siliconflow.cn/v1', temperature: 0.7, maxTokens: 0, purposes: ['embedding'],
  }
  const candidates = Array.from({ length: 40 }, (_, index) => ({ text: `段落${index}`, score: 1 - index / 100, fileName: `第${index}章.md` }))
  const searchKnowledge = vi.fn()
  const searchKnowledgeFTS = vi.fn()
  const rerankProfile = {
    id: 'rerank', name: 'Rerank', provider: 'custom', protocol: 'openai', modelName: 'my-reranker',
    apiKey: 'sk-fake-rerank', baseUrl: 'https://rerank.example/v1', temperature: 0.7, maxTokens: 0, purposes: ['rerank'],
  }
  const fetchMock = vi.fn()
  const saved = (models: Record<string, unknown>[]) => mocks.readJsonFile.mockImplementation((file: string, fallback: unknown) =>
    file === 'global.json' ? {
      defaultModelId: null,
      ...(models.length ? { defaultEmbeddingModelId: 'embedding' } : {}),
      ...(models.some(model => model.id === 'rerank') ? { defaultRerankModelId: 'rerank' } : {}),
    }
      : file === 'models.json' ? models : fallback)

  beforeEach(() => {
    searchKnowledge.mockImplementation(async (_query: string, _path: string, _protocol: string, _model: unknown, topK: number) => candidates.slice(0, topK))
    searchKnowledgeFTS.mockImplementation(async (_query: string, _path: string, topK: number) => candidates.slice(0, topK))
    mocks.run.mockImplementation(async (operation: (kb: unknown) => unknown) => operation({ searchKnowledge, searchKnowledgeFTS }))
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({
      results: [39, 7, 21].map((index, rank) => ({ index, relevance_score: 0.9 - rank / 10 })),
    })))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => { vi.unstubAllGlobals() })

  it.each([
    ['kb:search', []],
    ['kb:search-writing-context', ['reference']],
  ])('returns the same passages as before for %s when rerank is not configured', async (channel, excluded) => {
    saved([])
    await expect(handler(channel)({}, '查询', 3, 'C:/projects/A')).resolves.toEqual(candidates.slice(0, 3))
    expect(searchKnowledgeFTS).toHaveBeenCalledWith('查询', 'C:/projects/A', 3, ...(excluded.length ? [excluded] : []))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['kb:search', []],
    ['kb:search-writing-context', ['reference']],
  ])('recalls 40 passages for %s and returns the requested count in the explicit rerank order', async (channel, excluded) => {
    saved([siliconflowEmbedding, rerankProfile])
    await expect(handler(channel)({}, '查询', 3, 'C:/projects/A')).resolves.toEqual([candidates[39], candidates[7], candidates[21]])
    expect(searchKnowledge).toHaveBeenCalledWith('查询', 'C:/projects/A', 'openai', expect.objectContaining({ apiKey: 'sk-fake-embedding' }), 40,
      ...(excluded.length ? [excluded] : []))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://rerank.example/v1/rerank')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer sk-fake-rerank')
    expect(JSON.parse(String(init.body))).toMatchObject({ documents: candidates.map(item => item.text), top_n: 3 })
  })

  it.each([
    ['kb:search', []],
    ['kb:search-writing-context', ['reference']],
  ])('returns the same passages as before for %s with only a SiliconFlow retrieval profile', async (channel, excluded) => {
    saved([siliconflowEmbedding])
    await expect(handler(channel)({}, '查询', 3, 'C:/projects/A')).resolves.toEqual(candidates.slice(0, 3))
    expect(searchKnowledge).toHaveBeenCalledWith('查询', 'C:/projects/A', 'openai', expect.objectContaining({ apiKey: 'sk-fake-embedding' }), 3,
      ...(excluded.length ? [excluded] : []))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends no rerank request when a SiliconFlow retrieval profile points at another host', async () => {
    saved([{ ...siliconflowEmbedding, baseUrl: 'https://proxy.example/v1' }])
    await expect(handler('kb:search')({}, '查询', 5, 'C:/projects/A')).resolves.toEqual(candidates.slice(0, 5))
    expect(searchKnowledge).toHaveBeenCalledWith('查询', 'C:/projects/A', 'openai', expect.anything(), 5)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns a request for more than 40 passages in the original order without a rerank request', async () => {
    saved([siliconflowEmbedding, rerankProfile])
    await expect(handler('kb:search')({}, '查询', 50, 'C:/projects/A')).resolves.toEqual(candidates)
    expect(searchKnowledge).toHaveBeenCalledWith('查询', 'C:/projects/A', 'openai', expect.anything(), 50)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('recalls nothing extra and sends no passages for a request of zero passages', async () => {
    saved([siliconflowEmbedding, rerankProfile])
    await expect(handler('kb:search')({}, '查询', 0, 'C:/projects/A')).resolves.toEqual([])
    expect(searchKnowledge).toHaveBeenCalledWith('查询', 'C:/projects/A', 'openai', expect.anything(), 0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['http-error', async () => new Response('{}', { status: 500 })],
    ['request-failed', async () => { throw new TypeError('fetch failed') }],
    ['timeout', async () => { throw new DOMException('deadline', 'TimeoutError') }],
    ['invalid-response', async () => new Response(JSON.stringify({ results: [] }))],
  ] as const)('keeps the original order and reports %s on kb:search results when the rerank request fails', async (reason, respond) => {
    saved([siliconflowEmbedding, rerankProfile])
    fetchMock.mockImplementation(respond)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(handler('kb:search')({}, '查询', 3, 'C:/projects/A')).resolves.toEqual(
      candidates.slice(0, 3).map(item => ({ ...item, rerankFallback: reason })))
    warn.mockRestore()
  })

  it('reports nothing on kb:search results when the rerank request succeeds', async () => {
    saved([siliconflowEmbedding, rerankProfile])
    const results = await handler('kb:search')({}, '查询', 3, 'C:/projects/A') as Array<Record<string, unknown>>
    expect(results.every(item => !('rerankFallback' in item))).toBe(true)
  })

  it('leaves kb:search-writing-context results unchanged when the rerank request fails', async () => {
    saved([siliconflowEmbedding, rerankProfile])
    fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(handler('kb:search-writing-context')({}, '查询', 3, 'C:/projects/A')).resolves.toEqual(candidates.slice(0, 3))
    warn.mockRestore()
  })

  it('sends no rerank request once the default rerank profile is gone', async () => {
    saved([siliconflowEmbedding, rerankProfile])
    await handler('kb:search')({}, '查询', 3, 'C:/projects/A')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockClear()
    saved([siliconflowEmbedding])
    await expect(handler('kb:search')({}, '查询', 3, 'C:/projects/A')).resolves.toEqual(candidates.slice(0, 3))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
