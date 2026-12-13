import type { LocalizedText } from '../../../i18n/core'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronRight, CircleCheck, CircleDashed, CircleMinus, CircleX, Pause, Play } from 'lucide-react'
import { failureText } from '../../../i18n/app-errors'
import { formatPromptBudgetFailure, PROMPT_BUDGET_FAILURE_CODE } from '../../../services/generation/prompt-budget-failure'
import { copyLocale, errorLocaleForRun, localize } from '../../../i18n/core'
import { pluralEn } from '../../../shared/plural-en'
import { runStepName } from '../../../shared/run-step-names'
import { useLLMStore } from '../../../stores/llm-store'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowReasoningStore } from '../../../stores/workflow-reasoning-store'
import { useWorkflowStore, type WorkflowRun, type WorkflowStep } from '../../../stores/workflow-store'
import { runProgress, stepWait, type StepWait } from '../../../stores/navigation/stage-progress'
import { CharacterProposalSelectionPanel } from '../../characters/CharacterProposalSelectionPanel'
import { isCurrentSessionRun, openArchitectureFor, openNovelConfigurationFor, runFailure, useResumePlotOutline } from '../../run/run-failure'
import { ACTIVE_RUN_STATUSES, splitThinking } from '../../run/run-output'
import { useNow } from '../../run/use-now'
import { useReviewWaitLines, type WaitLine } from '../../run/use-review-wait'
import { useWorkflowConfirmation, type WorkflowConfirmation } from '../../run/use-workflow-confirmation'
import { Button } from '../../ui/Button'
import MarkdownContent from '../../ui/MarkdownContent'
import { Notice } from '../../ui/Notice'
import { ProgressRing } from '../ProgressRing'
import { ImportSuggestions } from './ImportSuggestions'
import { clockTime, durationText, stepDuration } from './run-format'

const STATUS_TEXT: Record<WorkflowRun['status'], [string, string, string]> = {
  idle: ['未开始', 'Not started', '未着手'],
  running: ['运行中', 'Running', '実行中'],
  waiting: ['等你确认', 'Needs you', '確認待ち'],
  paused: ['已暂停', 'Paused', '一時停止中'],
  cancelling: ['正在取消，等当前操作退出', 'Cancelling; waiting for the current operation', 'キャンセル中、現在の操作の終了待ち'],
  completed: ['已完成', 'Complete', '完了'],
  failed: ['失败', 'Failed', '失敗'],
  cancelled: ['已取消', 'Cancelled', 'キャンセル済み'],
}

function runMeta(run: WorkflowRun, model: string | undefined, text: LocalizedText, locale: Parameters<typeof clockTime>[1]): string {
  const started = text(`${clockTime(run.createdAt, locale)} 开始`, `Started ${clockTime(run.createdAt, locale)}`, `${clockTime(run.createdAt, locale)}開始`)
  const percent = `${Math.round(runProgress(run) * 100)}%`
  const status = run.status === 'running' && run.pauseRequested ? text('本章写完后暂停', 'Pausing after this chapter', 'この章の執筆後に一時停止')
    : run.status === 'running' || run.status === 'waiting' ? percent
      : text(...STATUS_TEXT[run.status])
  return [started, model, status].filter(Boolean).join(' · ')
}

export function RunCard({ run, caption, focused, primary = false }: { run: WorkflowRun; caption?: string; focused?: boolean; primary?: boolean }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)
  const live = ACTIVE_RUN_STATUSES.has(run.status)
  const confirmation = useWorkflowConfirmation(run)
  const batch = run.type === 'batch_generate'
  const model = useLLMStore(s => s.models.find(candidate => candidate.id === run.generationModelId)?.name)

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])

  const store = useWorkflowStore.getState
  return (
    <article ref={ref} className="run-card" data-state={run.status} aria-labelledby={titleId}>
      <header className="run-card-head">
        <div className="run-card-heading">
          {caption && <p className="run-card-kicker">{caption}</p>}
          <div className="run-card-titleline">
            {confirmation && <span className="run-badge" data-tone="accent">{text('等你确认', 'Needs you', '確認待ち')}</span>}
            <h3 id={titleId} className="run-card-title">{run.title}</h3>
          </div>
          <p className="run-card-meta">{runMeta(run, model, text, locale)}</p>
        </div>
        {live && (
          <div className="run-card-actions">
            {batch && run.status === 'running' && !run.pauseRequested && (
              <Button variant="icon" size="sm" aria-label={text('暂停批量创作', 'Pause batch writing', '一括執筆を一時停止')}
                title={text('写完当前这一章后暂停', 'Pause after the current chapter', 'この章を書き終えたら一時停止')} onClick={() => store().pauseWorkflow(run.id)}>
                <Pause size={14} aria-hidden />
              </Button>
            )}
            {batch && run.status === 'paused' && (
              <Button variant="icon" size="sm" aria-label={text('继续批量创作', 'Resume batch writing', '一括執筆を再開')} onClick={() => store().resumeWorkflow(run.id)}>
                <Play size={14} aria-hidden />
              </Button>
            )}
            {run.status !== 'cancelling' && (
              <Button variant="text" size="sm" aria-label={text(`取消「${run.title}」`, `Cancel “${run.title}”`, `「${run.title}」をキャンセル`)} onClick={() => store().cancelWorkflow(run.id)}>
                {text('取消', 'Cancel', 'キャンセル')}
              </Button>
            )}
          </div>
        )}
      </header>
      {confirmation && <RunConfirmation confirmation={confirmation} primary={primary} text={text} />}
      <RunDetails run={run} primary={primary} />
    </article>
  )
}

export function RunDetails({ run, primary = true }: { run: WorkflowRun; primary?: boolean }) {
  const text = useLocaleStore(s => s.text)
  return (
    <>
      <RunSteps run={run} live={ACTIVE_RUN_STATUSES.has(run.status)} text={text} />
      {run.type === 'novel_import' && run.status === 'completed' && <ImportSuggestions run={run} />}
      {run.status === 'failed' && <RunFailureNotice run={run} primary={primary} />}
    </>
  )
}

function RunConfirmation({ confirmation, primary, text }: { confirmation: WorkflowConfirmation; primary: boolean; text: LocalizedText }) {
  const { proposal, blocked, ready, nextStepName } = confirmation
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  return (
    <section className="run-confirm" aria-label={text('需要你确认', 'Needs your confirmation', '確認が必要です')}>
      {proposal && (
        <>
          <p className="run-confirm-summary">{text(`${proposal.batch.items.length} 个角色候选`, `${proposal.batch.items.length} character ${pluralEn(proposal.batch.items.length, 'candidate')}`, `人物の候補${proposal.batch.items.length}人`)}</p>
          <div className="run-proposals">
            <CharacterProposalSelectionPanel batch={proposal.batch} choices={proposal.choices}
              disabled={!ready} onChange={proposal.onChange} />
          </div>
        </>
      )}
      {blocked && <p className="run-note" role="status">{blocked}</p>}
      <p className="run-confirm-next">{text('下一步：', 'Next: ', '次のステップ：')}{runStepName(interfaceLocale, nextStepName)}</p>
      <Button variant={primary ? 'primary' : 'secondary'} className="run-confirm-button" disabled={!ready} onClick={confirmation.confirm}>
        {confirmation.confirmLabel}
      </Button>
    </section>
  )
}

function RunSteps({ run, live, text }: { run: WorkflowRun; live: boolean; text: LocalizedText }) {
  const reasoning = useWorkflowReasoningStore(s => live ? s.entries[run.id]?.text ?? '' : '')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  return (
    <ol className="run-steps" aria-label={text('步骤', 'Steps', 'ステップ')}>
      {run.steps.map((step, index) => {
        const current = live && index === run.currentStepIndex
        const openByDefault = current && step.status === 'running'
        return (
          <RunStep
            key={step.id}
            step={step}
            runStatus={run.status}
            runLocale={run.uiLocale}
            live={live && step.status === 'running'}
            reasoning={current ? reasoning : ''}
            open={open[step.id] ?? openByDefault}
            onToggle={() => setOpen(previous => ({ ...previous, [step.id]: !(previous[step.id] ?? openByDefault) }))}
            text={text}
          />
        )
      })}
    </ol>
  )
}

function StepIcon({ step }: { step: WorkflowStep }) {
  switch (step.status) {
    case 'completed': return <CircleCheck className="run-step-icon" data-tone="ok" size={16} aria-hidden />
    case 'failed': return <CircleX className="run-step-icon" data-tone="danger" size={16} aria-hidden />
    case 'cancelled': return <CircleMinus className="run-step-icon" data-tone="todo" size={16} aria-hidden />
    case 'running': return <ProgressRing className="run-step-icon" size={16} stroke={2} ratio={Math.max(0.08, (step.progress ?? 0) / 100)} />
    default: return <CircleDashed className="run-step-icon" data-tone="todo" size={16} aria-hidden />
  }
}

function stepMeta(step: WorkflowStep, text: LocalizedText): string {
  if (step.status === 'completed') return stepDuration(step.startedAt, step.completedAt, text)
  if (step.status === 'skipped') return text('已跳过', 'Skipped', 'スキップ済み')
  if (step.status === 'failed') return text('失败', 'Failed', '失敗')
  if (step.status === 'cancelled') return text('已取消', 'Cancelled', 'キャンセル済み')
  if (step.status === 'running' && step.progress !== undefined && step.generationActivity?.operation !== 'review-chapter') return `${step.progress}%`
  return ''
}

function RunStep({ step, runStatus, runLocale, live, reasoning, open, onToggle, text }: {
  step: WorkflowStep
  runStatus: WorkflowRun['status']
  runLocale: WorkflowRun['uiLocale']
  live: boolean
  reasoning: string
  open: boolean
  onToggle: () => void
  text: LocalizedText
}) {
  const output = useMemo(() => splitThinking(step.result), [step.result])
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const locale = errorLocaleForRun(runLocale, interfaceLocale)
  const thinking = reasoning || output.thinking
  const failed = step.failureCode === PROMPT_BUDGET_FAILURE_CODE && step.promptBudgetReport
    ? formatPromptBudgetFailure(step.promptBudgetReport, copyLocale(locale))
    : step.failure || step.status === 'failed' ? failureText(locale, step.failure) : undefined
  const hasDetail = Boolean(output.raw || thinking || failed)
  const expanded = hasDetail && open
  const reviewing = runStatus === 'running' && step.generationActivity?.operation === 'review-chapter'
  const row = (
    <>
      <StepIcon step={step} />
      <span className="run-step-name">{runStepName(interfaceLocale, step.name)}</span>
      <span className="run-step-meta">{stepMeta(step, text)}</span>
      {hasDetail && <ChevronRight className="run-step-chevron" size={14} aria-hidden />}
    </>
  )
  return (
    <li className="run-step" data-status={step.status}>
      {hasDetail
        ? <button type="button" className="run-step-row pi-focusable" aria-expanded={expanded} onClick={onToggle}>{row}</button>
        : <div className="run-step-row">{row}</div>}
      {live && (reviewing ? <ReviewWait step={step} runStatus={runStatus} text={text} /> : <StepWait step={step} runStatus={runStatus} text={text} />)}
      {expanded && (
        <div className="run-step-detail">
          {thinking && (
            <details className="run-thinking" open={!output.content}>
              <summary>{live && !output.content ? text('思考中', 'Thinking', '思考中') : text('思考过程', 'Thinking', '思考過程')}</summary>
              <p className="run-thinking-text">{thinking}</p>
            </details>
          )}
          {output.content && <StepOutput content={output.content} live={live} text={text} />}
          {failed && <p className="run-step-error">{failed}</p>}
        </div>
      )}
    </li>
  )
}

function waitLine(wait: StepWait, text: LocalizedText): string {
  const waited = durationText(wait.waitedMs, text)
  return wait.on === 'model'
    ? text(`正在等模型回复，已等 ${waited}`, `Waiting for the model, ${waited} so far`, `モデルの応答待ち（${waited}経過）`)
    : text(`这一步还在进行，已等 ${waited}`, `This step is still running, ${waited} so far`, `このステップを実行中（${waited}経過）`)
}

function ReviewWait({ step, runStatus, text }: { step: WorkflowStep; runStatus: WorkflowRun['status']; text: LocalizedText }) {
  const locale = useLocaleStore(s => s.locale)
  return <StepWait step={step} runStatus={runStatus} text={text} more={useReviewWaitLines(step, locale)} />
}

function StepWait({ step, runStatus, text, more = [] }: { step: WorkflowStep; runStatus: WorkflowRun['status']; text: LocalizedText; more?: WaitLine[] }) {
  const wait = stepWait(step, runStatus, useNow())
  const lines: WaitLine[] = [
    ...(runStatus === 'running' && step.activityText ? [{ key: 'activity', text: step.activityText }] : []),
    ...(wait ? [{ key: 'wait', text: waitLine(wait, text), ticking: true }] : []),
    ...more,
  ]
  if (lines.length === 0) return null
  return <div className="run-step-wait">{lines.map(line => <p key={line.key} role={line.ticking ? undefined : 'status'}>{line.text}</p>)}</div>
}

function StepOutput({ content, live, text }: { content: string; live: boolean; text: LocalizedText }) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const box = ref.current
    if (live && box && pinned.current) box.scrollTop = box.scrollHeight
  }, [content, live])
  return (
    <div className="run-output-frame">
      {live && <p className="run-output-label">{text('实时输出', 'Live output', 'リアルタイム出力')}</p>}
      <div
        ref={ref}
        className="run-output"
        onScroll={event => {
          const box = event.currentTarget
          pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
        }}
      >
        <MarkdownContent content={content} streaming={live} />
      </div>
    </div>
  )
}

function RunFailureNotice({ run, primary }: { run: WorkflowRun; primary: boolean }) {
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const noticeLocale = errorLocaleForRun(run.uiLocale, interfaceLocale)
  const text = (zh: string, en: string, ja: string) => localize(noticeLocale, zh, en, ja)
  const { presentation, canResumeOutline, canRestartOutline } = runFailure(run, interfaceLocale)
  const current = useProjectStore(() => isCurrentSessionRun(run))
  const outline = useResumePlotOutline(run)
  const openConfig = presentation.action === 'open-novel-config' && presentation.actionLabel
  return (
    <Notice tone="danger" title={presentation.heading}>
      <p>{presentation.reason}</p>
      {presentation.persistence && <p>{presentation.persistence}</p>}
      {presentation.guidance && <p>{presentation.guidance}</p>}
      {canResumeOutline && (
        <p>{text('已完成的部分已保存为不完整大纲，不会被覆盖；续写会让模型接着上次的末尾写。',
          'The completed part is saved as an incomplete outline and will not be lost; continuing picks up where it stopped.', '書き終えた部分は未完成のアウトラインとして保存されています。続けると、その末尾から生成します。')}</p>
      )}
      {(openConfig || canResumeOutline || canRestartOutline) && (
        <div className="run-notice-actions">
          {canResumeOutline && (
            <Button variant={primary ? 'primary' : 'secondary'} size="sm" disabled={!current || outline.resuming} onClick={() => void outline.resume()}>
              {outline.resuming ? text('正在从断点续写…', 'Resuming…', '中断箇所から再開中…') : text('继续生成情节大纲', 'Continue plot outline', 'プロットアウトラインの生成を続ける')}
            </Button>
          )}
          {canRestartOutline && (
            <Button variant={primary ? 'primary' : 'secondary'} size="sm" disabled={!current} onClick={() => openArchitectureFor(run)}>
              {text('打开架构页', 'Open Architecture', '物語の構成を開く')}
            </Button>
          )}
          {openConfig && (
            <Button variant="secondary" size="sm" disabled={!current} onClick={() => openNovelConfigurationFor(run)}>
              {presentation.actionLabel}
            </Button>
          )}
        </div>
      )}
      {(openConfig || canResumeOutline || canRestartOutline) && !current && (
        <p className="run-note">{text('这次运行属于另一次打开的作品，回到那部作品后才能继续。', 'This run belongs to another open session of the book. Switch back to it to continue.', 'この実行は別のセッションに属しています。元の作品に戻って続けてください。')}</p>
      )}
    </Notice>
  )
}
