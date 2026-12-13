/**
 * knowledge-service — 知识库数据访问服务
 *
 * 封装 KnowledgeOverview 和 KnowledgePanel 中的 IPC 调用，
 * 避免组件直接与 IPC 通信。
 */

import { ipc } from './ipc-client'
import { failureText, resultFailure } from '../i18n/app-errors'
import { requireIpcSuccess } from './ipc-result'
import { AuthorError, authorOwned, note, type Failure } from '../shared/failure'
import { currentInterfaceLocale } from '../stores/locale-store'
import type {
  AppFailure,
  ProjectSessionContext,
} from '../shared/ipc-channels'
import type { KnowledgeSearchHit } from '../shared/knowledge-ranking'

export interface PlanningMaterial {
  fileName: string
  text: string
}

/** 不采用主进程旧 error 字段，它按系统语言写，和界面语言可能不一致。 */
export class KnowledgeBaseServiceError extends AuthorError {
  constructor(failure: Failure) {
    super(failure, failureText(currentInterfaceLocale(), failure))
    this.name = 'KnowledgeBaseServiceError'
  }
}

export function unwrapKnowledgeValue<T>(result: T | AppFailure): T {
  if (
    typeof result === 'object' &&
    result !== null &&
    'success' in result &&
    result.success === false &&
    ('errorCode' in result || 'failure' in result)
  ) {
    throw new KnowledgeBaseServiceError(resultFailure(result) ?? { code: result.errorCode })
  }
  return result as T
}

/** 已导入文档 */
export interface KBDocument {
  id: string
  fileName: string
  importedAt: string
  chunkCount: number
  filePath: string
  /** 由定稿收入时的章号（来自定稿登记）；作者导入的资料没有。 */
  finalizedChapter?: number
}

/** 检索结果 */
export type SearchResult = KnowledgeSearchHit

/** 知识库统计 */
export interface KBStatsData {
  documentCount: number
  totalChunks: number
  vectorDimension: number
}

/**
 * A provider-free capability/status read for the explicit vector rebuild
 * action.  `embeddingConfigured` must be true before the UI offers a button.
 */
export interface VectorRebuildStatus {
  embeddingConfigured: boolean
  canRebuild: boolean
  totalChunks: number
  vectorlessCount: number
  activeVectorDimension: number
}

/** 加载文档列表 */
export async function listDocuments(expectedProjectPath: string): Promise<KBDocument[]> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:list-documents', expectedProjectPath))
}

/** 获取知识库统计 */
export async function getStats(expectedProjectPath: string): Promise<KBStatsData> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:stats', expectedProjectPath))
}

/** 同时加载文档列表和统计（常用组合） */
export async function loadKBData(expectedProjectPath: string): Promise<{ documents: KBDocument[]; stats: KBStatsData }> {
  const [documentsResult, statsResult] = await Promise.all([
    ipc.invoke('kb:list-documents', expectedProjectPath),
    ipc.invoke('kb:stats', expectedProjectPath),
  ])
  return {
    documents: unwrapKnowledgeValue(documentsResult),
    stats: unwrapKnowledgeValue(statsResult),
  }
}

/** Read whether an explicit vector rebuild can safely be offered. */
export async function getVectorRebuildStatus(expectedProjectPath: string): Promise<VectorRebuildStatus> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:get-vector-rebuild-status', expectedProjectPath))
}

/** 执行语义检索 */
export async function searchKB(query: string, topK: number, expectedProjectPath: string): Promise<SearchResult[]> {
  return unwrapKnowledgeValue(await ipc.invoke('kb:search', query, topK, expectedProjectPath))
}

/** 执行向量回填 */
export async function backfillVectors(expectedProjectPath: string): Promise<{ success: boolean; processed: number; failed: number; error?: string }> {
  return ipc.invoke('kb:backfill-vectors', expectedProjectPath) as Promise<{ success: boolean; processed: number; failed: number; error?: string }>
}

/** 清空当前项目知识库 */
export async function clearKnowledgeBase(expectedProjectPath: string): Promise<{ success: boolean; error?: string }> {
  return ipc.invoke('kb:clear-all', expectedProjectPath)
}

/** 读取用户通过系统文件选择器明确授权的创作资料。 */
export async function selectPlanningMaterials(): Promise<PlanningMaterial[]> {
  const grants = await ipc.invoke('dialog:select-knowledge-files')
  if (!grants) return []
  const materials: PlanningMaterial[] = []
  for (const grant of grants) {
    const result = requireIpcSuccess(await ipc.invoke('fs:grant-read-file', grant.grantId),
      note('读不了「{file}」，请重新选择。', 'Could not read “{file}”. Choose it again.', '「{file}」を読み込めませんでした。もう一度選んでください。', { file: authorOwned(grant.displayName) }))
    materials.push({ fileName: grant.displayName, text: result.content })
  }
  return materials
}

/** 将普通创作资料写入当前冻结项目的 project-knowledge 语料。 */
export async function importPlanningMaterial(
  projectSession: ProjectSessionContext,
  material: PlanningMaterial,
) {
  return ipc.invokeWithProjectSession(
    projectSession,
    'kb:import-planning-text',
    material.text,
    material.fileName,
    projectSession.projectPath,
  )
}
