import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import { chapterTabName } from '../../../shared/chapter-label'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { draftResourceUri, isResourceUri, parseResourceUri } from '../../../shared/project-paths'
import { getActiveProjectSessionContext, sameProjectPathKey, sameProjectSessionContext } from '../../../shared/project-session-context'
import { fetchChapterDrafts, useDraftStore } from '../../../stores/draft-store'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { displayedErrorMessage } from '../../../i18n/app-errors'
import { chapterNavigationEpoch, chapterPlanTabId, openChapter } from '../../../stores/navigation/stage-navigation'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { openDraftTab } from '../../../stores/open-draft-tab'
import { toast } from '../../ui/Toast'

export const RECOVERY_PREFIX = 'ai-novel://recovery/'

export function isProjectFileTab(tab: EditorTab): boolean {
  return (tab.type === 'chapter' || tab.type === 'outline') && Boolean(tab.filePath) && !isResourceUri(tab.filePath!)
}

export function isProseDocumentTab(tab: EditorTab): boolean {
  return tab.type === 'chapter' && Boolean(tab.filePath?.startsWith(RECOVERY_PREFIX) || tab.filePath?.startsWith('ai-novel://revision/'))
    || isProjectFileTab(tab)
}

export function isChapterViewTab(tab: EditorTab): boolean {
  if (tab.type !== 'chapter') return false
  if (!tab.filePath) return tab.chapterNumber !== undefined
  const kind = parseResourceUri(tab.filePath)?.kind
  return kind === 'draft' || kind === 'manuscript'
}

export async function swapChapterTab(tabId: string, open: () => Promise<boolean> | boolean, before?: string): Promise<void> {
  const tabs = useEditorStore.getState().tabs
  const index = tabs.findIndex(tab => tab.id === tabId)
  before ??= tabs[index]?.content
  if (!(await open())) return
  const opened = useEditorStore.getState().activeTabId
  if (!opened || opened === tabId) return
  const old = useEditorStore.getState().tabs.find(tab => tab.id === tabId)
  if (old?.dirty && old.content !== before) {
    const text = useLocaleStore.getState().text
    toast.warning(text('原来那一稿在切换时又有了修改，它的标签留着，请保存后再关闭。', 'The previous draft changed while switching, so its tab stays open. Save it before closing.', '切り替え中に元の原稿が変更されたため、タブを開いたままにしました。保存してから閉じてください。'))
    return
  }
  useEditorStore.getState().closeTab(tabId)
  if (index < 0) return
  useEditorStore.setState(state => {
    const tab = state.tabs.find(candidate => candidate.id === opened)
    if (!tab) return state
    const rest = state.tabs.filter(candidate => candidate !== tab)
    rest.splice(Math.min(index, rest.length), 0, tab)
    return { tabs: rest, activeTabId: opened }
  })
}

export function openDraftInChapterView(draft: DraftMeta, title: string, session: ProjectSessionContext): Promise<boolean> {
  return openDraftTab(draft, chapterTabName(draft.chapterNumber, title, useLocaleStore.getState().text), session)
}

async function showDraft(filePath: string, chapterNumber: number, session: ProjectSessionContext): Promise<void> {
  const editor = useEditorStore.getState()
  const open = editor.tabs.find(tab => tab.type === 'chapter' && tab.projectKey === session.projectPath && tab.filePath === filePath)
  if (open) {
    editor.setActiveTab(open.id)
    return
  }
  const epoch = chapterNavigationEpoch()
  let switched = false
  const unsubscribe = useEditorStore.subscribe((state, previous) => {
    if (state.activeTabId !== previous.activeTabId) switched = true
  })
  try {
    const draft = (await fetchChapterDrafts(chapterNumber, session)).find(candidate => draftResourceUri(candidate.id) === filePath)
    if (!draft) {
      if (!sameProjectSessionContext(session, getActiveProjectSessionContext())) return
      if (useStageStore.getState().chapterRequest?.filePath === filePath) useStageStore.setState({ chapterRequest: null })
      const stayed = () => !switched
      const opened = stayed() && chapterNavigationEpoch() === epoch && await openChapter(chapterNumber, stayed)
      if (!sameProjectSessionContext(session, getActiveProjectSessionContext())) return
      const text = useLocaleStore.getState().text
      toast.warning(opened
        ? text(`第 ${chapterNumber} 章这一稿已被删除，已打开这一章现在的内容。`, `That draft of chapter ${chapterNumber} was deleted. Opened the chapter's current content instead.`, `第${chapterNumber}章のこの原稿は削除されたため、現在の本文を開きました。`)
        : text(`第 ${chapterNumber} 章这一稿已被删除。`, `That draft of chapter ${chapterNumber} was deleted.`, `第${chapterNumber}章のこの原稿は削除されました。`))
      return
    }
    const plan = useEditorStore.getState().tabs.find(tab => tab.id === chapterPlanTabId(chapterNumber, session.projectPath))
    const opener = () => openDraftInChapterView(draft, draft.chapterTitle ?? '', session)
    if (plan) await swapChapterTab(plan.id, opener)
    else await opener()
  } finally {
    unsubscribe()
  }
}

export function installChapterTabRouting(): () => void {
  let handling = false
  return useEditorStore.subscribe((state, previous) => {
    if (handling) return
    const session = getActiveProjectSessionContext()
    if (!session) return
    const active = state.tabs.find(tab => tab.id === state.activeTabId)
    if (!active || !active.projectKey || !sameProjectPathKey(active.projectKey, session.projectPath)) return
    const activated = state.activeTabId !== previous.activeTabId || previous.tabs.find(tab => tab.id === active.id) !== active

    const target = active.filePath ? parseResourceUri(active.filePath) : null
    const routed = activated && target?.kind === 'draft' && active.chapterNumber !== undefined
      && (active.type === 'review-report' || (active.type === 'diff' && Boolean(active.revisionPath)))
    if (routed && active.filePath && active.chapterNumber !== undefined) {
      handling = true
      try {
        useEditorStore.getState().closeTab(active.id)
        useStageStore.setState({ chapterRequest: { session, filePath: active.filePath } })
      } finally {
        handling = false
      }
      const chapterNumber = active.chapterNumber
      void showDraft(active.filePath, chapterNumber, session).catch(error => {
        const { text } = useLocaleStore.getState()
        const reason = displayedErrorMessage(currentInterfaceLocale(), error)
        toast.error(text(`打开第 ${chapterNumber} 章失败：${reason}`, `Could not open chapter ${chapterNumber}: ${reason}`, `第${chapterNumber}章を開けませんでした：${reason}`))
      })
      return
    }

    const isNewDraft = active.type === 'chapter' && target?.kind === 'draft' && !previous.tabs.some(tab => tab.id === active.id)
    if (!isNewDraft) return
    const chapterNumber = active.chapterNumber ?? Object.values(useDraftStore.getState().draftsByChapter).flat().find(draft => draftResourceUri(draft.id) === active.filePath)?.chapterNumber
    if (chapterNumber === undefined) return
    const planId = chapterPlanTabId(chapterNumber, session.projectPath)
    if (!state.tabs.some(tab => tab.id === planId)) return
    handling = true
    try {
      void swapChapterTab(planId, () => true)
    } finally {
      handling = false
    }
  })
}
