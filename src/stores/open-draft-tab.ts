import { draftResourceUri } from '../shared/project-paths'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { getActiveProjectSessionContext, sameProjectSessionContext } from '../shared/project-session-context'
import { readResourceContent } from '../services/resource-protocol'
import type { DraftMeta } from '../../electron/repositories/draft-repository'
import { useEditorStore } from './editor-store'

export async function openDraftTab(
  draft: DraftMeta,
  name: string,
  session: ProjectSessionContext,
  stillWanted: () => boolean = () => true,
): Promise<boolean> {
  const filePath = draftResourceUri(draft.id)
  const content = await readResourceContent(filePath, session)
  if (!stillWanted() || !sameProjectSessionContext(session, getActiveProjectSessionContext())) return false
  useEditorStore.getState().openFile({
    id: filePath,
    name,
    type: 'chapter',
    filePath,
    content,
    savedContent: content,
    draftId: draft.id,
    chapterNumber: draft.chapterNumber,
    draftStatus: draft.status,
    projectKey: session.projectPath,
    projectSessionLease: session.leaseId,
  })
  return true
}
