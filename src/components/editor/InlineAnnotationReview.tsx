import { ignoreFailure } from '../../shared/ignore-failure'
import { useEffect, useMemo, useRef, useState } from 'react'
import { diff_match_patch, DIFF_DELETE, DIFF_INSERT } from 'diff-match-patch'
import { Check } from 'lucide-react'
import { copyLocale, localize } from '../../i18n/core'
import { errorCodeOf, failureText, reasonOf } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import { createEditorInlineGeneration } from '../../services/editor-inline-generation'
import { routeModelId } from '../../services/model-routing'
import { getActiveProjectSessionContext } from '../../shared/project-session-context'
import { EDITOR_INLINE_INSTRUCTION_MAX_LENGTH, type EditorInlineAnnotation } from '../../shared/editor-inline-generation'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useLayoutStore } from '../../stores/layout-store'
import { Button } from '../ui/Button'

type Piece = { kind: 'same'; text: string } | { kind: 'change'; index: number; from: number; to: number; before: string; after: string }
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff
function splitChanges(before: string, after: string): Piece[] {
  const engine = new diff_match_patch()
  const diffs = engine.diff_main(before, after)
  engine.diff_cleanupSemantic(diffs)
  const runs: ({ same: string } | { before: string; after: string })[] = []
  for (const [kind, text] of diffs) {
    const last = runs.at(-1)
    if (kind === 0) { runs.push({ same: text }); continue }
    const run = last && !('same' in last) ? last : { before: '', after: '' }
    if (run !== last) runs.push(run)
    if (kind === DIFF_DELETE) run.before += text
    if (kind === DIFF_INSERT) run.after += text
  }
  runs.forEach((run, i) => {
    if ('same' in run) return
    const prev = runs[i - 1], next = runs[i + 1]
    if (prev && 'same' in prev && isHighSurrogate(prev.same.charCodeAt(prev.same.length - 1))) {
      const char = prev.same.slice(-1)
      prev.same = prev.same.slice(0, -1); run.before = char + run.before; run.after = char + run.after
    }
    if (next && 'same' in next && isLowSurrogate(next.same.charCodeAt(0))) {
      const char = next.same.slice(0, 1)
      next.same = next.same.slice(1); run.before += char; run.after += char
    }
  })
  const pieces: Piece[] = []
  let offset = 0
  let index = 0
  for (const run of runs) {
    if ('same' in run) { if (run.same) pieces.push({ kind: 'same', text: run.same }); offset += run.same.length; continue }
    pieces.push({ kind: 'change', index: index++, from: offset, to: offset + run.before.length, before: run.before, after: run.after })
    offset += run.before.length
  }
  return pieces
}

type Change = { value: string; accepted: boolean; editing: boolean; busy: boolean; error: string }
export default function InlineAnnotationReview({ before, after, annotations, onCommit, onCancel }: {
  before: string; after: string; annotations: EditorInlineAnnotation[]
  onCommit: (result: string) => Promise<void>; onCancel: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const settingsOpen = useLayoutStore(s => s.settingsOpen)
  const pieces = useMemo(() => splitChanges(before, after), [before, after])
  const [changes, setChanges] = useState<Change[]>(() => pieces.flatMap(piece => piece.kind === 'change'
    ? [{ value: piece.after, accepted: false, editing: false, busy: false, error: '' }] : []))
  const [committing, setCommitting] = useState(false)
  const [activeChange, setActiveChange] = useState<number | null>(null)
  const [error, setError] = useState('')
  const commitGuard = useRef(false)
  const rerollClients = useRef(new Set<ReturnType<typeof createEditorInlineGeneration>>())
  useEffect(() => {
    const clients = rerollClients.current
    return () => {
      for (const client of clients) void ignoreFailure('inline rewrite cancellation failed', () => client.cancel())
    }
  }, [])
  const shownRerolls = useRef(new Set<ReturnType<typeof createEditorInlineGeneration>>())
  useEffect(() => {
    if (settingsOpen) return
    for (const client of shownRerolls.current) client.delivered()
    shownRerolls.current.clear()
  }, [settingsOpen, changes])
  const update = (index: number, patch: Partial<Change>) => setChanges(current => current.map((item, i) => i === index ? { ...item, ...patch } : item))
  const commit = async (next: Change[]) => {
    if (commitGuard.current || next.some(item => !item.accepted || item.busy)) return
    commitGuard.current = true; setCommitting(true); setError('')
    try {
      await onCommit(pieces.map(piece => piece.kind === 'same' ? piece.text : next[piece.index]!.value).join(''))
    } catch (cause) {
      const code = errorCodeOf(cause)
      setError(code === 'SOURCE_DRAFT_CHANGED'
        ? text('正文或来源已变化，这次修改不能保存。取消后可重新统一修改。', 'The chapter or its sources changed, so these edits cannot be saved. Cancel and run the revision again.', '本文または参照元が変わったため、変更を保存できません。「キャンセル」してから、もう一度「一括修正」を選んでください。')
        : code === 'DRAFT_NOT_EDITABLE'
          ? text('修改还在，但正文现在不能编辑，没有保存。等本章任务结束再点「接受全部」，或点「取消」放弃。', 'Your edits are still here, but the chapter cannot be edited right now, so nothing was saved. Click Accept all once the chapter task finishes, or Cancel to drop them.', '変更は残っていますが、本文を編集できず、保存されていません。この章のタスクが終わったら「すべて採用」を選ぶか、「キャンセル」で変更を破棄してください。')
          : code === 'DRAFT_NOT_WRITABLE'
            ? text('这一稿已定稿或有了新版本，修改没有保存。点「取消」后到当前版本里改。', 'This draft was finalized or replaced by a newer version, so nothing was saved. Click Cancel and edit the current version.', 'この原稿は定稿済みか、新しいバージョンがあるため、変更は保存されていません。「キャンセル」を選び、現在のバージョンで編集してください。')
            : text('保存版本失败，修改仍在当前页面，请重试。', 'Could not save the version. Your edits are still here; try again.', 'バージョンを保存できませんでした。変更はこの画面に残っているので、再試行してください。'))
      commitGuard.current = false
    }
    finally { setCommitting(false) }
  }
  const accept = (index: number) => {
    const next = changes.map((item, i) => i === index ? { ...item, accepted: true, editing: false } : item)
    setChanges(next); setActiveChange(null); void commit(next)
  }
  const closingAfter = (position: number) => {
    const next = pieces[position + 1]
    return pieces[position]?.kind === 'change' && next?.kind === 'same' ? /^[，。、；：！？）」』”’]*/.exec(next.text)![0] : ''
  }
  const wrapAllBut = (value: string, kept: number) => {
    const chars = Array.from(value)
    return <><span className="inline-annotation-wrap">{chars.slice(0, chars.length - kept).join('')}</span>{chars.slice(chars.length - kept).join('')}</>
  }
  const toggle = (index: number) => setActiveChange(current => current === index ? null : index)
  const acceptAll = () => { const next = changes.map(item => ({ ...item, accepted: true, editing: false })); setChanges(next); void commit(next) }
  const reroll = async (piece: Extract<Piece, { kind: 'change' }>) => {
    const session = getActiveProjectSessionContext()
    const selected = changes[piece.index]?.value || piece.before
    if (!session || !selected) { update(piece.index, { error: text('没有可重新生成的文字', 'No text to regenerate', '再生成するテキストがありません。') }); return }
    const notes = annotations.filter(item => piece.from === piece.to ? item.from <= piece.from && item.to >= piece.from : item.from < piece.to && item.to > piece.from).map(item => item.instruction).join('；')
    const context = `${before.slice(Math.max(0, piece.from - 160), piece.from)}……${before.slice(piece.to, piece.to + 160)}`
    const instruction = localize(copyLocale(currentInterfaceLocale()), `重新改写所选片段，只输出片段。上下文：${context}。作者意见：${notes}`, `Rewrite only the selected passage. Context: ${context}. Author notes: ${notes}`)
    if (Array.from(instruction).length > EDITOR_INLINE_INSTRUCTION_MAX_LENGTH) {
      update(piece.index, { error: text('这处的批注太长，没法重新生成。可以点「编辑」直接改。', 'The notes for this change are too long to regenerate it. Use Edit to change it directly.', '注釈が長すぎて再生成できません。「編集」で直接修正できます。') })
      return
    }
    update(piece.index, { busy: true, accepted: false, editing: false, error: '' })
    const client = createEditorInlineGeneration(session)
    rerollClients.current.add(client)
    try {
      await client.open({ input: { action: 'instruct', instruction, documentText: selected, selectedText: selected, from: 0, to: selected.length }, modelId: routeModelId('editor-inline') ?? '', uiActionNonce: crypto.randomUUID() })
      const receipt = await client.execute()
      if (receipt.outcome.status !== 'completed' || receipt.outcome.finishReason !== 'stop' || receipt.sourceStatus !== 'current' || !(receipt.run.candidates ?? receipt.run.artifacts).some(candidate => candidate.text === receipt.outcome.content && candidate.status === 'completed' && candidate.compositionEligible)) throw new Error(receipt.outcome.receipt.failureCode ?? 'REROLL_INCOMPLETE')
      const candidate = receipt.outcome.content
      const position = pieces.indexOf(piece)
      const preceding = pieces[position - 1], following = pieces[position + 1]
      const overlap = candidate.length > 1 && ((following?.kind === 'same' && following.text.length > 0 && candidate.endsWith(following.text[0]!))
        || (preceding?.kind === 'same' && preceding.text.length > 0 && candidate.startsWith(preceding.text.at(-1)!)))
      shownRerolls.current.add(client)
      update(piece.index, { value: candidate, busy: false, editing: false,
        error: overlap ? text('结果可能与相邻正文重复，请检查或编辑。', 'The result may repeat adjacent text; inspect or edit it.', '前後の本文と重複している可能性があります。確認して必要な箇所を編集してください。') : '' })
    } catch (cause) {
      update(piece.index, { busy: false, error: failureText(currentInterfaceLocale(), reasonOf(cause), { fallback: note('重新生成失败，请重试', 'Regeneration failed; try again', '再生成に失敗しました。再試行してください。') }) })
    }
    finally { rerollClients.current.delete(client) }
  }
  return <section className="inline-annotation-review" aria-label={text('批注修改对比', 'Annotation revision comparison', '注釈による変更の比較')}>
    <p>{text('红色为删除，绿色为新增。点击标色文字可编辑、重新生成或接受；全部确认后自动保存版本。', 'Red is removed, green is added. Select a change to edit, reroll or accept it; confirming all saves a version.', '赤は削除、緑は追加で、色の付いた箇所を選ぶと編集、再生成、採用ができます。すべて確定するとバージョンが自動保存されます。')}</p>
    <div className="inline-annotation-prose">{pieces.map((piece, position) => piece.kind === 'same' ? <span key={position}>{piece.text.slice(closingAfter(position - 1).length)}</span> : <span key={position} className="inline-annotation-change">
      <span role="button" tabIndex={0} className="inline-annotation-mark" aria-label={text(`查看修改 ${piece.index + 1}`, `Inspect change ${piece.index + 1}`, `変更${piece.index + 1}を確認`)} aria-expanded={activeChange === piece.index}
        onClick={() => toggle(piece.index)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(piece.index) } }}>
        {piece.before && <del>{wrapAllBut(piece.before, changes[piece.index]!.value ? 0 : 1)}</del>}{changes[piece.index]!.value && <ins>{wrapAllBut(changes[piece.index]!.value, 1)}</ins>}
      </span>
      {changes[piece.index]!.accepted && <Check size={13} aria-label={text('已接受', 'Accepted', '採用済み')} />}
      {activeChange === piece.index && <span className="inline-annotation-actions">
        {changes[piece.index]!.editing && <textarea aria-label={text(`编辑修改 ${piece.index + 1}`, `Edit change ${piece.index + 1}`, `変更${piece.index + 1}を編集`)} value={changes[piece.index]!.value} onChange={event => update(piece.index, { value: event.target.value, accepted: false, error: '' })} />}
        <Button variant="text" size="sm" disabled={committing || changes[piece.index]!.busy} onClick={() => update(piece.index, { editing: !changes[piece.index]!.editing, accepted: false })}>{text('编辑', 'Edit', '編集')}</Button>
        <Button variant="text" size="sm" disabled={committing || changes[piece.index]!.busy} onClick={() => void reroll(piece)}>{changes[piece.index]!.busy ? text('生成中…', 'Generating…', '生成中…') : text('重新生成', 'Reroll', '再生成')}</Button>
        <Button variant="secondary" size="sm" disabled={committing || changes[piece.index]!.busy || changes[piece.index]!.accepted} onClick={() => accept(piece.index)}>{changes[piece.index]!.accepted ? text('已接受', 'Accepted', '採用済み') : text('接受', 'Accept', '採用')}</Button>
        {changes[piece.index]!.error && <span role="alert">{changes[piece.index]!.error}</span>}
      </span>}{closingAfter(position)}
    </span>)}</div>
    <div className="inline-annotation-footer">{error && <p role="alert">{error}</p>}<Button variant="secondary" disabled={committing} onClick={onCancel}>{text('取消', 'Cancel', 'キャンセル')}</Button><Button variant="primary" disabled={committing || changes.some(item => item.busy)} onClick={acceptAll}>{committing ? text('保存中…', 'Saving…', '保存中…') : text('接受全部', 'Accept all', 'すべて採用')}</Button></div>
  </section>
}
