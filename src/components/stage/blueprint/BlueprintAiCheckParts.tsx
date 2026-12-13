import { Fragment } from 'react'
import { pluralEn } from '../../../shared/plural-en'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { PreflightExemptButtons } from '../write/PreflightFindingParts'
import { basisLine } from './basis-line'
import type { BlueprintAiCheck } from './use-blueprint-ai-check'

export function BlueprintAiFindings({ chapterNumber, ai }: { chapterNumber: number; ai: BlueprintAiCheck }) {
  const text = useLocaleStore(s => s.text)
  const findings = ai.chapterFindings(chapterNumber)
  const exempted = ai.exempted(chapterNumber)
  return (
    <>
      {findings.length > 0 && (
        <Notice tone="warn" title={text('AI 检查', 'AI check', 'AIチェック')}>
          <ul className="stage-bp-ai-list">
            {findings.map(finding => (
              <li key={finding.stableFactKey} className="stage-bp-ai-item">
                {finding.points.map((point, pointIndex) => (
                  <Fragment key={pointIndex}>
                    <p className="stage-bp-ai-issue">{point.issue}</p>
                    {pointIndex === 0 && <p>{text('依据：', 'Basis: ', '根拠：')}{finding.basis.map((node, index) => (
                      <Fragment key={node.eventId}>{index > 0 && text('；', '; ', '、')}{basisLine(node, text)}</Fragment>
                    ))}</p>}
                    <p>{text('建议：', 'Suggestion: ', '提案：')}{point.suggestion}</p>
                  </Fragment>
                ))}
                <div className="stage-bp-ai-actions">
                  <PreflightExemptButtons busy={ai.busy} onExempt={scope => void ai.exempt(finding, scope)} />
                </div>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {exempted && (
        <Notice
          tone="info"
          title={exempted.scope === 'book' ? text('已记下，全书不再提示。', 'Noted. No more reminders in this book.', '記録しました。この作品では以後表示しません。') : text('已记下，这一章不再提示。', 'Noted. No more reminders for this chapter.', '記録しました。この章では以後表示しません。')}
          actions={<Button variant="text" size="sm" disabled={ai.busy} onClick={() => void ai.undo()}>{text('撤销', 'Undo', '取り消す')}</Button>}
        />
      )}
    </>
  )
}

export function BlueprintAiSummary({ ai, onSelectChapter }: { ai: BlueprintAiCheck; onSelectChapter: (chapterNumber: number) => void }) {
  const text = useLocaleStore(s => s.text)
  const { status, checkedThroughChapter: through } = ai
  if (status.kind === 'changed') return <Notice tone="info" title={text('蓝图在检查时改过，这次结果不算数。再点一次“AI 检查”。', 'The blueprints changed during the check, so this result does not count. Choose AI check again.', 'チェック中にブループリントが変わったため、結果は無効です。もう一度「AIチェック」を選んでください。')} />
  if (status.kind === 'unreadable') return <Notice tone="warn" title={text('蓝图没有改动。这次结果没读出来，再点一次“AI 检查”。', 'Your blueprints are unchanged. This result could not be read. Choose AI check again.', 'ブループリントは元のままです。結果を読み取れなかったため、もう一度「AIチェック」を選んでください。')} />
  if (status.kind === 'failed') return <Notice tone="warn" title={status.message} />
  if (status.kind !== 'done' || through === null) return null
  const { quiet, droppedFindings: dropped } = ai
  if (quiet && dropped === 0) return <Notice tone="ok" title={text(`没发现和时间线矛盾的地方。检查到第 ${through} 章。`, `No conflicts with the timeline. Checked through chapter ${through}.`, `第${through}章までチェックしました。タイムラインとの矛盾は見つかりませんでした。`)} />
  if (quiet) return <Notice tone="warn" title={text(`蓝图没有改动。有 ${dropped} 条结论的依据不成立，没有显示，再点一次“AI 检查”。`, `Your blueprints are unchanged. ${dropped} ${pluralEn(dropped, 'finding')} cited an invalid basis and stayed hidden. Choose AI check again.`, `ブループリントは元のままです。根拠が無効な指摘${dropped}件は表示していないため、もう一度「AIチェック」を選んでください。`)} />
  const chapters = [...new Set(ai.findings.map(finding => finding.chapterNumber))]
  if (chapters.length === 0) return null
  return (
    <Notice
      tone="warn"
      title={text(`AI 检查到第 ${through} 章，这些章和时间线矛盾。`, `AI check reached chapter ${through}. These chapters conflict with the timeline.`, `第${through}章までAIチェックを行い、以下の章でタイムラインとの矛盾が見つかりました。`)}
      actions={chapters.map(chapter => (
        <Button key={chapter} variant="secondary" size="sm" onClick={() => onSelectChapter(chapter)}>{text(`第 ${chapter} 章`, `Chapter ${chapter}`, `第${chapter}章`)}</Button>
      ))}
    >
      {dropped > 0 && text(`另有 ${dropped} 条结论的依据不成立，没有显示。`, `${dropped} more ${pluralEn(dropped, 'finding')} cited an invalid basis and stayed hidden.`, `ほかに根拠が無効な指摘${dropped}件は表示していません。`)}
    </Notice>
  )
}
