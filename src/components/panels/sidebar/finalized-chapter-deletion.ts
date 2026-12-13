import type { LocalizedText } from '../../../i18n/core'
import type { ProjectData, ProjectSessionContext } from '../../../shared/ipc-channels'
import type { ChapterDeletionResult } from '../../../shared/chapter-deletion'
import { globalEventBus } from '../../../shared/event-bus'
import { ipc } from '../../../services/ipc-client'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore } from '../../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { failureText, resultFailure } from '../../../i18n/app-errors'
import { confirm } from '../../ui/Confirm'
import { toast } from '../../ui/Toast'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../../project-session-gate'

type SessionProject = Pick<ProjectData, 'id' | 'path' | 'sessionLease'>
type DeletionSurface = 'draft' | 'manuscript'

interface DeleteFinalizedChapterInput {
  project: SessionProject | null | undefined
  projectPath: string
  draftId: number
  chapterNumber: number
  displayName: string
  tabFilePath: string
  surface: DeletionSurface
}

interface DeletionSurfaceConfig {
  confirmation: string
  confirmationTitle: string
  success: string
  partialFailure: (error: string) => string
  refreshDrafts: (
    projectPath: string,
    chapterNumber: number,
    projectSession: ProjectSessionContext,
  ) => Promise<void>
}

function deletionSurfaceConfig(
  surface: DeletionSurface,
  displayName: string,
  text: LocalizedText,
): DeletionSurfaceConfig {
  const retryWhere = '在这一章的页面里'
  const retryWhereEn = 'on this chapter’s page'
  const retryWhereJa = 'この章のページで'
  const consequence = [
    '正文和全部版本会移到回收站，可以随时恢复。',
    '后面的章节如果用到了这一章的情节，可能要跟着改。',
    '只想修改，请取消后点「重新打开修改」或「打开重开稿」。',
  ].join('\n')
  const consequenceEn = [
    'The text and every version move to the trash and can be restored any time.',
    'Later chapters that use events from this one may need changes too.',
    'To edit only this chapter, cancel and choose “Reopen to edit” or “Open reopened draft”.',
  ].join('\n')
  const consequenceJa = [
    '本文とすべてのバージョンはゴミ箱に移り、いつでも復元できます。',
    'この章の出来事を使っている後続の章は、修正が必要になる場合があります。',
    '編集だけならキャンセルし、「開き直して編集」または「開き直した原稿を開く」を選んでください。',
  ].join('\n')
  const movedToTrash = text(
    `已把「${displayName}」移到回收站，可以随时恢复。`,
    `Moved “${displayName}” to the trash. You can restore it any time.`,
    `「${displayName}」をゴミ箱に移しました。いつでも復元できます。`,
  )
  const partialFailure = (error: string) => text(
    `这一章已移到回收站，但正文文件或知识库还没清理完：${error}。请${retryWhere}点「重试清理」。`,
    `The chapter moved to the trash, but its manuscript file or knowledge base entry is not fully cleaned up: ${error}. Choose “Retry cleanup” ${retryWhereEn}.`,
    `この章をゴミ箱に移しましたが、本文ファイルまたはナレッジベースの片付けが完了していません（${error}）。${retryWhereJa}「片付けを再試行」を押してください。`,
  )
  const configs: Record<DeletionSurface, DeletionSurfaceConfig> = {
    draft: {
      confirmation: text(
        `确认删除 "${displayName}"？\n${consequence}`,
        `Delete “${displayName}”?\n${consequenceEn}`,
        `「${displayName}」を削除しますか？\n${consequenceJa}`,
      ),
      confirmationTitle: text('删除这一稿', 'Delete draft', 'この原稿を削除'),
      success: movedToTrash,
      partialFailure,
      refreshDrafts: (projectPath, chapterNumber, projectSession) => (
        useDraftStore.getState().loadChapterDrafts(chapterNumber, projectPath, projectSession)
      ),
    },
    manuscript: {
      confirmation: text(
        `确认删除正文「${displayName}」？\n${consequence}`,
        `Delete manuscript “${displayName}”?\n${consequenceEn}`,
        `本文「${displayName}」を削除しますか？\n${consequenceJa}`,
      ),
      confirmationTitle: text('删除正文', 'Delete manuscript', '本文を削除'),
      success: movedToTrash,
      partialFailure,
      refreshDrafts: (projectPath, _chapterNumber, projectSession) => (
        useDraftStore.getState().loadAllDrafts(projectPath, projectSession)
      ),
    },
  }
  return configs[surface]
}

function emitDeletionStatusUpdated(
  projectPath: string,
  projectSession: ProjectSessionContext,
): void {
  globalEventBus.emit('CHAPTER_DELETION_UPDATED', { projectPath, projectSession })
}

function showUncommittedError(result: ChapterDeletionResult, text: LocalizedText): void {
  const reason = failureText(currentInterfaceLocale(), resultFailure(result))
  toast.error(text(`删除失败\n\n${reason}`, `Delete failed\n\n${reason}`, `削除できませんでした。\n\n${reason}`))
}

async function finishCommittedDeletion(
  input: DeleteFinalizedChapterInput,
  projectSession: ProjectSessionContext,
  result: ChapterDeletionResult,
  config: DeletionSurfaceConfig,
): Promise<ChapterDeletionResult | null> {
  const editor = useEditorStore.getState()
  const tab = editor.tabs.find(candidate =>
    candidate.projectKey === input.projectPath
    && (candidate.id === input.tabFilePath || candidate.filePath === input.tabFilePath)
  )
  if (tab) editor.closeTab(tab.id)

  await config.refreshDrafts(input.projectPath, input.chapterNumber, projectSession)
  if (!isProjectSessionCurrent(projectSession)) return null
  globalEventBus.emit('REFRESH_RESOURCE', {
    resources: ['drafts', 'fileTree'],
    projectPath: input.projectPath,
    projectSession,
  })

  if (result.success) {
    toast.success(config.success)
  } else {
    toast.warning(config.partialFailure(failureText(currentInterfaceLocale(), resultFailure(result))), 8000)
  }
  return result
}

async function confirmLegacyKnowledgeAbsent(
  input: DeleteFinalizedChapterInput,
  operationId: string,
  projectSession: ProjectSessionContext,
  config: DeletionSurfaceConfig,
  text: LocalizedText,
): Promise<ChapterDeletionResult | null> {
  const confirmed = await confirm(text(
    '这是旧版本定稿。书童认不出的知识库资料不会自动删除，请先到知识库手动清理，再点「我已人工核对/清理，继续删除」。',
    'This chapter was finalized by an older version. Knowledge base entries Pagekin can’t trace to it won’t be removed. Clean them up in the knowledge base first, then choose “I have checked; continue deletion”.',
    '旧版の定稿のため、Pagekinが識別できない資料はナレッジベースに残ります。手動で片付けてから「手動で確認・片付け済み、削除を続行」を押してください。',
  ), {
    title: text('先检查知识库', 'Check the knowledge base first', '先にナレッジベースを確認'),
    confirmText: text('我已人工核对/清理，继续删除', 'I have checked; continue deletion', '手動で確認・片付け済み、削除を続行'),
    danger: true,
  })
  if (!confirmed || !isProjectSessionCurrent(projectSession)) return null

  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'chapter:confirm-legacy-knowledge-absent',
    operationId,
    input.projectPath,
  )
  if (!isProjectSessionCurrent(projectSession)) return null
  emitDeletionStatusUpdated(input.projectPath, projectSession)
  if (!result.committed) {
    showUncommittedError(result, text)
    return result
  }
  return finishCommittedDeletion(input, projectSession, result, config)
}

export async function deleteFinalizedChapter(
  input: DeleteFinalizedChapterInput,
): Promise<ChapterDeletionResult | null> {
  const text = useLocaleStore.getState().text
  const config = deletionSurfaceConfig(input.surface, input.displayName, text)
  const projectSession = captureProjectSession(input.project)
  if (!projectSession || !isProjectSessionPath(projectSession, input.projectPath)) return null

  const confirmed = await confirm(config.confirmation, {
    title: config.confirmationTitle,
    confirmText: text('删除', 'Delete', '削除'),
    danger: true,
  })
  if (!confirmed || !isProjectSessionCurrent(projectSession)) return null

  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'chapter:delete-finalized',
    { draftId: input.draftId, chapterNumber: input.chapterNumber },
    input.projectPath,
  )
  if (!isProjectSessionCurrent(projectSession)) return null
  emitDeletionStatusUpdated(input.projectPath, projectSession)
  if (result.operation?.legacyKnowledgeAuthorization === 'required') {
    return confirmLegacyKnowledgeAbsent(
      input,
      result.operation.operationId,
      projectSession,
      config,
      text,
    )
  }
  if (!result.committed) {
    showUncommittedError(result, text)
    return result
  }
  return finishCommittedDeletion(input, projectSession, result, config)
}

export async function confirmLegacyKnowledgeAbsentAndContinue(
  input: DeleteFinalizedChapterInput,
  operationId: string,
): Promise<ChapterDeletionResult | null> {
  const text = useLocaleStore.getState().text
  const config = deletionSurfaceConfig(input.surface, input.displayName, text)
  const projectSession = captureProjectSession(input.project)
  if (!projectSession || !isProjectSessionPath(projectSession, input.projectPath)) return null
  return confirmLegacyKnowledgeAbsent(input, operationId, projectSession, config, text)
}
