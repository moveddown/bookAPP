import { useState } from 'react'
import { X } from 'lucide-react'
import { canExecuteGraph } from '../../../services/graph-generation'
import type { NarrativeThreadView } from '../../../shared/narrative-thread'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { SegmentedControl } from '../../ui/SegmentedControl'
import PlotThreads from './PlotThreads'
import PlotTimeline from './PlotTimeline'
import { usePlotThreads } from './use-plot-threads'
import { pluralEn } from '../../../shared/plural-en'

export type PlotThreads = ReturnType<typeof usePlotThreads>

type View = 'plot-tree' | 'plans'

const OPERATION_NAMES: Record<string, [string, string, string]> = {
  'plot-tree-snapshot': ['剧情树', 'Plot tree', 'プロットツリー'],
  'narrative-thread-plan-candidate': ['伏笔建议', 'Thread suggestions', '伏線の提案'],
  'narrative-thread-event-candidate': ['定稿事件', 'Final events', '定稿の出来事'],
}

function GenerationRecords({ plot, onClose }: { plot: PlotThreads; onClose?: () => void }) {
  const text = useLocaleStore(s => s.text)
  const recovery = plot.graphRecovery
  const busy = plot.plotBusy || plot.aiBusy
  return (
    <section className="stage-plot-records" aria-label={text('整理记录', 'Build records', '整理履歴')}>
      <header className="stage-plot-records-head">
        <h2 className="stage-plot-h2">{text('整理记录', 'Build records', '整理履歴')}</h2>
        <Button variant="text" size="sm" onClick={() => void plot.loadGraphRuns()}>{text('刷新记录', 'Refresh records', '履歴を更新')}</Button>
        {busy && <Button variant="text" size="sm" onClick={() => void plot.cancelGraph()}>{text('取消当前生成', 'Cancel current build', '現在の生成をキャンセル')}</Button>}
        <span className="stage-plot-gap" />
        {onClose && <Button variant="icon" size="sm" aria-label={text('收起整理记录', 'Hide build records', '整理履歴を折りたたむ')} onClick={onClose}><X size={14} aria-hidden="true" /></Button>}
      </header>
      {plot.graphRuns.length === 0
        ? <p className="stage-plot-help">{text('还没有生成记录。', 'No build records yet.', '生成履歴はまだありません。')}</p>
        : (
          <ul className="stage-plot-runs">
            {plot.graphRuns.map(run => (
              <li key={run.handle.runId}>
                <Button variant="text" size="sm" disabled={busy} onClick={() => void plot.restoreGraph(run)}>
                  {text('恢复原生成', 'Recover', '元の生成を復元')} · {text(...(OPERATION_NAMES[run.operation ?? ''] ?? OPERATION_NAMES['narrative-thread-event-candidate']))} · {run.handle.runId}
                </Button>
              </li>
            ))}
          </ul>
        )}
      {plot.graphError && <p role="alert" className="stage-plot-error">{plot.graphError}</p>}
      {recovery && (
        <div className="stage-plot-recovery">
          {busy && <p role="status">{text('正在生成，请等待本次结果', 'Generation is in progress. Please wait for the result.', '生成中です。結果が出るまでお待ちください。')}</p>}
          {!busy && recovery.result?.kind === 'plot' && (recovery.effects.length > 0
            ? <p role="status">{text('生成结果已保存', 'The generated result has been saved.', '生成結果を保存しました。')}</p>
            : recovery.sourceStatus === 'current' && recovery.view.status !== 'cancelled' && <p role="status">{text('生成已完成，结果尚未保存。请确认后保存', 'Generation is complete. Confirm and save the result.', '生成は完了しましたが、結果はまだ保存されていません。確認して保存してください。')}</p>)}
          <p className="stage-plot-help">{text('原模型', 'Original model', '元のモデル')}：{recovery.modelId} · {text('已确认', 'Confirmed', '確認済み')}：{recovery.effects.length}</p>
          {recovery.sourceStatus === 'conflict' && <p role="status">{text('来源已变化，仅可查看和复制。', 'Sources changed. Viewing and copying remain available.', '参照元が変わったため、閲覧とコピーのみ可能です。')}</p>}
          <div className="stage-plot-recovery-actions">
            <Button variant="secondary" size="sm" onClick={() => void plot.copyOriginalResult()}>{text('复制原结果', 'Copy original result', '元の結果をコピー')}</Button>
            <Button variant="secondary" size="sm" disabled={busy || !canExecuteGraph(recovery)} onClick={() => void plot.continueGraph()}>{text('继续原运行', 'Continue original run', '元の実行を再開')}</Button>
            <Button variant="secondary" size="sm" onClick={plot.cancelOriginalRun}>{text('取消原运行', 'Cancel original run', '元の実行をキャンセル')}</Button>
            {recovery.result?.kind === 'plot' && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || recovery.sourceStatus !== 'current' || recovery.view.status === 'cancelled' || recovery.effects.length > 0}
                onClick={plot.saveOriginalPlotTree}
              >
                {text('保存原剧情树', 'Save original plot tree', '元のプロットツリーを保存')}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

interface StagePlotProps {
  projectKey: string
  initialView: View
  viewRequest?: number
}

export default function StagePlot({ projectKey, initialView, viewRequest }: StagePlotProps) {
  const text = useLocaleStore(s => s.text)
  const plot = usePlotThreads(projectKey, { initialView, viewRequest })
  const [recordsOpen, setRecordsOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [deleting, setDeleting] = useState<NarrativeThreadView | null>(null)
  const confirmedEvents = deleting?.events.length ?? 0
  const pinnedRecords = plot.plotBusy || plot.aiBusy || (plot.graphRecovery?.result?.kind === 'plot' && plot.graphRecovery.effects.length === 0)

  return (
    <div className="stage-plot-frame">
      <div className="stage-plot">
        <header className="stage-plot-head">
          <div>
            <div className="stage-plot-eyebrow">{text('作品资料', 'Reference', '作品の資料')}</div>
            <h1 className="stage-plot-title">{text('剧情与伏笔', 'Plot & threads', 'プロットと伏線')}</h1>
          </div>
          <SegmentedControl<View>
            label={text('剧情与伏笔的视图', 'Plot views', 'プロットと伏線の表示切り替え')}
            value={plot.view}
            onChange={plot.setView}
            options={[
              { value: 'plot-tree', label: text('剧情树', 'Plot tree', 'プロットツリー') },
              { value: 'plans', label: text('伏笔线索', 'Threads', '伏線') },
            ]}
          />
        </header>

        {(recordsOpen || pinnedRecords) && <GenerationRecords plot={plot} onClose={pinnedRecords ? undefined : () => setRecordsOpen(false)} />}

        {plot.view === 'plot-tree'
          ? <PlotTimeline plot={plot} onShowRecords={() => setRecordsOpen(true)} onClear={() => setClearOpen(true)} />
          : <PlotThreads plot={plot} onDelete={setDeleting} />}

        <DangerConfirm
          open={clearOpen}
          onOpenChange={setClearOpen}
          title={text('清除剧情树？', 'Clear the plot tree?', 'プロットツリーを消去しますか？')}
          consequence={text('会删除当前的剧情树快照。蓝图、定稿和伏笔线索都不受影响。', 'The current plot tree snapshot is removed. The blueprint, finals and threads are kept.', '現在のプロットツリーのスナップショットを削除します。ブループリント、定稿、伏線はそのまま残ります。')}
          recoverability={text('清除后无法恢复这一份快照，之后可以随时重新生成。', 'This snapshot cannot be restored, but you can build a new one at any time.', '消去したスナップショットは復元できませんが、いつでも再生成できます。')}
          confirmLabel={text('清除剧情树', 'Clear plot tree', 'プロットツリーを消去')}
          cancelLabel={text('取消', 'Cancel', 'キャンセル')}
          onConfirm={() => void plot.clearPlotTree()}
        />
        <DangerConfirm
          open={deleting !== null}
          onOpenChange={open => { if (!open) setDeleting(null) }}
          title={text('删除这条线索？', 'Delete this thread?', 'この伏線を削除しますか？')}
          consequence={text(
            `会删除线索「${deleting?.title ?? ''}」和它已确认的 ${confirmedEvents} 个定稿事件。写作时不再提醒它。`,
            `The thread “${deleting?.title ?? ''}” and its ${confirmedEvents} confirmed ${pluralEn(confirmedEvents, 'event')} are removed. Writing will no longer keep it in mind.`,
            `伏線「${deleting?.title ?? ''}」と、定稿で確認済みの出来事${confirmedEvents}件を削除します。以後、執筆時にこの伏線の通知は表示されません。`,
          )}
          recoverability={text('删除后无法恢复，只能重新建这条线索。', 'This cannot be undone. You would have to create the thread again.', '削除後は復元できません。もう一度使うには、新たに作成してください。')}
          confirmLabel={text('删除线索', 'Delete thread', '伏線を削除')}
          cancelLabel={text('取消', 'Cancel', 'キャンセル')}
          onConfirm={() => { if (deleting) void plot.deletePlan(deleting.id) }}
        />
      </div>
    </div>
  )
}
