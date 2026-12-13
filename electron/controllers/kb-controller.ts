import { subscriptionActive } from '../../src/shared/codex'
import { app } from 'electron'
import { handle } from '../ipc/handle'
import { showOpenDialogInLastDirectory } from '../utils/remembered-dialog'
import type { IpcMainInvokeEvent } from 'electron'
import { readJsonFile, GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG, MODELS_CONFIG_PATH } from '../utils/config-utils'
import { normalizeModelProfiles, type StoredModelProfile } from '../utils/model-profiles'
import { GlobalConfig } from '../../src/shared/ipc-channels'
import { isProjectSessionContext } from '../../src/shared/project-session-context'
import { hasRequiredApiKey } from '../../src/shared/provider-presets'
import { modelProtocolTraits, type EmbeddingProtocol } from '../../src/shared/model-protocols'
import { embeddingBaseUrlFor } from '../llm/openai-responses-provider'
import type { EmbeddingModel } from '../../src/shared/embedding-options'
import { resolveRerankConfig, type RerankConfig } from '../../src/shared/rerank-config'
import { isRerankFailure } from '../../src/shared/knowledge-ranking'
import { rankPassages, rerankRecallCount } from '../rerank'
import type { ImportRunExecutionAuthority } from '../../src/shared/import-run'
import { knowledgeBaseLoader } from '../services/knowledge-base-loader'
import { knowledgeFailureCode } from '../services/knowledge-base-failure'
import { mainText } from '../i18n'
import { getCurrentProjectPath } from '../database'
import { projectAccess } from '../services/project-access'
import { assertRequiredExpectedProjectPath } from '../utils/project-context'
import { externalFileGrants } from '../services/external-file-grant-service'
import {
  LEGACY_VECTOR_MIGRATION_BLOCKED,
  LegacyVectorMigrationBlockedError,
} from '../services/knowledge-base-migration-error'
import {
  assertKnowledgeBaseStoragePathSupported,
  projectStoragePreflightFailure,
} from '../services/project-storage-preflight'
import { ImportRunRepository } from '../repositories/import-run-repository'
import { explainImportRunFailure, importRunLocale } from './import-run-failure'
import { FinalizationRepository } from '../repositories/finalization-repository'

function text(zhCNText: string, enUSText: string, jaJPText: string): string {
  return mainText(app.getLocale(), zhCNText, enUSText, jaJPText)
}

const MAX_REFERENCE_IMPORT_DISPLAY_CHARACTERS = 160

function isControlCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0)
  return codePoint !== undefined && (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))
}

function referenceImportDisplayName(binding: { chapterNumber: number; title: string }): string {
  if (!Number.isSafeInteger(binding.chapterNumber) || binding.chapterNumber < 1) {
    throw new Error(text('参照章节展示名的章号无效', 'The reference chapter display name has an invalid chapter number.', '参照する章の表示名に含まれる章番号が無効です。'))
  }
  const prefix = `第${binding.chapterNumber}章 `
  const suffix = '.txt'
  const titleBudget = MAX_REFERENCE_IMPORT_DISPLAY_CHARACTERS
    - Array.from(prefix).length
    - Array.from(suffix).length
  const safeTitle = Array.from(binding.title)
    .filter(character => !isControlCharacter(character))
    .join('')
    .trim() || '无标题'
  const boundedTitle = Array.from(safeTitle).slice(0, Math.max(0, titleBudget)).join('')
  return `${prefix}${boundedTitle}${suffix}`
}

function explainReferenceImportFailure<T extends { success: boolean; error?: string }>(result: T, runId: string) {
  const importFailure = !result.success && result.error ? explainImportRunFailure(result.error, () => importRunLocale(runId)) : undefined
  return importFailure ? { ...result, ...importFailure } : result
}

function legacyMigrationBlockedFailure() {
  return {
    success: false as const,
    errorCode: LEGACY_VECTOR_MIGRATION_BLOCKED,
    failure: { code: LEGACY_VECTOR_MIGRATION_BLOCKED },
    error: text(
      '旧版知识库数据需要先修复后才能继续。请修正项目中的 vectors.json，然后重试。',
      'Legacy knowledge-base data must be repaired before continuing. Fix vectors.json in the project, then try again.',
      '旧版のナレッジベースを修復する必要があります。プロジェクトのvectors.jsonを修正してから再試行してください。',
    ),
  }
}

function isLegacyMigrationBlockedError(error: unknown): boolean {
  return error instanceof LegacyVectorMigrationBlockedError
    || (!!error
      && typeof error === 'object'
      && 'code' in error
      && (error as { code?: unknown }).code === LEGACY_VECTOR_MIGRATION_BLOCKED)
}

function isLegacyMigrationBlockedResult(value: unknown): boolean {
  return !!value
    && typeof value === 'object'
    && 'success' in value
    && (value as { success?: unknown }).success === false
    && 'errorCode' in value
    && (value as { errorCode?: unknown }).errorCode === LEGACY_VECTOR_MIGRATION_BLOCKED
}

const UNCONFIGURED_EMBEDDING_MODEL: EmbeddingModel = { provider: '', baseUrl: '', apiKey: '' }

export function getEmbeddingConfig(): { protocol: EmbeddingProtocol; model: EmbeddingModel & { modelName: string } } | null {
  const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  const configuredEmbeddingModelId = config.defaultEmbeddingModelId
  const targetModelId = configuredEmbeddingModelId || config.defaultModelId
  if (!targetModelId) return null

  const models = normalizeModelProfiles(readJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH, []))
  if (subscriptionActive(models, config)) return null
  const model = models.find((m) => m.id === targetModelId)
  if (!model) return null
  if (!configuredEmbeddingModelId && !model.purposes.includes('embedding')) return null
  const protocol = modelProtocolTraits(model.protocol).embedding
  if (protocol === null) return null
  return {
    protocol,
    model: { provider: model.provider ?? '', baseUrl: embeddingBaseUrlFor(model.protocol, model.baseUrl ?? ''), apiKey: model.apiKey ?? '', modelName: model.modelName, embeddingOptions: model.embeddingOptions },
  }
}

export function getRerankConfig(): RerankConfig {
  const config = readJsonFile<Record<string, unknown>>(GLOBAL_CONFIG_PATH, {})
  const models = readJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH, [])
  if (Array.isArray(models) && subscriptionActive(models, config)) return { kind: 'none', reason: 'not-configured' }
  return resolveRerankConfig({
    defaultRerankModelId: config.defaultRerankModelId,
    models: Array.isArray(models) ? normalizeModelProfiles(models) : [],
    embedding: getEmbeddingConfig()?.model ?? null,
  })
}

async function searchRanked<Unavailable>(query: string, topK: number | undefined,
  search: (recall: number) => Promise<Array<{ text: string; score: number; fileName: string }> | Unavailable>,
  reportFailure = false) {
  const limit = topK ?? 5
  const rerank = getRerankConfig()
  const results = await search(rerankRecallCount(rerank, limit))
  if (!Array.isArray(results)) return results
  const { items, ranking } = await rankPassages(query, results, rerank, limit)
  if (!reportFailure || ranking.method === 'rerank' || !isRerankFailure(ranking.reason)) return items
  const rerankFallback = ranking.reason
  return items.map(item => ({ ...item, rerankFallback }))
}

function hasUsableEmbeddingConfig(
  config: ReturnType<typeof getEmbeddingConfig>,
): config is NonNullable<ReturnType<typeof getEmbeddingConfig>> {
  return !!config && !!config.model.baseUrl.trim() && hasRequiredApiKey(config.model)
}

function requireProjectPath(expectedProjectPath: string): string {
  assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
  return expectedProjectPath
}

type KnowledgeBaseHandler<Args extends unknown[] = unknown[]> = (
  event: IpcMainInvokeEvent,
  ...args: Args
) => unknown

const KNOWLEDGE_BASE_GRANT_TTL_MS = 10 * 60 * 1000

function registerKnowledgeBaseHandler<Args extends unknown[]>(
  channel: string,
  handler: KnowledgeBaseHandler<Args>,
): void {
  handle(channel, async (event, ...args: unknown[]) => {
    if (!channel.startsWith('kb:')) return handler(event, ...(args as Args))
    const candidate = args.at(-1)
    const context = isProjectSessionContext(candidate) ? candidate : undefined
    if (context) args.pop()
    const projectSession = projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
    try {
      assertKnowledgeBaseStoragePathSupported(projectSession.rootPath)
      const result = await handler(event, ...(args as Args))
      return isLegacyMigrationBlockedResult(result) ? legacyMigrationBlockedFailure() : result
    } catch (error) {
      if (isLegacyMigrationBlockedError(error)) return legacyMigrationBlockedFailure()
      const storageFailure = projectStoragePreflightFailure(error)
      if (storageFailure) return storageFailure
      throw new Error(knowledgeFailureCode(error), { cause: error })
    }
  })
}

export function registerKBController() {
  registerKnowledgeBaseHandler('kb:import-text', async (_event, text: string, fileName: string, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()
    const protocol = embConfig?.protocol ?? 'openai'
    const model = embConfig?.model ?? UNCONFIGURED_EMBEDDING_MODEL
    return knowledgeBaseLoader.run((kb) => kb.importText(text, fileName, projectPath, protocol, model))
  })

  registerKnowledgeBaseHandler('kb:import-planning-text', async (_event, text: string, fileName: string, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()
    const protocol = embConfig?.protocol ?? 'openai'
    const model = embConfig?.model ?? UNCONFIGURED_EMBEDDING_MODEL
    return knowledgeBaseLoader.run((kb) => kb.importText(
      text,
      fileName,
      projectPath,
      protocol,
      model,
      { mode: 'fts-only' },
    ))
  })

  registerKnowledgeBaseHandler('kb:import-reference-text', async (
    _event,
    chapterNumber: number,
    runId: string,
    executionAuthority: ImportRunExecutionAuthority,
  ) => {
    const projectPath = getCurrentProjectPath()
    if (!projectPath) throw new Error('PROJECT_NOT_OPEN')
    try {
      const binding = ImportRunRepository.resolveReferenceImportAuthority(runId, executionAuthority, chapterNumber)
      const fileName = referenceImportDisplayName(binding)
      const embConfig = getEmbeddingConfig()
      const protocol = embConfig?.protocol ?? 'openai'
      const model = embConfig?.model ?? UNCONFIGURED_EMBEDDING_MODEL
      return await knowledgeBaseLoader.run(async (kb) => {
        const result = await kb.importReferenceText(
          binding.content,
          fileName,
          binding.stableKey,
          chapterNumber,
          runId,
          executionAuthority,
          projectPath,
          protocol,
          model,
        )
        if (result.success && result.docId) {
          ImportRunRepository.commitReferenceImportReceipt(
            runId, executionAuthority, chapterNumber, result.docId,
          )
        }
        return explainReferenceImportFailure(result, runId)
      })
    } catch (error) {
      const importFailure = explainImportRunFailure(error, () => importRunLocale(runId))
      if (importFailure) return { success: false as const, ...importFailure }
      throw error
    }
  })

  registerKnowledgeBaseHandler('kb:search', async (_event, query: string, topK: number | undefined, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()

    return searchRanked(query, topK, recall => knowledgeBaseLoader.run((kb) => {
      if (embConfig) {
        return kb.searchKnowledge(query, projectPath, embConfig.protocol, embConfig.model, recall)
      }
      return kb.searchKnowledgeFTS(query, projectPath, recall)
    }), true)
  })

  registerKnowledgeBaseHandler('kb:search-writing-context', async (_event, query: string, topK: number | undefined, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()

    return searchRanked(query, topK, recall => knowledgeBaseLoader.run((kb) => {
      if (embConfig) {
        return kb.searchKnowledge(
          query,
          projectPath,
          embConfig.protocol,
          embConfig.model,
          recall,
          ['reference'],
        )
      }
      return kb.searchKnowledgeFTS(query, projectPath, recall, ['reference'])
    }))
  })

  registerKnowledgeBaseHandler('kb:list-documents', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run(async (kb) => {
      const documents = await kb.listDocuments(projectPath)
      const chapters = FinalizationRepository.knowledgeDocumentChapters()
      return documents.map(document => {
        const finalizedChapter = chapters.get(document.id)
        return finalizedChapter === undefined ? document : { ...document, finalizedChapter }
      })
    })
  })

  registerKnowledgeBaseHandler('kb:read-document-copy', async (_event, docId: string, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run((kb) => kb.readDocumentCopy(docId, projectPath))
  })

  registerKnowledgeBaseHandler('kb:save-document-copy', async (_event, docId: string, content: string,
    expectedContentHash: string, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run((kb) => kb.saveDocumentCopy(docId, content, expectedContentHash, projectPath))
  })

  registerKnowledgeBaseHandler('kb:reindex-document-copy', async (_event, docId: string, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run((kb) => kb.reindexDocumentCopy(docId, projectPath))
  })

  registerKnowledgeBaseHandler('kb:clear-all', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run(async (kb) => {
      const success = await kb.clearKnowledgeBase(projectPath)
      return success ? { success: true } : { success: false, error: 'KNOWLEDGE_BASE_CLEAR_FAILED' }
    })
  })

  registerKnowledgeBaseHandler('kb:stats', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    return knowledgeBaseLoader.run((kb) => kb.getKnowledgeStats(projectPath))
  })

  registerKnowledgeBaseHandler('kb:get-vectorless-count', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()
    if (!hasUsableEmbeddingConfig(embConfig)) return { success: false, errorCode: 'EMBEDDING_MODEL_NOT_CONFIGURED', failure: { code: 'EMBEDDING_MODEL_NOT_CONFIGURED' } }
    return knowledgeBaseLoader.run((kb) => kb.getVectorlessCount(projectPath, embConfig.protocol, embConfig.model))
  })

  registerKnowledgeBaseHandler('kb:get-vector-rebuild-status', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()
    if (!hasUsableEmbeddingConfig(embConfig)) {
      return {
        embeddingConfigured: false,
        canRebuild: false,
        totalChunks: 0,
        vectorlessCount: 0,
        activeVectorDimension: 0,
      }
    }
    return knowledgeBaseLoader.run(async (kb) => {
      const [stats, vectorless] = await Promise.all([
        kb.getKnowledgeStats(projectPath),
        kb.getVectorlessCount(projectPath, embConfig.protocol, embConfig.model),
      ])
      return {
        embeddingConfigured: true,
        canRebuild: stats.totalChunks > 0,
        totalChunks: stats.totalChunks,
        vectorlessCount: vectorless.count,
        activeVectorDimension: stats.vectorDimension,
      }
    })
  })

  registerKnowledgeBaseHandler('kb:backfill-vectors', async (_event, expectedProjectPath: string) => {
    const projectPath = requireProjectPath(expectedProjectPath)
    const embConfig = getEmbeddingConfig()
    if (!hasUsableEmbeddingConfig(embConfig)) return { success: false, processed: 0, failed: 0, errorCode: 'EMBEDDING_MODEL_NOT_CONFIGURED', failure: { code: 'EMBEDDING_MODEL_NOT_CONFIGURED' }, error: text('未配置 Embedding 模型', 'No embedding model is configured', 'Embeddingモデルが設定されていません。') }
    return knowledgeBaseLoader.run((kb) => kb.backfillVectors(projectPath, embConfig.protocol, embConfig.model))
  })

  registerKnowledgeBaseHandler('dialog:select-knowledge-files', async (event) => {
    const result = await showOpenDialogInLastDirectory('knowledge-files', {
      properties: ['openFile', 'multiSelections'],
      title: text('选择要导入的文档', 'Choose documents to import', 'インポートする文書を選択'),
      filters: [{ name: text('文本文件', 'Text files', 'テキストファイル'), extensions: ['txt', 'md', 'markdown'] }],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths.map((filePath) => {
      const grant = externalFileGrants.issueFile({
        webContentsId: event.sender.id,
        filePath,
        operations: ['read'],
        ttlMs: KNOWLEDGE_BASE_GRANT_TTL_MS,
        maxUses: 1,
      })
      event.sender.once('destroyed', () => externalFileGrants.revoke(grant.grantId))
      return { grantId: grant.grantId, displayName: filePath.split(/[\\/]/).pop() || filePath }
    })
  })
}
