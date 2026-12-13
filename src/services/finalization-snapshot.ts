import type { ProjectSessionContext } from '../shared/ipc-channels'
import {
  sameProjectPathKey,
  sameProjectSessionContext,
} from '../shared/project-session-context'
import type { EditorTab } from '../stores/editor-store'
import { currentInterfaceLocale } from '../stores/locale-store'
import { authorError } from '../i18n/app-errors'
import { note } from '../shared/failure'

export type FinalizationPublicationStatus = 'pending' | 'published'

export interface FinalizationSnapshot {
  tabId: string
  projectPath: string
  projectSession: ProjectSessionContext
  draftId: number
  chapterNumber: number
  chapterTitle: string
  content: string
  contentRevision: number
}

export interface FinalizationCompletion {
  finalizationId: string
  contentHash: string
  contentRevision: number
  draftId: number
  projectPath: string
  projectSession: ProjectSessionContext
  publicationStatus: FinalizationPublicationStatus
}

export function finalizationContentRevision(editorRevision: number | undefined): number {
  return (editorRevision ?? 0) + 1
}

export function captureFinalizationSnapshot(input: {
  tab: EditorTab
  projectSession: ProjectSessionContext
  chapterTitle: string
}): FinalizationSnapshot {
  const { tab, projectSession, chapterTitle } = input
  if (!tab.projectKey || !sameProjectPathKey(tab.projectKey, projectSession.projectPath)) {
    throw authorError(currentInterfaceLocale(), { note: note('定稿目标不属于当前项目会话', 'This chapter does not belong to the open book session.', '定稿の対象は現在のプロジェクトのセッションに属していません。') })
  }
  if (!Number.isInteger(tab.draftId) || tab.draftId === undefined) {
    throw authorError(currentInterfaceLocale(), { note: note('找不到已保存的草稿，无法定稿。请重新打开草稿再试。', 'This tab is not linked to a saved draft. Reopen the draft and try again.', '保存済みの草稿が見つからないため、定稿できません。草稿を開き直してください。') })
  }
  if (!Number.isInteger(tab.chapterNumber) || tab.chapterNumber === undefined) {
    throw authorError(currentInterfaceLocale(), { note: note('这份草稿没有章号，无法定稿。请重新打开草稿再试。', "This draft has no chapter number, so it can't be finalized. Reopen it and try again.", '章番号がないため定稿できません。草稿を開き直してください。') })
  }

  const frozenSession = Object.freeze({ ...projectSession })
  return Object.freeze({
    tabId: tab.id,
    projectPath: tab.projectKey,
    projectSession: frozenSession,
    draftId: tab.draftId,
    chapterNumber: tab.chapterNumber,
    chapterTitle,
    content: tab.content ?? '',
    contentRevision: finalizationContentRevision(tab.contentRevision),
  })
}

export function reconcileFinalizationCompletion(
  tab: EditorTab,
  snapshot: FinalizationSnapshot,
  completion: FinalizationCompletion,
): EditorTab {
  const sameTarget = (
    tab.id === snapshot.tabId
    && tab.draftId === snapshot.draftId
    && tab.projectSessionLease === snapshot.projectSession.leaseId
    && sameProjectPathKey(tab.projectKey, snapshot.projectPath)
    && sameProjectSessionContext(snapshot.projectSession, completion.projectSession)
    && sameProjectPathKey(completion.projectPath, snapshot.projectPath)
    && completion.draftId === snapshot.draftId
    && completion.contentRevision === snapshot.contentRevision
  )
  const replacedFinal = !sameTarget
    && tab.draftStatus === 'finalized'
    && tab.draftId !== snapshot.draftId
    && tab.chapterNumber === snapshot.chapterNumber
    && tab.projectSessionLease === snapshot.projectSession.leaseId
    && sameProjectPathKey(tab.projectKey, snapshot.projectPath)
  if (replacedFinal) return { ...tab, draftStatus: 'superseded' }
  if (!sameTarget) return tab

  const snapshotStillCurrent = (
    finalizationContentRevision(tab.contentRevision) === snapshot.contentRevision
    && (tab.content ?? '') === snapshot.content
  )
  if (!snapshotStillCurrent) {
    return {
      ...tab,
      dirty: true,
      finalizationId: completion.finalizationId,
      finalizationPublication: completion.publicationStatus,
      finalizationConflict: {
        finalizationId: completion.finalizationId,
        publicationStatus: completion.publicationStatus,
      },
    }
  }

  return {
    ...tab,
    savedContent: snapshot.content,
    dirty: false,
    draftStatus: 'finalized',
    finalizationId: completion.finalizationId,
    finalizationPublication: completion.publicationStatus,
    finalizationConflict: undefined,
  }
}
