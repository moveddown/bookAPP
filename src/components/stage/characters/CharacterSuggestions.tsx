import { useState } from 'react'
import { ChevronDown, ChevronUp, Eye } from 'lucide-react'
import type { LocalizedText } from '../../../i18n/core'
import type { PendingFinalizedCharacterProposalSummary } from '../../../shared/character-proposal'
import type { PendingFinalizedRelationCandidate } from '../../../shared/finalized-continuity'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { pluralEn } from '../../../shared/plural-en'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { CharacterProposalSelectionPanel } from '../../characters/CharacterProposalSelectionPanel'
import { usePendingCharacterProposals } from '../../characters/use-pending-character-proposals'
import { usePendingRelationCandidates } from '../../characters/use-pending-relation-candidates'
import { STATE_FIELD_LABELS, usePendingStateCandidates } from '../../characters/use-pending-state-candidates'
import { captureProjectSession } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'

type ImportSummary = Extract<PendingFinalizedCharacterProposalSummary, { importOperationId: string }>

function importTitle({ importPurpose, itemCount: count }: ImportSummary, text: LocalizedText): string {
  const characters = `${count} ${pluralEn(count, 'character')}`
  if (importPurpose === 'author-manuscript') return text(`从导入原稿反推的角色（${count} 位）`, `${characters} inferred from your manuscript`, `インポートした原稿から推定した人物（${count}人）`)
  if (importPurpose === 'reference') return text(`从参考小说反推的角色（${count} 位）`, `${characters} inferred from the reference novel`, `参考小説から推定した人物（${count}人）`)
  return text(`导入时反推的角色（${count} 位）`, `${characters} inferred during import`, `インポート時に推定した人物（${count}人）`)
}

function decisionLabels(summary: PendingFinalizedCharacterProposalSummary, text: LocalizedText) {
  if (summary.blueprintChapters) {
    const { from, to } = summary.blueprintChapters, count = summary.itemCount
    const chapters = from === to ? text(`第 ${from} 章`, `chapter ${from}`, `第${from}章`) : text(`第 ${from}–${to} 章`, `chapters ${from}–${to}`, `第${from}–${to}章`)
    return { kind: text('蓝图角色', 'Blueprint', 'ブループリントの人物'), title: text(`${chapters}蓝图的新角色（${count} 位）`, `${count} new ${pluralEn(count, 'character')} from the ${chapters} blueprint`, `${chapters}のブループリントに登場する新しい人物（${count}人）`),
      review: text('检查蓝图角色决策', 'Review blueprint character decision', 'ブループリントの人物案を確認') }
  }
  if (summary.importOperationId) return { kind: text('导入角色', 'Imported', 'インポートした人物'), title: importTitle(summary, text), review: text('检查导入角色决策', 'Review imported character decision', 'インポートした人物案を確認') }
  return { kind: text('定稿角色', 'Finalized', '定稿の人物'), title: summary.finalizationId, review: text('检查定稿角色决策', 'Review finalized character decision', '定稿の人物案を確認') }
}

function relationTitle({ sourceName, targetName, source }: PendingFinalizedRelationCandidate, text: LocalizedText): string {
  return `${sourceName} → ${targetName} · ${text(`第 ${source.chapterNumber} 章`, `Chapter ${source.chapterNumber}`, `第${source.chapterNumber}章`)}`
}

export default function CharacterSuggestions() {
  const project = useProjectStore(state => state.currentProject)
  const session = captureProjectSession(project)
  return session ? <SessionSuggestions key={`${session.projectId}:${session.leaseId}`} session={session} /> : null
}

function SessionSuggestions({ session }: { session: ProjectSessionContext }) {
  const text = useLocaleStore(state => state.text)
  const proposals = usePendingCharacterProposals(session)
  const states = usePendingStateCandidates(session)
  const relations = usePendingRelationCandidates(session)
  const [collapsed, setCollapsed] = useState(false)
  const count = proposals.summaries.length + states.summaries.length + relations.candidates.length
  const busy = proposals.busy || states.busy || relations.busy
  const failed = Boolean(proposals.error || states.error || relations.error)
  if (count === 0 && !failed) return null
  const reload = () => { void proposals.reload(); void states.reload(); void relations.reload() }

  return (
    <div className="cast-suggestions" role="region" aria-label={text('待处理的角色建议', 'Pending character suggestions', '人物に関する未処理の提案')}>
      <Notice
        tone={failed ? 'warn' : 'info'}
        title={count > 0 ? text(`${count} 项待处理的角色建议`, `${count} pending character ${pluralEn(count, 'suggestion')}`, `人物に関する未処理の提案：${count}件`) : text('角色建议读取失败', 'Could not read character suggestions', '人物に関する提案を読み込めませんでした。')}
        actions={count > 0 ? (
          <Button variant="text" size="sm" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
            {collapsed ? text('展开', 'Show', '展開') : text('收起', 'Hide', '折りたたむ')}
            {collapsed ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
          </Button>
        ) : <Button variant="secondary" size="sm" onClick={reload}>{text('重新读取', 'Read again', '再読み込み')}</Button>}
      >
        {count > 0
          ? text('来自定稿、导入和蓝图。接受前不会改动角色名单。', 'From finalized chapters, imports, and blueprints. Nothing changes in the cast until you accept.', '定稿、インポート、ブループリントからの提案です。採用するまで登場人物一覧は変わりません。')
          : text('定稿、导入和蓝图留下的角色建议这次没读出来，可以重新读取。', 'The suggestions from finalized chapters, imports, and blueprints could not be read this time. You can read them again.', '定稿、インポート、ブループリントからの人物案を読み込めませんでした。再読み込みできます。')}
      </Notice>
      {count > 0 && !collapsed && (
        <ul className="cast-suggestion-list">
          {!proposals.batch && proposals.summaries.map(summary => {
            const labels = decisionLabels(summary, text)
            return (
              <li key={summary.proposalBatchId} className="cast-suggestion" data-kind="decision">
                <span className="cast-suggestion-kind">{labels.kind}</span>
                <span className="cast-suggestion-text">{labels.title}</span>
                <Button variant="text" size="sm" disabled={busy} aria-label={`${labels.review}${text('：', ': ', '：')}${labels.title}`} onClick={() => { void proposals.read(summary) }}>
                  <Eye size={14} aria-hidden />{text('检查', 'Review', '確認')}
                </Button>
              </li>
            )
          })}
          {proposals.batch && proposals.choices && (
            <li className="cast-suggestion cast-suggestion-open" data-kind="decision">
              <CharacterProposalSelectionPanel batch={proposals.batch} choices={proposals.choices}
                onChange={proposals.setChoices} disabled={busy} />
              <div className="cast-suggestion-decide">
                <Button variant="text" size="sm" disabled={busy} onClick={() => { void proposals.decide('cancel') }}>{text('拒绝这些决策', 'Reject decisions', 'これらの案を拒否')}</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => { void proposals.decide('approve') }}>{text('接受这些决策', 'Accept decisions', 'これらの案を採用')}</Button>
              </div>
            </li>
          )}
          {!states.candidate && states.summaries.map(summary => {
            const title = `${summary.characterName} · ${text(...STATE_FIELD_LABELS[summary.field])}`
            return (
              <li key={summary.candidateKey} className="cast-suggestion" data-kind="state">
                <span className="cast-suggestion-kind">{text('状态建议', 'State', '状態の提案')}</span>
                <span className="cast-suggestion-text">{title}</span>
                <Button variant="text" size="sm" disabled={busy} aria-label={text(`检查定稿状态建议：${title}`, `Review finalized state suggestion: ${title}`, `定稿に基づく状態の提案を確認：${title}`)}
                  onClick={() => { void states.read(summary) }}>
                  <Eye size={14} aria-hidden />{text('检查', 'Review', '確認')}
                </Button>
              </li>
            )
          })}
          {states.candidate && (
            <li className="cast-suggestion cast-suggestion-open" data-kind="state">
              <div className="cast-suggestion-compare">
                <strong>{states.candidate.characterName} · {text(...STATE_FIELD_LABELS[states.candidate.field])}</strong>
                <span>{text('当前：', 'Current: ', '現在：')}{states.current || text('空', 'Empty', '空欄')}</span>
                <span>{text('建议：', 'Suggested: ', '提案：')}{states.candidate.value}</span>
              </div>
              <div className="cast-suggestion-decide">
                <Button variant="text" size="sm" disabled={busy} onClick={() => { void states.decide('decline') }}>{text('拒绝状态建议', 'Reject state suggestion', '状態の提案を拒否')}</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => { void states.decide('accept') }}>{text('接受状态建议', 'Accept state suggestion', '状態の提案を採用')}</Button>
              </div>
            </li>
          )}
          {!relations.open && relations.candidates.map(candidate => {
            const title = relationTitle(candidate, text)
            return (
              <li key={candidate.candidateKey} className="cast-suggestion" data-kind="relation">
                <span className="cast-suggestion-kind">{text('关系建议', 'Relationship', '関係の提案')}</span>
                <span className="cast-suggestion-text">{title}</span>
                <Button variant="text" size="sm" disabled={busy} aria-label={text(`检查定稿关系建议：${title}`, `Review finalized relationship suggestion: ${title}`, `定稿に基づく関係の提案を確認：${title}`)}
                  onClick={() => relations.review(candidate.candidateKey)}>
                  <Eye size={14} aria-hidden />{text('检查', 'Review', '確認')}
                </Button>
              </li>
            )
          })}
          {relations.open && (
            <li className="cast-suggestion cast-suggestion-open" data-kind="relation">
              <div className="cast-suggestion-compare">
                <strong>{relationTitle(relations.open, text)}</strong>
                <span>{text('你的设定：', 'Your setting: ', '作者の設定：')}{relations.open.authorRelations.join(text('、', ', ', '、'))}</span>
                <span>{text('正文里：', 'In the chapter: ', '本文：')}{relations.open.value}</span>
                <blockquote className="cast-suggestion-quote">{relations.open.evidence.text}</blockquote>
              </div>
              <div className="cast-suggestion-decide">
                <Button variant="text" size="sm" disabled={busy} onClick={relations.later}>{text('以后再说', 'Decide later', '後で決める')}</Button>
                <Button variant="text" size="sm" disabled={busy} onClick={() => { void relations.decide('decline') }}>{text('保留原设定', 'Keep my setting', '元の設定を残す')}</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => { void relations.decide('accept') }}>{text('采用', 'Adopt', '採用')}</Button>
              </div>
            </li>
          )}
        </ul>
      )}
      {count > 0 && failed && (
        <div role="alert" className="cast-suggestion cast-suggestion-error">
          <span className="cast-suggestion-text">{text('有一部分角色建议这次没读出来或没处理完，可以重新读取。', 'Some character suggestions could not be read or handled this time. You can read them again.', '人物に関する一部の提案で読み込みまたは処理が完了しませんでした。再読み込みできます。')}</span>
          <Button variant="text" size="sm" disabled={busy} onClick={reload}>{text('重新读取', 'Read again', '再読み込み')}</Button>
        </div>
      )}
    </div>
  )
}
