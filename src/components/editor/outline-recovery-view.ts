import { copyLocale, type LocalizedText } from '../../i18n/core'
import type { InterfaceLocale } from '../../i18n/types'
import type { GenerationRecoveryContext } from '../../shared/generation-owner-contract'
import { outlineRecoveryGuide, planningRemainingText } from '../run/run-recovery'
import type { NoticeTone } from '../ui/Notice'

export interface OutlineRecoveryView {
  phase: 'editable' | 'saved' | 'waiting' | 'blocked'
  notice: { tone: NoticeTone; title: string; lines: string[] }
  continuable: boolean
  primary: 'save' | 'continue' | null
}

const span = (chapters: readonly number[]) => chapters.length > 1 ? `${chapters[0]}–${chapters.at(-1)}` : `${chapters[0]}`

export function outlineRecoveryView(
  recovery: GenerationRecoveryContext,
  snapshot: 'pending' | 'saved' | undefined,
  locale: InterfaceLocale,
  text: LocalizedText,
  targetAmount: (count: number) => string,
): OutlineRecoveryView {
  const guide = outlineRecoveryGuide(recovery, snapshot, copyLocale(locale))
  const continuation = recovery.planningContinuation, continuable = guide.continuable
  const next = [
    continuation?.state === 'save-prefix' && text('保存后可继续生成。', 'Save to generate the rest.', '保存すると生成を続けられます。'),
    continuation?.remainingRange && planningRemainingText(continuation.remainingRange, targetAmount(continuation.targetUnits), text),
  ].filter(Boolean).join(locale === 'en-US' ? ' ' : '')
  const phase = ({ unavailable: 'blocked', regenerate: 'blocked', continued: 'blocked', saved: 'saved', waiting: 'waiting', editable: 'editable' } as const)[guide.kind]
  const view = (tone: NoticeTone, title: string, line: string | null, aside: string | null = null): OutlineRecoveryView => ({
    phase, continuable, primary: guide.primary,
    notice: { tone, title, lines: [line, guide.showRemaining && next, aside].filter((item): item is string => Boolean(item)) },
  })
  const candidate = recovery.plotOutlineRecovery, outline = recovery.plotOutline
  if (guide.kind !== 'editable' || !candidate || !outline) return view(guide.tone, guide.title ?? '', guide.note)

  const done = candidate.completeChapters
  const stopped = outline.cursor.kind === 'stopped' || outline.cursor.kind === 'request' ? outline.cursor.chapterNumber : null
  const heading = outline.sourceExpected.writingLanguage === 'en-US' ? `## Chapter ${stopped}:` : `## 第${stopped}章：`
  const written = done.length > 1 ? `Chapters ${span(done)} are written` : `Chapter ${span(done)} is written`
  const reply = candidate.rejectedReply && stopped !== null
    ? text(`第 ${stopped} 章那次的回复在「原始候选」里。`, `Chapter ${stopped}'s last reply is under “Original candidate”.`, `第${stopped}章の前回の応答は「元の候補」にあります。`) : null
  if (done.length > 0 && stopped !== null) {
    return view('info', text(`第 ${span(done)} 章已写好，第 ${stopped} 章没写成`, `${written}; chapter ${stopped} is not`, `第${span(done)}章は執筆済み、第${stopped}章は未完成`), null, reply)
  }
  if (done.length > 0) {
    return view('info', text(`第 ${span(done)} 章已写好，还没存进正式大纲`, `${written} but not in the outline yet`, `第${span(done)}章は執筆済み、正式なアウトラインには未保存`),
      text('点「保存恢复大纲」存进正式大纲。', 'Click “Save recovered outline” to add them to the outline.', '「復元したアウトラインを保存」で正式なアウトラインに保存してください。'))
  }
  if (stopped === null) return view('info', text('大纲没有写完', 'The outline is unfinished', 'アウトラインは未完成です'), null)
  return view('info', text(`第 ${stopped} 章没写成`, `Chapter ${stopped} was not written`, `第${stopped}章は未完成`), continuable
    ? text(`点「继续生成缺少的章节」重新生成；也可以自己补全（以「${heading}」开头）后保存。`,
      `Click “Generate remaining chapters” to try again, or complete it yourself (start with “${heading}”) and save.`,
      `「不足している章を生成」で再生成できます。「${heading}」から書き足して保存することもできます。`)
    : text(`自己补全它（以「${heading}」开头）后保存。`, `Complete it yourself (start with “${heading}”) and save.`, `「${heading}」から書き足して保存してください。`), reply)
}
