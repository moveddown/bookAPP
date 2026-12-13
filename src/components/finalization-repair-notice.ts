import type { LocalizedText } from '../i18n/core'
import type { DuplicateFinalizationRepair } from '../shared/finalization-repair'
import { pluralEn } from '../shared/plural-en'
import { useLocaleStore } from '../stores/locale-store'
import { openInkPrompt } from './ui/InkPrompt'

export function finalizationRepairMessage(repair: DuplicateFinalizationRepair, text: LocalizedText): string {
  const chapters = repair.chapters.map(chapter => {
    const replaced = pluralEn(chapter.superseded.length, 'replaced final')
    const versions = chapter.superseded.map(item => `v${item.version}`).join(text('、', ', ', '、'))
    const files = chapter.superseded.map(item => item.targetFileName).filter(Boolean)
    const inKnowledge = chapter.superseded.some(item => item.knowledgeDocumentId)
    const lines = [text(
      `第 ${chapter.chapterNumber} 章：保留 v${chapter.keptVersion} 作为定稿，${versions} 改为「已被替换的定稿」。`,
      `Chapter ${chapter.chapterNumber}: kept v${chapter.keptVersion} as the final version; ${versions} became ${chapter.superseded.length === 1 ? 'a ' : ''}${replaced}.`,
      `第${chapter.chapterNumber}章はv${chapter.keptVersion}を定稿として残し、${versions}を「差し替え前の定稿」に変更しました。`,
    )]
    if (chapter.cleanupRegistered) {
      const leftovers = [
        inKnowledge ? text('留在知识库里的内容', 'the knowledge base', 'ナレッジベースに取り込んだ内容') : '',
        files.length > 0 ? text('的实体稿', 'the manuscript folder', '書き出した本文ファイル') : '',
      ].filter(Boolean).join(text('和它', ' and ', 'と'))
      lines.push(text(
        `旧定稿${leftovers}，可以在这一章的「定稿后处理」里点「重试」清理；和旧定稿对不上（可能改过）的会留着。`,
        `To clean up what the ${replaced} left in ${leftovers}, select Retry under After finalization in this chapter. Anything that no longer matches (it may have been edited) is kept.`,
        `この章の「定稿後処理」で「再試行」を押すと、旧定稿から${leftovers}を片付けられます。編集などで旧定稿と一致しなくなったものは残ります。`,
      ))
    } else if (inKnowledge) {
      lines.push(text(
        '这一章旧定稿的内容还留在知识库里，目前不能单独删除。',
        `Text from this chapter's ${replaced} is still in the knowledge base and can't be removed on its own yet.`,
        'この章の旧定稿の内容がナレッジベースに残っています。今はその内容だけを削除することはできません。',
      ))
    }
    if (files.length > 0) {
      lines.push(text('旧定稿留下的实体稿：', `Manuscript ${pluralEn(files.length, 'file')} left by the ${replaced}: `, '旧定稿の本文ファイル：') + files.join(text('；', '; ', '；')))
    }
    return lines.join('\n')
  })
  return [
    text(
      '这部作品有章节存着不止一份定稿（旧版本「回退到此版本…」后再定稿留下的），挡住了后面的章节。已经修好：',
      'Some chapters had more than one final version (left by refinalizing after “Revert to this version…” in an older release), which blocked writing later chapters. This is now fixed:',
      '旧版で「このバージョンに戻す…」を選んで再び定稿した章に複数の定稿が残り、後続の章を執筆できなくなっていました。重複を修復しました。',
    ),
    ...chapters,
    repair.chapters.some(chapter => !chapter.cleanupRegistered && chapter.superseded.some(item => item.targetFileName))
      ? text(
        '旧定稿的正文仍在版本历史里。它留下的实体稿没有自动删除，可以在正文目录里自行删除。',
        'The replaced text is still in version history. Its manuscript files were not deleted; you can delete them from the manuscript folder.',
        '旧定稿の本文はバージョン履歴に残っています。残った本文ファイルは本文フォルダーから手動で削除できます。',
      )
      : text('旧定稿的正文仍在版本历史里。', 'The replaced text is still in version history.', '旧定稿の本文はバージョン履歴に残っています。'),
  ].join('\n\n')
}

export async function showFinalizationRepairNotice(repair: DuplicateFinalizationRepair, signal?: AbortSignal): Promise<void> {
  if (repair.chapters.length === 0) return
  const text = useLocaleStore.getState().text
  await openInkPrompt({
    kind: 'notice',
    title: text('已修复重复的定稿', 'Duplicate final versions repaired', '定稿の重複を修復しました'),
    message: finalizationRepairMessage(repair, text),
    confirmText: text('知道了', 'Got it', '了解'),
    signal,
  })
}
