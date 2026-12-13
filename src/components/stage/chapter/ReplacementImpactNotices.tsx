import type { LocalizedText } from '../../../i18n/core'
import type { ReplacementImpact } from '../../../shared/chapter-reopen'
import { useLocaleStore } from '../../../stores/locale-store'
import { useWorkflowStore, workflowResourceKey } from '../../../stores/workflow-store'
import { sameProjectPathKey } from '../../../shared/project-session-context'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS } from '../../../shared/workflow-resource-claims'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { getChapterFinalizeScope } from '../../../services/workflows/workflow-utils'
import { planFinalizationRetry } from '../../../shared/finalization-step-error'
import { usePostProcessStatus } from '../../ui/use-post-process-status'
import LaterBlueprintSuggestions from './LaterBlueprintSuggestions'
import { useLaterBlueprintCheck } from './use-later-blueprint-check'
import { useReplacementImpacts } from './use-replacement-impacts'

function ranges(chapters: readonly number[]): string[] {
  const parts: string[] = []
  for (let start = 0; start < chapters.length;) {
    let end = start
    while (end + 1 < chapters.length && chapters[end + 1] === chapters[end]! + 1) end++
    parts.push(start === end ? String(chapters[start]) : `${chapters[start]}–${chapters[end]}`)
    start = end + 1
  }
  return parts
}

const chaptersText = (chapters: readonly number[], text: LocalizedText) => text(
  `第 ${ranges(chapters).join('、')} 章`,
  `${chapters.length === 1 ? 'Chapter' : 'Chapters'} ${ranges(chapters).join(', ')}`,
  `第${ranges(chapters).join('、')}章`,
)

const hasImpact = (impact: ReplacementImpact) => impact.laterChapters.length > 0 || impact.blueprintOnlyChapters.length > 0
  || impact.characters.length > 0 || impact.unmovedConfirmations.length > 0

export function ReplacementImpactSummary({ impact }: { impact: ReplacementImpact }) {
  const text = useLocaleStore(s => s.text)
  const { laterChapters: later, blueprintOnlyChapters: planned, characters, unmovedConfirmations: unmoved } = impact
  const chapterParts = [
    later.length > 0 && text(`${chaptersText(later, text)}写于这次修改之前`, `${chaptersText(later, text)} ${later.length === 1 ? 'was' : 'were'} written before this change`, `${chaptersText(later, text)}は変更前に執筆済み`),
    planned.length > 0 && text(`${chaptersText(planned, text)}只有蓝图`, `${chaptersText(planned, text)} ${planned.length === 1 ? 'only has a blueprint' : 'only have blueprints'}`, `${chaptersText(planned, text)}はブループリントのみ`),
  ].filter(Boolean)
  return (
    <>
      {chapterParts.length > 0 && (
        <p>{text(`${chapterParts.join('，')}，可能和新内容不符，不会自动修改。`, `${chapterParts.join('. ')}. ${later.length + planned.length === 1
          ? 'It may not match the new text and is not changed automatically.'
          : 'They may not match the new text and are not changed automatically.'}`,
          `${chapterParts.join('、')}のため、新しい本文と合わない可能性があります。自動では変更されません。`)}</p>
      )}
      {characters.length > 0 && (
        <p>{text(`${characters.join('、')}的当前状态来自后续章节，没有按新内容重算。`, `The current state of ${characters.join(', ')} comes from later chapters and was not recalculated from the new text.`, `${characters.join('、')}の現在の状態は後続の章に基づいており、新しい本文に合わせて再計算されていません。`)}</p>
      )}
      {unmoved.length > 0 && (
        <>
          <p>{text('这些线索确认的证据已不在新正文里，不再计入线索进度：', 'The evidence for these thread confirmations is no longer in the new text, so they no longer count toward thread progress:', '次の伏線は確認の根拠が新しい本文にないため、進捗に含めません。')}</p>
          {unmoved.map((confirmation, index) => (
            <p key={index}>{text(`「${confirmation.threadTitle}」：${confirmation.evidence}`, `“${confirmation.threadTitle}”: ${confirmation.evidence}`, `「${confirmation.threadTitle}」：${confirmation.evidence}`)}</p>
          ))}
        </>
      )}
    </>
  )
}

export function ReplacementImpactPreview({ impact }: { impact: ReplacementImpact | null }) {
  const text = useLocaleStore(s => s.text)
  if (!impact || !hasImpact(impact)) return null
  return (
    <Notice tone="warn" title={text('后面的内容不会跟着改', 'Later content is not changed', '後続の内容は自動では変わりません。')}>
      <ReplacementImpactSummary impact={impact} />
    </Notice>
  )
}

function OwnImpactNotice({ impact, projectKey, acknowledged, onAcknowledge }: { impact: ReplacementImpact; projectKey: string; acknowledged: boolean; onAcknowledge: () => void }) {
  const text = useLocaleStore(s => s.text)
  const check = useLaterBlueprintCheck(projectKey, impact.finalizationId!)
  const finalizeKeys = [workflowResourceKey('chapter', impact.chapterNumber), ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind))]
  const finalizing = useWorkflowStore(s => s.activeRuns.some(run => sameProjectPathKey(run.projectPath, projectKey) && finalizeKeys.every(key => run.resourceKeys?.includes(key))))
  const { status, loading: firstLoad, refreshing, steps } = usePostProcessStatus(getChapterFinalizeScope(impact.chapterNumber), finalizing)
  const loading = firstLoad || refreshing
  const { retired } = planFinalizationRetry(status?.steps ?? {})
  const postProcessing = finalizing || steps.some(({ key, presentation }) => presentation === 'pending' && !retired.has(key))
  const complete = status?.steps.chapter_notes?.ok === true && status.steps.character_cards?.ok === true
  const checkable = impact.laterChapters.length + impact.blueprintOnlyChapters.length > 0
  const firstLater = impact.laterChapters[0]
  const running = check.status.kind === 'running'
  const checkButton = checkable && (
    <Button variant="secondary" size="sm" disabled={loading || postProcessing || running} onClick={() => void check.run()}>
      {running ? text('正在检查…', 'Checking…', 'チェック中…') : text('检查后续蓝图', 'Check later blueprints', '後続のブループリントをチェック')}
    </Button>
  )
  const checkHint = !checkable || loading ? null : postProcessing
    ? <p>{text('定稿后处理做完后才能检查后续蓝图：新章的人物状态要先记进时间线。', 'You can check later blueprints once post-finalization steps finish, so the new chapter’s character states are in the timeline.', '新しい章の人物の状態をタイムラインに記録する必要があります。定稿後処理が完了すると、後続のブループリントをチェックできます。')}</p>
    : !complete && <p>{text('角色状态没更新完，建议可能不全。', 'Character states were not fully updated, so suggestions may be incomplete.', '人物の状態の更新が完了していないため、提案に漏れがある可能性があります。')}</p>
  return (
    <>
      {acknowledged
        ? checkable && <div className="stage-ch-suggest-bar">{checkButton}{checkHint}</div>
        : (
          <Notice
            tone="warn"
            title={text(`第 ${impact.chapterNumber} 章已修改`, `Chapter ${impact.chapterNumber} was changed`, `第${impact.chapterNumber}章を変更しました。`)}
            actions={(
              <>
                {checkButton}
                <Button variant="secondary" size="sm" onClick={onAcknowledge}>{text('知道了', 'Got it', '了解')}</Button>
                {firstLater !== undefined && (
                  <Button variant="text" size="sm" onClick={() => navigate({ kind: 'chapter', chapterNumber: firstLater })}>
                    {text(`打开第 ${firstLater} 章`, `Open chapter ${firstLater}`, `第${firstLater}章を開く`)}
                  </Button>
                )}
              </>
            )}
          >
            <ReplacementImpactSummary impact={impact} />
            {checkHint}
          </Notice>
        )}
      <LaterBlueprintSuggestions check={check} projectKey={projectKey} pendingOnly={acknowledged} />
    </>
  )
}

export default function ReplacementImpactNotices({ projectKey, chapterNumber, showOwn }: { projectKey: string; chapterNumber: number; showOwn: boolean }) {
  const text = useLocaleStore(s => s.text)
  const { impacts, seen, acknowledge } = useReplacementImpacts(projectKey)
  const own = showOwn ? impacts.find(impact => impact.chapterNumber === chapterNumber) : undefined
  const earlier = impacts.filter(impact => !seen.has(impact.finalizationId!)
    && (impact.laterChapters.includes(chapterNumber) || impact.blueprintOnlyChapters.includes(chapterNumber)))
  return (
    <>
      {own && <OwnImpactNotice impact={own} projectKey={projectKey} acknowledged={seen.has(own.finalizationId!)} onAcknowledge={() => acknowledge(own.finalizationId!)} />}
      {earlier.map(impact => {
        const planned = impact.blueprintOnlyChapters.includes(chapterNumber)
        return (
          <Notice
            key={impact.finalizationId}
            tone="info"
            title={planned
              ? text(`蓝图写于第 ${impact.chapterNumber} 章修改之前`, `Blueprint written before chapter ${impact.chapterNumber} was changed`, `第${impact.chapterNumber}章の変更前に作成したブループリント`)
              : text(`写于第 ${impact.chapterNumber} 章修改之前`, `Written before chapter ${impact.chapterNumber} was changed`, `第${impact.chapterNumber}章の変更前に執筆`)}
            actions={(
              <Button variant="text" size="sm" onClick={() => navigate({ kind: 'chapter', chapterNumber: impact.chapterNumber })}>
                {text(`打开第 ${impact.chapterNumber} 章`, `Open chapter ${impact.chapterNumber}`, `第${impact.chapterNumber}章を開く`)}
              </Button>
            )}
          >
            {planned
              ? text(`第 ${impact.chapterNumber} 章后来改过，这一章的蓝图可能和它不符，不会自动修改。`, `Chapter ${impact.chapterNumber} changed afterwards, so this chapter's blueprint may not match it. It is not changed automatically.`, `後から第${impact.chapterNumber}章が変わったため、この章のブループリントと合わない可能性があります。ブループリントは自動では変更されません。`)
              : text(`第 ${impact.chapterNumber} 章后来改过，这一章可能和它不符，不会自动修改。`, `Chapter ${impact.chapterNumber} changed afterwards, so this chapter may not match it. Nothing here is changed automatically.`, `後から第${impact.chapterNumber}章が変わったため、この章と合わない可能性があります。この章は自動では変更されません。`)}
          </Notice>
        )
      })}
    </>
  )
}
