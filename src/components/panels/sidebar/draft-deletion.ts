import { draftResourceUri } from '../../../shared/project-paths'
import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import { useDraftStore } from '../../../stores/draft-store'
import { ipc } from '../../../services/ipc-client'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectData } from '../../../shared/ipc-channels'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { failureText, resultFailure } from '../../../i18n/app-errors'
import { toast } from '../../ui/Toast'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../../project-session-gate'
import { deleteFinalizedChapter } from './finalized-chapter-deletion'

export async function deleteDraftVersion({ draft, displayName, projectKey, project, doneMessage }: {
  draft: DraftMeta
  displayName: string
  projectKey: string
  project: ProjectData | null
  doneMessage?: string
}): Promise<boolean> {
  const text = useLocaleStore.getState().text
  const finalizedDeletion = () => deleteFinalizedChapter({
    project,
    projectPath: projectKey,
    draftId: draft.id,
    chapterNumber: draft.chapterNumber,
    displayName,
    tabFilePath: draftResourceUri(draft.id),
    surface: 'draft',
  })
  const projectSession = captureProjectSession(project)
  if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return false
  const result = await ipc.invokeWithProjectSession(
    projectSession,
    'db:draft-delete',
    draft.id,
    projectKey,
  )
  if (!isProjectSessionCurrent(projectSession)) return false
  const failure = resultFailure(result)
  if (failure?.code === 'FINALIZED_DRAFT_DELETE_REQUIRED') {
    await useDraftStore.getState().loadChapterDrafts(
      draft.chapterNumber,
      projectKey,
      projectSession,
    )
    if (!isProjectSessionCurrent(projectSession)) return false
    await finalizedDeletion()
    return false
  }
  if (!result.success) {
    const reason = failureText(currentInterfaceLocale(), failure)
    toast.error(text(`删除失败\n\n${reason}`, `Delete failed\n\n${reason}`, `削除できませんでした。\n\n${reason}`))
    return false
  }
  await useDraftStore.getState().loadChapterDrafts(
    draft.chapterNumber,
    projectKey,
    projectSession,
  )
  if (!isProjectSessionCurrent(projectSession)) return false
  globalEventBus.emit('REFRESH_RESOURCE', {
    resources: ['drafts', 'fileTree'],
    projectPath: projectKey,
    projectSession,
  })
  toast.success(doneMessage ?? text(`已删除 ${displayName}`, `Deleted ${displayName}`, `${displayName}を削除しました。`))
  return true
}
