import { parseResourceUri } from '../../shared/project-paths'
import type { DraftMeta } from '../../../electron/repositories/draft-repository'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { ipc } from '../ipc-client'

export async function readWorkflowDraftMeta(
  filePath: string,
  expectedProjectPath: string,
  projectSession: ProjectSessionContext,
): Promise<DraftMeta | null> {
  const resource = parseResourceUri(filePath)
  if (!resource || !['draft', 'manuscript', 'chapter'].includes(resource.kind)) return null
  const idMatch = filePath.match(/^ai-novel:\/\/(?:draft|manuscript)\/(\d+)$/)
  if (idMatch) {
    return ipc.invokeWithProjectSession(
      projectSession,
      'db:draft-get-meta',
      Number.parseInt(idMatch[1], 10),
      expectedProjectPath,
    )
  }

  const versionMatch = filePath.match(/v(\d+)(?:\.md)?$/)
  const chapterMatch = filePath.match(/ch(\d+)/)
  if (!versionMatch || !chapterMatch) return null
  const version = Number.parseInt(versionMatch[1], 10)
  const chapterNumber = Number.parseInt(chapterMatch[1], 10)
  const drafts = await ipc.invokeWithProjectSession(
    projectSession,
    'db:draft-list',
    chapterNumber,
    expectedProjectPath,
  )
  return drafts.find(d => d.version === version) ?? null
}
