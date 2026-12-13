import { useState } from 'react'
import { Plus, RotateCcw } from 'lucide-react'
import type { useReviewChecklist, EditableReviewItem } from '../../editor/review-checklist'
import { includedCount, itemFinding, normalizeSeverity, severityCopy, shownFindingStatus } from '../../editor/review-checklist'
import { pluralEn } from '../../../shared/plural-en'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { Notice } from '../../ui/Notice'
import { Sheet } from '../../ui/Sheet'
import { StatGrid } from '../../ui/StatGrid'

type Checklist = ReturnType<typeof useReviewChecklist>

function FindingStatus({ item, checklist }: { item: EditableReviewItem; checklist: Checklist }) {
  const text = useLocaleStore(s => s.text)
  const status = shownFindingStatus(item, itemFinding(item, checklist.cycle))
  const label = status === 'resolved' ? text('复验：已解决', 'Recheck: resolved', '再検証：解決済み')
    : status === 'unresolved' ? text('复验：未解决', 'Recheck: unresolved', '再検証：未解決')
      : status === 'unknown' ? text('复验：待核实', 'Recheck: unknown', '再検証：要確認')
        : status === 'author-waived' ? text('作者选择不修改', 'Author chose not to revise', '作者が修正しないと選択')
          : status === 'unverified' ? text('复验：未验证', 'Recheck: unverified', '再検証：未検証')
            : null
  return label ? <span className="stage-ch-issue-status" data-status={status}>{label}</span> : null
}

function IssueCard({ item, checklist, onEdit }: {
  item: EditableReviewItem
  checklist: Checklist
  onEdit: (patch: Partial<EditableReviewItem>) => void
}) {
  const text = useLocaleStore(s => s.text)
  const [editing, setEditing] = useState(item.origin === 'author')
  const copy = severityCopy(item.severity, text)
  const isPass = item.severity === 'pass'
  const readOnly = isPass || checklist.cycle?.restoredHistory === true
  const showFields = editing && !readOnly
  const finding = itemFinding(item, checklist.cycle)
  const canWaive = item.origin === 'ai' && Boolean(item.findingId ?? finding?.findingId) && finding?.status !== 'resolved'
  const tag = `${copy.label} · ${item.category}`
  const body = (
    <span className="stage-ch-issue-body">
      <span className="stage-ch-issue-tag" data-severity={item.severity}>{tag}</span>
      {!showFields && <span className="stage-ch-issue-text">{item.description || text('（未填写）', '(empty)', '（未記入）')}</span>}
      {!showFields && item.quote && <q className="stage-ch-issue-quote">{item.quote}</q>}
      {item.sourceChapter && <span className="stage-ch-issue-meta">{text(`来源：第${item.sourceChapter}章`, `Source: Chapter ${item.sourceChapter}`, `出典：第${item.sourceChapter}章`)}</span>}
      <FindingStatus item={item} checklist={checklist} />
    </span>
  )
  return (
    <div className="stage-ch-issue" data-on={!readOnly && item.decision === 'apply'} data-severity={item.severity}>
      {isPass || readOnly && !checklist.confirmed
        ? <div className="stage-ch-issue-pass">{body}</div>
        : <Check checked={item.decision === 'apply'} disabled={readOnly} onChange={checked => onEdit({ decision: checked ? 'apply' : 'ignore' })} label={body} />}
      {showFields && (
        <div className="stage-ch-issue-fields">
          <div className="stage-ch-issue-row">
            <input className="pi-input" aria-label={text('问题分类', 'Issue category', '問題の分類')} value={item.category} onChange={event => onEdit({ category: event.target.value })} />
            <select
              className="pi-input"
              aria-label={text('严重程度', 'Severity', '深刻度')}
              value={item.severity}
              onChange={event => {
                const severity = normalizeSeverity(event.target.value)
                onEdit({ severity, ...(severity === 'unknown' ? { decision: 'ignore' } : {}) })
              }}
            >
              <option value="error">{text('严重问题', 'Critical issue', '重大な問題')}</option>
              <option value="warning">{text('改进建议', 'Improvement', '改善案')}</option>
              <option value="unknown">{text('待核实', 'Needs verification', '要確認')}</option>
            </select>
          </div>
          <textarea
            className="pi-input stage-ch-textarea"
            aria-label={text('审稿问题', 'Review issue', 'レビューの指摘')}
            aria-invalid={item.origin === 'author' && !item.description.trim() || undefined}
            rows={3}
            value={item.description}
            placeholder={item.origin === 'author' ? text('写下要在这次修稿里解决的问题', 'Describe what this revision should fix', '今回の改稿で解決したい問題を記入してください。') : undefined}
            onChange={event => onEdit({ description: event.target.value })}
          />
          <input
            className="pi-input"
            aria-label={text('相关原文（可选）', 'Related text (optional)', '関連する原文（任意）')}
            placeholder={text('相关原文（可选）', 'Related text (optional)', '関連する原文（任意）')}
            value={item.quote ?? ''}
            onChange={event => onEdit({ quote: event.target.value })}
          />
        </div>
      )}
      {!readOnly && (
        <div className="stage-ch-issue-actions">
          <span className="stage-ch-issue-hint">{copy.actionLabel}</span>
          {item.origin === 'ai' && (
            <Button variant="text" size="sm" onClick={() => setEditing(value => !value)}>{editing ? text('收起', 'Done', '折りたたむ') : text('编辑', 'Edit', '編集')}</Button>
          )}
          {canWaive && (
            <Button variant="text" size="sm" onClick={() => onEdit({ decision: item.decision === 'waive' ? 'ignore' : 'waive' })}>
              {item.decision === 'waive' ? text('重新选择', 'Choose again', '選び直す') : text('不修改此项', 'Do not revise this item', 'この項目は修正しない')}
            </Button>
          )}
          {item.origin === 'author' && (
            <Button variant="text" size="sm" onClick={() => checklist.removeItem(item.id)}>{text('移除', 'Remove', '削除')}</Button>
          )}
        </div>
      )}
    </div>
  )
}

export default function ReviewSheet({ checklist, subtitle, reportText, onClose }: {
  checklist: Checklist
  subtitle: string
  reportText: string
  onClose: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const { items, cycle } = checklist
  const readOnly = cycle?.restoredHistory === true
  const actionable = items.filter(item => item.severity !== 'pass')
  const passed = items.length - actionable.length
  const count = (severity: EditableReviewItem['severity']) => items.filter(item => item.severity === severity).length
  const edit = (item: EditableReviewItem, patch: Partial<EditableReviewItem>) => {
    checklist.updateItem(item.id, patch)
    checklist.setEditingChecklist(true)
  }

  return (
    <Sheet
      open
      title={text('审稿报告', 'Review report', 'レビューレポート')}
      subtitle={subtitle}
      closeLabel={text('关闭审稿报告', 'Close review report', 'レビューレポートを閉じる')}
      onClose={onClose}
      footer={readOnly ? undefined : (
        <div className="stage-ch-sheet-foot">
          <span>{text('勾选的意见会用于修稿', 'Checked notes are used for the revision', '選択した指摘を改稿に使います。')}</span>
          <span className="stage-ch-sheet-count">{includedCount(items)} / {actionable.length}</span>
        </div>
      )}
    >
      <StatGrid
        label={text('审稿统计', 'Review summary', 'レビューの集計')}
        items={[
          { id: 'error', label: text('严重', 'Critical', '重大'), value: count('error') },
          { id: 'warning', label: text('建议', 'Suggestions', '提案'), value: count('warning') },
          { id: 'unknown', label: text('待核实', 'To verify', '要確認'), value: count('unknown') },
        ]}
      />
      {checklist.summary && <p className="stage-ch-sheet-summary">{checklist.summary}</p>}
      {checklist.goalReview && (
        <p className="stage-ch-sheet-note">
          {checklist.goalReview.coverage === 'complete'
            ? text('本章目标已逐项检查；覆盖完整不代表全部完成。', 'Chapter goals checked individually; full coverage does not mean all goals are completed.', 'この章の目標を一つずつ確認しました。すべての目標を達成したかは各項目で確認してください。')
            : checklist.goalReview.coverage === 'not_configured'
              ? text('本章未配置可检查的目标，未进行目标验收。', 'No chapter goals are configured; goal acceptance was not performed.', 'この章には確認できる目標が設定されていないため、達成状況は確認していません。')
              : text('本章目标检查不完整，尚有待核实项。', 'Chapter goal review is incomplete and needs verification.', 'この章の目標のチェックは未完了で、確認が必要な項目が残っています。')}
        </p>
      )}
      {cycle?.revisionStatus === 'merge-committed' && cycle.recheckDisposition === 'required' && !cycle.restoredHistory && (
        <Notice
          tone="warn"
          title={text('合并后复验还没完成', 'The post-merge recheck is incomplete', 'マージ後の再検証は未完了です。')}
          actions={(
            <Button variant="secondary" size="sm" disabled={checklist.rechecking} onClick={() => void checklist.retryRequiredRecheck()}>
              <RotateCcw size={13} aria-hidden />{checklist.rechecking ? text('正在复验…', 'Rechecking…', '再検証中…') : text('重试合并后复验', 'Retry post-merge recheck', 'マージ後の再検証を再試行')}
            </Button>
          )}
        >
          {text('合并已保存。复验会检查这些意见是否已经解决，结果写回这份报告。', 'The merge is saved. The recheck verifies whether these notes were resolved and writes the result back to this report.', 'マージ結果は保存済みです。再検証では指摘が解決したかを確認し、結果をこのレポートに記録します。')}
        </Notice>
      )}
      {checklist.recheckMessage && (
        <p role={checklist.recheckMessage.kind === 'error' ? 'alert' : 'status'} className="stage-ch-sheet-message" data-tone={checklist.recheckMessage.kind}>
          {checklist.recheckMessage.text}
        </p>
      )}
      {actionable.length === 0 && (
        <p className="stage-ch-sheet-note">
          {!checklist.reportRead
            ? readOnly
              ? text('这份报告读不出逐条意见。展开下方「查看原始 AI 审稿文本」自己看。', 'No individual notes could be read from this report. Open “View original AI review text” below to read it.', 'レポートから個別の指摘を読み取れませんでした。「AIレビューの原文を見る」を開いて確認してください。')
              : text('这份报告读不出逐条意见。展开下方「查看原始 AI 审稿文本」自己看，要改的用「添加我的意见」记下。', 'No individual notes could be read from this report. Open “View original AI review text” below to read it, and use “Add my note” for anything to change.', 'レポートから個別の指摘を読み取れませんでした。「AIレビューの原文を見る」で確認し、直したい点を「自分の指摘を追加」で記録してください。')
            : checklist.goalReview && checklist.goalReview.coverage !== 'complete'
              ? text('暂无已确认的检查结果', 'No confirmed review results yet', '確認済みのチェック結果はまだありません。')
              : text('审稿通过，未发现问题', 'Review passed. No issues found.', 'レビューに合格しました。問題は見つかりませんでした。')}
        </p>
      )}
      <div className="stage-ch-issues">
        {actionable.map(item => <IssueCard key={item.id} item={item} checklist={checklist} onEdit={patch => edit(item, patch)} />)}
      </div>
      {!readOnly && <Button variant="text" size="sm" className="stage-ch-add" onClick={() => { checklist.addAuthorItem(); checklist.setEditingChecklist(true) }}>
        <Plus size={14} aria-hidden />{text('添加我的意见', 'Add my note', '自分の指摘を追加')}
      </Button>}
      {readOnly ? checklist.authorGuidance && (
        <p className="stage-ch-sheet-note">{text('总体修稿指导：', 'Overall revision guidance: ', '全体の改稿方針：')}{checklist.authorGuidance}</p>
      ) : <details className="stage-write-more stage-ch-guidance" open={Boolean(checklist.authorGuidance) || undefined}>
        <summary>{text('总体修稿指导', 'Overall revision guidance', '全体の改稿方針')}<small>{text('可选', 'Optional', '任意')}</small></summary>
        <textarea
          className="pi-input stage-ch-textarea"
          aria-label={text('总体修稿指导', 'Overall revision guidance', '全体の改稿方針')}
          rows={3}
          value={checklist.authorGuidance}
          placeholder={text('例如：优先修复角色动机的前后不一致，保持本章克制的节奏。', 'For example: fix the inconsistent motivation first and keep this chapter’s restrained pace.', '例：人物の動機の食い違いを優先して直し、この章の落ち着いたテンポを保ってください。')}
          onChange={event => { checklist.setAuthorGuidance(event.target.value); checklist.setEditingChecklist(true) }}
        />
      </details>}
      {checklist.confirmed && !checklist.editingChecklist && (
        <p className="stage-ch-sheet-note" role="status">{text('清单已确认，保存为新的不可变快照；原始 AI 审稿没有被修改。', 'The checklist is confirmed as a new immutable snapshot; the original AI review is unchanged.', '確定したリストを編集できない新しい記録として保存しました。AIレビューの原文はそのままです。')}</p>
      )}
      {checklist.checklistError && <p role="alert" className="stage-ch-sheet-message" data-tone="error">{checklist.checklistError}</p>}
      {passed > 0 && (
        <details className="stage-ch-passed">
          <summary>{text(`检查通过 ${passed} 项`, `${passed} ${pluralEn(passed, 'check')} passed`, `チェック合格 ${passed}件`)}</summary>
          {items.filter(item => item.severity === 'pass').map(item => <IssueCard key={item.id} item={item} checklist={checklist} onEdit={patch => edit(item, patch)} />)}
        </details>
      )}
      <details className="stage-ch-passed">
        <summary>{text('标记说明', 'What the marks mean', 'マークの説明')}</summary>
        <ul className="stage-ch-legend">
          {(['error', 'warning', 'unknown', 'pass'] as const).map(severity => {
            const copy = severityCopy(severity, text)
            return <li key={severity} data-severity={severity}><b>{copy.label}</b>{copy.actionLabel}</li>
          })}
        </ul>
      </details>
      <details className="stage-ch-passed">
        <summary>{checklist.confirmed ? text('查看此确认记录原文', 'View this confirmation record', 'この確認記録の原文を見る') : text('查看原始 AI 审稿文本', 'View original AI review text', 'AIレビューの原文を見る')}</summary>
        <pre className="stage-ch-raw">{reportText}</pre>
      </details>
    </Sheet>
  )
}
