import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChapterDeletionOperation } from '../../../shared/chapter-deletion'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { formatResourceUri } from '../../../shared/project-paths'
import { ipc } from '../../../services/ipc-client'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { failureText, resultFailure } from '../../../i18n/app-errors'
import { useProjectStore } from '../../../stores/project-store'
import { toast } from '../../ui/Toast'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import { confirmLegacyKnowledgeAbsentAndContinue } from './finalized-chapter-deletion'

export function useIncompleteDeletions(projectPath: string) {
  const text = useLocaleStore(s => s.text)
  const currentProject = useProjectStore(s => s.currentProject)
  const [state, setState] = useState<{ projectPath: string; operations: ChapterDeletionOperation[] }>({ projectPath: '', operations: [] })
  const operationReads = useRef(new LatestRequestGate())
  const operations = state.projectPath === projectPath ? state.operations : []

  const fetchOperations = useCallback(async (projectSession: ProjectSessionContext) => {
    const requestId = operationReads.current.begin()
    const result = await ipc.invokeWithProjectSession(projectSession, 'chapter:list-incomplete-deletions', projectPath)
    if (!operationReads.current.isLatest(requestId) || !isProjectSessionCurrent(projectSession)) return null
    return result.success ? result.operations ?? [] : []
  }, [projectPath])

  const load = useCallback(async (projectSession: ProjectSessionContext) => {
    const next = await fetchOperations(projectSession)
    if (next !== null) setState({ projectPath, operations: next })
  }, [fetchOperations, projectPath])

  useEffect(() => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectPath)) return
    void fetchOperations(projectSession).then(next => {
      if (next !== null) setState({ projectPath, operations: next })
    })
  }, [currentProject, fetchOperations, projectPath])

  useEffect(() => globalEventBus.on('CHAPTER_DELETION_UPDATED', payload => {
    if (!isProjectSessionPath(payload.projectSession, projectPath) || !isProjectSessionCurrent(payload.projectSession)) return
    void load(payload.projectSession)
  }), [load, projectPath])

  const retryDeletion = async (operation: ChapterDeletionOperation) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectPath)) return
    const result = await ipc.invokeWithProjectSession(projectSession, 'chapter:retry-deletion', operation.operationId, projectPath)
    if (!isProjectSessionCurrent(projectSession)) return
    await load(projectSession)
    if (result.success) {
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts', 'fileTree'], projectPath, projectSession })
      toast.success(text(`第${operation.chapterNumber}章清理完成。在软件外改过的正文文件会保留。`, `Chapter ${operation.chapterNumber} cleanup is done. A manuscript file you edited outside Pagekin is kept.`, `第${operation.chapterNumber}章の片付けが完了しました。アプリの外で変更した本文ファイルは残っています。`))
    } else {
      const reason = failureText(currentInterfaceLocale(), resultFailure(result))
      toast.error(text(`重试清理失败\n\n${reason}`, `Cleanup retry failed\n\n${reason}`, `片付けを再試行できませんでした。\n\n${reason}`))
    }
  }

  const confirmLegacyDeletion = async (operation: ChapterDeletionOperation) => {
    const displayName = operation.chapterTitle
      ? text(`第${operation.chapterNumber}章 ${operation.chapterTitle}`, `Chapter ${operation.chapterNumber} ${operation.chapterTitle}`, `第${operation.chapterNumber}章 ${operation.chapterTitle}`)
      : text(`第${operation.chapterNumber}章`, `Chapter ${operation.chapterNumber}`, `第${operation.chapterNumber}章`)
    await confirmLegacyKnowledgeAbsentAndContinue({
      project: currentProject,
      projectPath,
      draftId: operation.draftId,
      chapterNumber: operation.chapterNumber,
      displayName,
      tabFilePath: formatResourceUri({ kind: 'draft', id: operation.draftId }),
      surface: 'manuscript',
    }, operation.operationId)
  }

  return { operations, retryDeletion, confirmLegacyDeletion }
}
