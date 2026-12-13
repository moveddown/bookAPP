import type { LocalizedText } from '../../../i18n/core'
import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { TrashedChapter } from '../../../shared/chapter-deletion'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { failureText, resultFailure } from '../../../i18n/app-errors'
import { pluralEn } from '../../../shared/plural-en'
import { useDraftUnits } from '../../../hooks/useDraftUnits'
import { sqliteTime } from '../../../shared/sqlite-time'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { InkDialog } from '../InkDialog'
import { purgeTrash, restoreTrashedChapter, retryTrashCleanup, trashEntryName } from './trash-actions'
import type { ChapterTrash } from './use-chapter-trash'
import './trash.css'

type PurgeTarget = { kind: 'one'; entry: TrashedChapter } | { kind: 'damaged'; deletionId: string } | { kind: 'all'; deletionIds: readonly string[] }
type PurgeAsk = PurgeTarget & { session: ProjectSessionContext }

function modeHint(entry: TrashedChapter, text: LocalizedText): string | null {
  if (entry.restoreMode === 'as-history') return text('这一章重写过，恢复后作为旧版本放回。', 'Rewritten since; restores as an older version.', 'この章は書き直されているため、旧バージョンとして復元します。')
  if (entry.restoreMode === 'reopen-as-draft') return text('导入的作品，恢复会开一份新草稿。', 'Imported book; restoring opens a new draft.', '取り込んだ作品のため、新しい草稿として復元します。')
  return null
}

function TrashItem({ entry, busy, onRun, onPurge }: {
  entry: TrashedChapter
  busy: boolean
  onRun: (work: () => Promise<unknown>) => void
  onPurge: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const draftUnits = useDraftUnits()
  const deletedAt = sqliteTime(entry.deletedAt)
  const when = Number.isNaN(deletedAt.getTime()) ? entry.deletedAt : deletedAt.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const words = draftUnits.amount(entry.wordCount)
  const cleanupUnfinished = entry.cleanup !== 'completed'
  const hint = modeHint(entry, text)
  return (
    <li className="stage-trash-item">
      <div className="stage-trash-main">
        <p className="stage-trash-name">
          <span className="stage-trash-no">{text(`第 ${entry.chapterNumber} 章`, `Chapter ${entry.chapterNumber}`, `第${entry.chapterNumber}章`)}</span>
          {entry.chapterTitle && <span className="stage-trash-title">{entry.chapterTitle}</span>}
        </p>
        <p className="stage-trash-meta">
          {text(`删除于 ${when} · ${words} · ${entry.versionCount} 个版本`,
            `Deleted ${when} · ${words} · ${entry.versionCount} ${pluralEn(entry.versionCount, 'version')}`,
            `${when}に削除 · ${words} · ${entry.versionCount}バージョン`)}
        </p>
        {cleanupUnfinished && <p className="stage-trash-cleanup">{text('实体稿或知识库还没清理完', 'Manuscript file or knowledge base not cleaned up yet', '本文ファイルまたはナレッジベースの片付けが未完了です。')}</p>}
        {hint && <p className="stage-trash-hint">{hint}</p>}
      </div>
      <div className="stage-trash-actions">
        {cleanupUnfinished && (
          <Button variant="text" size="sm" disabled={busy} onClick={() => onRun(() => retryTrashCleanup(entry))}>
            {text('重试清理', 'Retry cleanup', '片付けを再試行')}
          </Button>
        )}
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRun(() => restoreTrashedChapter(entry))}>
          <RotateCcw size={13} aria-hidden />{text('恢复', 'Restore', '復元')}
        </Button>
        <Button variant="danger" size="sm" disabled={busy} onClick={onPurge}>{text('彻底删除…', 'Delete permanently…', '完全に削除…')}</Button>
      </div>
    </li>
  )
}

export default function TrashDialog({ open, onOpenChange, trash }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trash: ChapterTrash
}) {
  const text = useLocaleStore(s => s.text)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<PurgeAsk | null>(null)
  const total = trash.entries.length + trash.damaged.length
  const askPurge = (target: PurgeTarget) => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (session) setAsk({ ...target, session })
  }

  const run = (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    void work().finally(() => setBusy(false))
  }

  const purgeTitle = ask?.kind === 'all'
    ? text('清空回收站？', 'Empty the trash?', 'ゴミ箱を空にしますか？')
    : ask?.kind === 'one'
      ? text(`彻底删除${trashEntryName(ask.entry, text)}？`, `Delete ${trashEntryName(ask.entry, text)} permanently?`, `${trashEntryName(ask.entry, text)}を完全に削除しますか？`)
      : text('彻底删除这一项？', 'Delete this item permanently?', 'この項目を完全に削除しますか？')
  const emptying = new Set(ask?.kind === 'all' ? ask.deletionIds : [])
  const unfinished = trash.entries.filter(entry => emptying.has(entry.deletionId) && entry.cleanup !== 'completed').length
  const purgeConsequence = ask?.kind === 'all'
    ? text(`回收站里的 ${emptying.size} 项会彻底删除，其他章节不受影响。`,
        `All ${emptying.size} ${pluralEn(emptying.size, 'item')} in the trash will be deleted permanently. Other chapters are not affected.`,
        `ゴミ箱の${emptying.size}件を完全に削除します。他の章には影響しません。`)
      + (unfinished === 0 ? '' : text(`其中 ${unfinished} 项清理没做完，项目文件夹或知识库里可能还有残留，需要时请手动删掉。`,
        ` ${unfinished} of them didn’t finish cleanup, so leftovers may remain in the project folder or knowledge base. Remove them yourself if needed.`,
        `うち${unfinished}件は片付けが未完了のため、プロジェクトフォルダーやナレッジベースに残ったものは必要に応じて手動で削除してください。`))
    : ask?.kind === 'one'
      ? text(`第 ${ask.entry.chapterNumber} 章的正文和版本会彻底删除，其他章节不受影响。`,
          `Chapter ${ask.entry.chapterNumber}’s text and versions will be deleted permanently. Other chapters are not affected.`,
          `第${ask.entry.chapterNumber}章の本文とバージョンを完全に削除します。他の章には影響しません。`)
        + (ask.entry.cleanup === 'completed' ? '' : text('它的清理没做完，项目文件夹或知识库里可能还有残留，需要时请手动删掉。',
          ' Its cleanup didn’t finish, so leftovers may remain in the project folder or knowledge base. Remove them yourself if needed.',
          '片付けが未完了のため、プロジェクトフォルダーやナレッジベースに残ったものは必要に応じて手動で削除してください。'))
      : text('这一项会彻底删除，其他章节不受影响。', 'This item will be deleted permanently. Other chapters are not affected.', 'この項目を完全に削除します。他の章には影響しません。')

  const confirmPurge = () => {
    const target = ask
    setAsk(null)
    if (!target) return
    run(() => purgeTrash(target.kind === 'all' ? { emptying: target.deletionIds } : target.kind === 'one' ? target.entry : { deletionId: target.deletionId }, target.session))
  }

  return (
      <InkDialog
        open={open}
        onOpenChange={onOpenChange}
        title={text(`回收站（${total}）`, `Trash (${total})`, `ゴミ箱（${total}）`)}
        description={text('回收站里的章节会随备份和导出一起带走。', 'Chapters in the trash are included in backups and exports.', 'ゴミ箱の章もバックアップや書き出しに含まれます。')}
        footer={(
          <>
            <Button variant="danger" disabled={busy || total === 0} onClick={() => askPurge({ kind: 'all', deletionIds: [...trash.entries, ...trash.damaged].map(item => item.deletionId) })}>{text('清空回收站…', 'Empty trash…', 'ゴミ箱を空にする…')}</Button>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>{text('关闭', 'Close', '閉じる')}</Button>
          </>
        )}
      >
        {total === 0
          ? <p className="stage-trash-empty">{text('回收站是空的。删除的章节会放在这里。', 'The trash is empty. Deleted chapters land here.', 'ゴミ箱は空です。削除した章はここに入ります。')}</p>
          : (
            <ul className="stage-trash-list" aria-label={text('回收站里的章节', 'Chapters in the trash', 'ゴミ箱の章')}>
              {trash.entries.map(entry => (
                <TrashItem key={entry.deletionId} entry={entry} busy={busy} onRun={run} onPurge={() => askPurge({ kind: 'one', entry })} />
              ))}
              {trash.damaged.map(item => (
                <li key={item.deletionId} className="stage-trash-item" data-damaged="true">
                  <div className="stage-trash-main">
                    <p className="stage-trash-name">{text('有一项读不全', 'An item could not be read', '一部を読み込めない項目があります。')}</p>
                    <p className="stage-trash-meta">{failureText(currentInterfaceLocale(), resultFailure(item))}</p>
                  </div>
                  <div className="stage-trash-actions">
                    <Button variant="danger" size="sm" disabled={busy} onClick={() => askPurge({ kind: 'damaged', deletionId: item.deletionId })}>
                      {text('彻底删除…', 'Delete permanently…', '完全に削除…')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        <DangerConfirm
          open={ask !== null}
          onOpenChange={next => { if (!next) setAsk(null) }}
          title={purgeTitle}
          consequence={purgeConsequence}
          recoverability={text('这一步无法撤销。', 'This cannot be undone.', 'この操作は取り消せません。')}
          confirmLabel={ask?.kind === 'all' ? text('清空回收站', 'Empty trash', 'ゴミ箱を空にする') : text('彻底删除', 'Delete permanently', '完全に削除')}
          cancelLabel={text('取消', 'Cancel', 'キャンセル')}
          onConfirm={confirmPurge}
        />
      </InkDialog>
  )
}
