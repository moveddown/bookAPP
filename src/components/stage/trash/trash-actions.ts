import type { LocalizedText } from '../../../i18n/core'
import type { RestoreTrashedChapterResult, TrashedChapter } from '../../../shared/chapter-deletion'
import { globalEventBus } from '../../../shared/event-bus'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { ipc } from '../../../services/ipc-client'
import { failureText, resultFailure } from '../../../i18n/app-errors'
import type { Failure } from '../../../shared/failure'
import { pluralEn } from '../../../shared/plural-en'
import { useDraftStore } from '../../../stores/draft-store'
import { recordRestoredPublication } from '../../../stores/restored-publication-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { toast } from '../../ui/Toast'
import { announceTrashChanged } from './use-chapter-trash'

type Restored = Exclude<RestoreTrashedChapterResult, { success: false }>

export function trashEntryName(entry: Pick<TrashedChapter, 'chapterNumber' | 'chapterTitle'>, text: LocalizedText): string {
  return entry.chapterTitle
    ? text(`第 ${entry.chapterNumber} 章「${entry.chapterTitle}」`, `Chapter ${entry.chapterNumber} “${entry.chapterTitle}”`, `第${entry.chapterNumber}章「${entry.chapterTitle}」`)
    : text(`第 ${entry.chapterNumber} 章`, `Chapter ${entry.chapterNumber}`, `第${entry.chapterNumber}章`)
}

export function restoredMessage(result: Restored, text: LocalizedText): string {
  const n = result.chapterNumber
  switch (result.outcome) {
    case 'restored': {
      const lines = [
        text(`已恢复第 ${n} 章的正文和全部版本。要重新收进知识库，请打开这一章，在「定稿后处理」点「重试」。`,
          `Chapter ${n} is restored with every version. To add it back to the knowledge base, open it and choose “Retry” under After finalization.`,
          `第${n}章の本文とすべてのバージョンを復元しました。ナレッジベースに戻すには、この章を開き「定稿後処理」で「再試行」を選んでください。`),
      ]
      if (result.publicationFailed) {
        lines.push(text('实体稿 txt 没写出来，在同一处点「重新写入正文」。',
          'Its manuscript file was not written. Choose “Write again” in the same place.',
          '本文のtxtファイルを書き込めませんでした。同じ画面で「本文を再度書き込む」を選んでください。'))
      }
      lines.push(text('如果删除前在软件外改过它的 txt，项目文件夹里会多一份，删掉不要的那份即可。',
        'If you edited its manuscript file outside Pagekin before deleting it, the project folder now has an extra copy. Delete the one you don’t need.',
        '削除前にアプリの外でtxtファイルを編集していた場合、プロジェクトフォルダーにコピーが残ります。不要な方を削除してください。'))
      return lines.join('\n')
    }
    case 'restored-as-history':
      return text(`第 ${n} 章已重写过，回收站里的版本放回成了旧版本。要换回它，到「版本历史」选中它，点「回退到此版本…」。`,
        `Chapter ${n} was rewritten, so the version from the trash is back as an older version. To switch to it, select it in Version history and choose “Revert to this version…”.`,
        `第${n}章は書き直されていたため、ゴミ箱の内容を旧バージョンとして復元しました。戻すには「バージョン履歴」でその版を選び、「このバージョンに戻す…」を選んでください。`)
    case 'reopened-as-draft':
      return result.created
        ? text(`已用回收站里的第 ${n} 章开了一份新草稿。导入的作品不能直接复原定稿，请检查后点「定稿」。`,
            `Opened a new draft of chapter ${n} from the trash. An imported book can’t get its old final version back directly. Check it, then choose “Finalize”.`,
            `ゴミ箱の第${n}章から新しい草稿を作成しました。取り込んだ作品の定稿は直接復元できないため、内容を確認して「定稿」を選んでください。`)
        : text(`第 ${n} 章已有一份相同的草稿，没有再开新的。请检查后点「定稿」。`,
            `Chapter ${n} already has the same draft, so no new one was opened. Check it, then choose “Finalize”.`,
            `第${n}章には同じ草稿があるため、新しい草稿は作成しませんでした。内容を確認して「定稿」を選んでください。`)
    case 'already-restored':
      return text(`第 ${n} 章已经恢复过了。`, `Chapter ${n} was already restored.`, `第${n}章はすでに復元済みです。`)
  }
}

function refreshAfterTrashChange(session: ProjectSessionContext): void {
  announceTrashChanged(session)
  void settled(useDraftStore.getState().loadAllDrafts(session.projectPath, session))
  globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts', 'fileTree', 'blueprints'], projectPath: session.projectPath, projectSession: session })
}

function currentSession(): ProjectSessionContext | null {
  return captureProjectSession(useProjectStore.getState().currentProject)
}

type Interrupted = { success: false; interrupted: true }

async function settled<T>(call: Promise<T>): Promise<T | Interrupted> {
  try {
    return await call
  } catch {
    return { success: false, interrupted: true }
  }
}

const reasonOf = (result: Interrupted | { failure?: Failure }) => {
  const { text } = useLocaleStore.getState()
  return 'interrupted' in result
    ? text('操作中断了，回收站已刷新，请看清现状后再试。', 'The action was interrupted. The trash was reloaded; check it and try again.', '操作が中断したため、ゴミ箱を更新しました。現在の状態を確認してから再試行してください。')
    : failureText(currentInterfaceLocale(), resultFailure(result))
}

export async function restoreTrashedChapter(entry: TrashedChapter): Promise<boolean> {
  const text = useLocaleStore.getState().text
  const session = currentSession()
  if (!session) return false
  const result = await settled(ipc.invokeWithProjectSession(session, 'chapter:trash-restore',
    { deletionId: entry.deletionId, draftId: entry.draftId, expectedMode: entry.restoreMode }, session.projectPath))
  if (!isProjectSessionCurrent(session)) return false
  refreshAfterTrashChange(session)
  if (!result.success) {
    toast.error(text(`${trashEntryName(entry, text)}没有恢复\n\n${reasonOf(result)}`,
      `${trashEntryName(entry, text)} was not restored\n\n${reasonOf(result)}`,
      `${trashEntryName(entry, text)}を復元できませんでした。\n\n${reasonOf(result)}`), 10000)
    return false
  }
  if (result.outcome === 'restored') recordRestoredPublication(session, result.draftId, result.finalizationId, result.publicationStatus)
  const message = restoredMessage(result, text)
  if (result.outcome === 'restored' && result.publicationFailed) toast.warning(message, 12000)
  else toast.success(message, result.outcome === 'already-restored' ? 4000 : 12000)
  return true
}

export async function purgeTrash(
  target: TrashedChapter | { deletionId: string } | { emptying: readonly string[] },
  session: ProjectSessionContext,
): Promise<boolean> {
  const text = useLocaleStore.getState().text
  if (!isProjectSessionCurrent(session)) return false
  const request = { deletionIds: 'emptying' in target ? [...target.emptying] : [target.deletionId] }
  const result = await settled(ipc.invokeWithProjectSession(session, 'chapter:trash-purge', request, session.projectPath))
  if (!isProjectSessionCurrent(session)) return false
  refreshAfterTrashChange(session)
  if (!result.success) {
    toast.error(text(`彻底删除没有完成\n\n${reasonOf(result)}`, `Permanent deletion did not finish\n\n${reasonOf(result)}`, `完全には削除できませんでした。\n\n${reasonOf(result)}`))
    return false
  }
  if ('emptying' in target) {
    const message = await emptiedMessage(session, result.purged.length, text)
    if (isProjectSessionCurrent(session)) toast.success(message)
    return true
  }
  toast.success('chapterNumber' in target
    ? text(`已彻底删除${trashEntryName(target, text)}。`, `${trashEntryName(target, text)} was deleted permanently.`, `${trashEntryName(target, text)}を完全に削除しました。`)
    : text('已彻底删除这一项。', 'The item was deleted permanently.', 'この項目を完全に削除しました。'))
  return true
}

async function emptiedMessage(session: ProjectSessionContext, purged: number, text: LocalizedText): Promise<string> {
  const left = await settled(ipc.invokeWithProjectSession(session, 'chapter:trash-list', session.projectPath))
  return left.success && left.entries.length + left.damaged.length === 0
    ? text('已清空回收站。', 'The trash is empty.', 'ゴミ箱を空にしました。')
    : text(`已彻底删除 ${purged} 项。`, `Deleted ${purged} ${pluralEn(purged, 'item')} permanently.`, `${purged}件を完全に削除しました。`)
}

export async function retryTrashCleanup(entry: TrashedChapter): Promise<void> {
  const text = useLocaleStore.getState().text
  const session = currentSession()
  if (!session) return
  const result = await settled(ipc.invokeWithProjectSession(session, 'chapter:retry-deletion', entry.deletionId, session.projectPath))
  if (!isProjectSessionCurrent(session)) return
  refreshAfterTrashChange(session)
  if (result.success) {
    toast.success(text(`${trashEntryName(entry, text)}的清理完成了，现在可以恢复。`, `Cleanup for ${trashEntryName(entry, text)} is done. It can be restored now.`, `${trashEntryName(entry, text)}の片付けが完了し、復元できるようになりました。`))
  } else {
    toast.error(text(`重试清理没有完成\n\n${reasonOf(result)}`, `Cleanup retry did not finish\n\n${reasonOf(result)}`, `片付けの再試行は完了しませんでした。\n\n${reasonOf(result)}`))
  }
}
