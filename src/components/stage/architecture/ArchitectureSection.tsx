import { Copy, Ellipsis, Eye, EyeOff, PenLine, RotateCw, Sparkles, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { ARCH_STEP_NAMES, type ArchStepKey } from '../../../services/architecture-step-selection'
import { useLocaleStore } from '../../../stores/locale-store'
import { LegacyRosterRecoveryPanel } from '../../editor/LegacyRosterRecoveryPanel'
import type { ArchitectureOverview } from '../../editor/use-architecture-overview'
import { Button } from '../../ui/Button'
import { Menu, type MenuGroupSpec } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { badgeText, badgeTone, SECTION_NUMERALS, type SectionBadge } from './architecture-sections'

interface SectionProps {
  sectionKey: ArchStepKey
  overview: ArchitectureOverview
  badge: SectionBadge
  summary: string
  onEdit: () => void
  onGenerate: () => void
  onClear: () => void
  onOpenCast: () => void
  onReload: () => void
}

function CandidateNotice({ sectionKey, overview }: { sectionKey: 'worldbuilding' | 'synopsis'; overview: ArchitectureOverview }) {
  const text = useLocaleStore(s => s.text)
  const state = sectionKey === 'synopsis' ? overview.synopsis : overview.worldBuilding
  const editDraft = sectionKey === 'synopsis' && overview.planningRecovery !== null
  const restart = sectionKey === 'synopsis' ? overview.outlineRestartRange : null
  const filled = Boolean(overview.archStatus[sectionKey])
  let note = state.handle
    ? text('续写从停下的地方接着生成，不会改动已保存的部分。', 'Resuming continues from where it stopped and leaves saved content alone.', '中断した箇所から続きを生成します。保存済みの部分はそのまま残ります。')
    : text('无法确认这份候选的来源，只能查看或复制，然后重新生成。', 'The source of this candidate cannot be confirmed. View or copy it, then generate again.', '候補の出所を確認できません。内容を確認またはコピーしてから再生成してください。')
  if (restart) note = overview.outlineRestartNote ?? note
  const resume = () => editDraft
    ? overview.openRecoveryDraft()
    : void (sectionKey === 'synopsis' ? overview.handleResumeSynopsis() : overview.handleResumeWorldBuilding())
  return (
    <>
      <Notice
        tone="warn"
        title={filled
          ? text('上次生成在半途停下，正式内容保留不动。', 'The last run stopped partway. The saved content is unchanged.', '前回の生成は途中で止まりました。正式な内容は元のままです。')
          : text('上次生成在半途停下，还没有写入正式内容。', 'The last run stopped partway. Nothing was saved yet.', '前回の生成は途中で止まりました。正式な内容はまだ書き込まれていません。')}
        actions={(
          <>
            <Button variant="text" size="sm" onClick={() => state.setCandidateShown(shown => !shown)}>
              {state.candidateShown ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
              {state.candidateShown ? text('收起候选', 'Hide candidate', '候補を折りたたむ') : text('查看未完成候选', 'View candidate', '未完成の候補を見る')}
            </Button>
            <Button variant="text" size="sm" onClick={() => { void overview.copyCandidate(state.candidate) }}>
              <Copy size={14} aria-hidden />{text('复制', 'Copy', 'コピー')}
            </Button>
            {restart ? (
              <>
                <Button variant="text" size="sm" disabled={overview.loading} onClick={() => overview.openRecoveryDraft()}>
                  <PenLine size={14} aria-hidden />{text('查看恢复稿', 'View recovery draft', '復元稿を見る')}
                </Button>
                <Button variant="secondary" size="sm" disabled={overview.loading} onClick={overview.openOutlineRestart}>
                  <Sparkles size={14} aria-hidden />{text(`从第 ${restart.from} 章重新生成`, `Generate again from ch. ${restart.from}`, `第${restart.from}章から再生成`)}
                </Button>
              </>
            ) : (
              <Button variant="secondary" size="sm" disabled={state.busy || !state.handle || overview.loading} onClick={resume}>
                <RotateCw size={14} aria-hidden />
                {editDraft ? text('编辑恢复稿', 'Edit recovery draft', '復元稿を編集') : state.busy ? text('续写中…', 'Resuming…', '続きを生成中…') : text('断点续写', 'Resume', '中断した箇所から再開')}
              </Button>
            )}
          </>
        )}
      >
        {note}
      </Notice>
      {state.candidateShown && <pre className="arch-candidate" role="region" aria-label={text('未完成候选', 'Unfinished candidate', '未完成の候補')}>{state.candidate}</pre>}
    </>
  )
}

function OutlineNotice({ overview, onGenerate }: { overview: ArchitectureOverview; onGenerate: () => void }) {
  const text = useLocaleStore(s => s.text)
  const { progress, recoveryFailed, busy, candidate, handle } = overview.synopsis
  if (!overview.archStatus.synopsis || candidate) return null
  if (progress.kind === 'interrupted') {
    return (
      <Notice tone="warn" title={text('上次生成被输出长度打断，已完成的部分已保存。', 'The last run hit the output limit. The finished part is saved.', '前回の生成は出力上限で止まりました。完成した部分は保存済みです。')}
        actions={(
          <Button variant="secondary" size="sm" disabled={busy || !handle || overview.loading} onClick={() => { void overview.handleResumeSynopsis() }}>
            <RotateCw size={14} aria-hidden />{busy ? text('续写中…', 'Resuming…', '続きを生成中…') : text('断点续写大纲', 'Continue outline', 'アウトラインの続きを生成')}
          </Button>
        )} />
    )
  }
  if (progress.kind === 'partial') {
    const { coveredTo, total } = progress
    return (
      <Notice tone="warn"
        title={text(`上次生成到第 ${coveredTo} 章停下了，第 ${coveredTo + 1}–${total} 章还没有大纲。`, `Generation stopped at chapter ${coveredTo}; chapters ${coveredTo + 1}–${total} have no outline yet.`, `前回は第${coveredTo}章で止まりました。第${coveredTo + 1}–${total}章のアウトラインがありません。`)}
        actions={(
          <Button variant="secondary" size="sm" disabled={busy || overview.loading} onClick={() => { void overview.handleContinueOutlineBatch() }}>
            <Sparkles size={14} aria-hidden />{text(`续写第 ${coveredTo + 1} 章起`, `Continue from ch. ${coveredTo + 1}`, `第${coveredTo + 1}章から続きを生成`)}
          </Button>
        )}>
        {text(`已生成的 ${coveredTo} 章保留不动，续写只追加缺少的章节。`, `${coveredTo === 1 ? 'Chapter 1 stays as it is' : `Chapters 1–${coveredTo} stay as they are`}; only missing chapters are added.`, `生成済みの${coveredTo}章分はそのまま残し、不足している章だけを追加します。`)}
      </Notice>
    )
  }
  if (recoveryFailed) {
    return (
      <Notice tone="warn" title={text('大纲里的分批说明和正文对不上，续写用不了。', 'The outline’s batch notes no longer match its text, so Continue is unavailable.', 'アウトラインの分割生成メモが本文と一致しないため、続きを生成できません。')}
        actions={<Button variant="secondary" size="sm" onClick={onGenerate}><Sparkles size={14} aria-hidden />{text('选章节范围生成…', 'Choose chapters…', '章の範囲を選んで生成…')}</Button>}>
        {text('点「选章节范围生成…」，从最后一章起选，就能接着写（最后一章会重写）。章号有缺、重复或顺序不对时先在大纲里改好，有章只有标题时先补上内容。', 'Use Choose chapters… and start from the last chapter to continue (that chapter is rewritten). First fix missing, repeated or out-of-order chapter numbers in the outline, and fill in any chapter that has only a title.', '「章の範囲を選んで生成…」で最後の章から選ぶと続けられます（最後の章は書き直されます）。先に、章番号の欠け・重複・順序の乱れはアウトラインで直し、見出しだけの章には内容を書き足してください。')}
      </Notice>
    )
  }
  return null
}

function RosterNotice({ overview }: { overview: ArchitectureOverview }) {
  const text = useLocaleStore(s => s.text)
  const { presentation, canRepair, repairing, repair } = overview.roster
  const attention = presentation && presentation.kind !== 'ready' && presentation.kind !== 'empty'
  return (
    <>
      {attention && (
        <Notice
          tone={presentation.kind === 'failed_with_data_preserved' || presentation.kind === 'inconsistent' ? 'danger' : 'warn'}
          title={presentation.label}
          actions={canRepair && presentation.actionLabel ? (
            <Button variant="secondary" size="sm" disabled={repairing} title={presentation.actionTitle} onClick={() => { void repair() }}>
              {repairing ? text('处理中…', 'Working…', '処理中…') : presentation.actionLabel}
            </Button>
          ) : undefined}
        >
          {presentation.description}
        </Notice>
      )}
      {!overview.loading && <div className="arch-legacy-roster"><LegacyRosterRecoveryPanel onRecover={repair} busy={repairing} /></div>}
    </>
  )
}

export default function ArchitectureSection({ sectionKey, overview, badge, summary, onEdit, onGenerate, onClear, onOpenCast, onReload }: SectionProps) {
  const text = useLocaleStore(s => s.text)
  const filled = Boolean(overview.archStatus[sectionKey])
  const cast = sectionKey === 'characters'
  const name = text(...ARCH_STEP_NAMES[sectionKey])

  const groups: MenuGroupSpec[] = [
    { id: 'section', items: [
      { id: 'reload', label: text('重新读取', 'Reload', '再読み込み'), onSelect: onReload },
      { id: 'generate', label: filled ? text('AI 重新生成此节…', 'Regenerate with AI…', 'AIでこの項目を再生成…') : text('AI 生成此节…', 'Generate with AI…', 'AIでこの項目を生成…'), onSelect: onGenerate },
      ...(cast ? [{ id: 'projection', label: text('查看角色名单全文', 'View cast as text', '登場人物一覧の全文を見る'), onSelect: onEdit }] : []),
    ] },
    ...(!cast && filled ? [{ id: 'danger', label: text('危险', 'Danger', '危険な操作'), tone: 'danger' as const, items: [
      { id: 'clear', label: text('清空此节…', 'Clear this section…', 'この項目を消去…'), onSelect: onClear },
    ] }] : []),
  ]

  let actions: ReactNode
  if (cast) {
    actions = <Button variant="text" size="sm" onClick={onOpenCast}><Users size={14} aria-hidden />{text('打开角色名单', 'Open cast', '登場人物一覧を開く')}</Button>
  } else if (filled) {
    actions = <Button variant="text" size="sm" onClick={onEdit}><PenLine size={14} aria-hidden />{text('编辑', 'Edit', '編集')}</Button>
  } else {
    actions = (
      <>
        <Button variant="text" size="sm" onClick={onEdit}><PenLine size={14} aria-hidden />{text('自己写', 'Write it', '自分で書く')}</Button>
        <Button variant="secondary" size="sm" onClick={onGenerate}><Sparkles size={14} aria-hidden />{text('AI 生成此节', 'Generate', 'AIでこの項目を生成')}</Button>
      </>
    )
  }

  return (
    <section className="arch-section" data-section={sectionKey} data-state={badge.kind} aria-labelledby={`arch-${sectionKey}`}>
      <div className="arch-section-head">
        <span className="arch-section-num" aria-hidden>{SECTION_NUMERALS[sectionKey]}</span>
        <div className="arch-section-heading">
          <div className="arch-section-titleline">
            <h2 className="arch-section-title" id={`arch-${sectionKey}`}>{name}</h2>
            <span className="arch-badge" data-tone={badgeTone(badge)}>{badgeText(badge, text)}</span>
          </div>
          <p className="arch-section-summary">{summary}</p>
        </div>
        <div className="arch-section-actions">
          {actions}
          <Menu label={text(`「${name}」的更多操作`, `More for ${name}`, `「${name}」のその他の操作`)} icon={<Ellipsis size={16} aria-hidden />} groups={groups} align="end" />
        </div>
      </div>
      {(sectionKey === 'worldbuilding' || sectionKey === 'synopsis') && (sectionKey === 'synopsis' ? overview.synopsis.candidate : overview.worldBuilding.candidate) && (
        <div className="arch-section-notes"><CandidateNotice sectionKey={sectionKey} overview={overview} /></div>
      )}
      {sectionKey === 'synopsis' && <div className="arch-section-notes arch-notes-collapsible"><OutlineNotice overview={overview} onGenerate={onGenerate} /></div>}
      {cast && <div className="arch-section-notes arch-notes-collapsible"><RosterNotice overview={overview} /></div>}
    </section>
  )
}
