import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, Eye, GitBranch, MoreHorizontal, RefreshCw } from 'lucide-react'
import type { LocalizedText } from '../../../i18n/core'
import type { PlotTreeEvent, PlotTreeSourceReference, PlotTreeTrack } from '../../../shared/plot-tree'
import { hasUsablePlotTreeEventSource } from '../../../shared/plot-tree'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Menu } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { chapterWindow, plotChapters } from './plot-shape'
import type { PlotThreads } from './StagePlot'

const WINDOW = 6

function sourceLabel(source: PlotTreeSourceReference, text: LocalizedText): string {
  if (source.type === 'blueprint') return text(`第 ${source.chapterNumber} 章蓝图`, `Chapter ${source.chapterNumber} blueprint`, `第${source.chapterNumber}章のブループリント`)
  if (source.type === 'finalized-chapter') return text(`第 ${source.chapterNumber} 章定稿`, `Chapter ${source.chapterNumber} final`, `第${source.chapterNumber}章の定稿`)
  return text('伏笔线索计划', 'Thread plan', '伏線の計画')
}

interface Selection {
  track: PlotTreeTrack
  event: PlotTreeEvent
}

export default function PlotTimeline({ plot, onShowRecords, onClear }: { plot: PlotThreads; onShowRecords: () => void; onClear: () => void }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const [requestedStart, setRequestedStart] = useState<number | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const sources = plot.plotSources
  const snapshot = sources?.snapshot ?? null
  const finalized = useMemo(() => new Set(sources?.finalizedChapters.map(chapter => chapter.chapterNumber) ?? []), [sources])
  const titles = useMemo(() => new Map(sources?.blueprints.map(blueprint => [blueprint.chapterNumber, blueprint.title]) ?? []), [sources])
  const currentChapter = Math.max(1, ...finalized)
  const all = useMemo(() => plotChapters(snapshot, currentChapter), [snapshot, currentChapter])
  const { start, maximum, visible } = chapterWindow(all, currentChapter, WINDOW, requestedStart)
  const sourceReady = Boolean(sources && hasUsablePlotTreeEventSource(sources))
  const busy = plot.plotBusy || plot.aiBusy
  const stale = Boolean(snapshot && sources && snapshot.sourceRevision !== sources.sourceRevision)
  const error = plot.plotError || plot.plotModelSelectionError
  const generate = () => void plot.refreshPlotTree()

  const generateButton = (
    <Button variant="primary" disabled={busy || !plot.selectedPlotModel || !sourceReady} onClick={generate}>
      {busy ? <RefreshCw size={14} className="stage-plot-spin" aria-hidden="true" /> : snapshot ? <RefreshCw size={14} aria-hidden="true" /> : <GitBranch size={14} aria-hidden="true" />}
      {busy ? text('整理中…', 'Building…', '整理中…') : snapshot ? text('刷新剧情树', 'Refresh plot tree', 'プロットツリーを更新') : text('生成剧情树', 'Build plot tree', 'プロットツリーを生成')}
    </Button>
  )

  return (
    <>
      <p className="stage-plot-note">
        <Eye size={14} aria-hidden="true" />
        <span>{text(
          '剧情树是从蓝图和定稿整理出的只读快照，用来回看故事走向，不参与写作。要改剧情，请到蓝图或正文里改。',
          'The plot tree is a read-only snapshot built from the blueprint and finals to look back at the story. It is not used for writing. To change the plot, edit the blueprint or the manuscript.',
          'プロットツリーはブループリントと定稿から物語の流れを振り返るための読み取り専用スナップショットです。執筆には使わないので、プロットの変更はブループリントか本文で行ってください。',
        )}</span>
      </p>

      <div className="stage-plot-tools">
        {snapshot && all.length > WINDOW && (
          <div className="stage-plot-pager" role="group" aria-label={text('章节分页', 'Chapter pages', '章のページ切り替え')}>
            <Button variant="icon" size="sm" aria-label={text('上一组章节', 'Previous chapters', '前の章グループ')} disabled={start === 0} onClick={() => setRequestedStart(Math.max(0, start - WINDOW))}>
              <ChevronLeft size={14} aria-hidden="true" />
            </Button>
            <span className="stage-plot-range">{text(`第 ${visible[0]}–${visible.at(-1)} 章`, `Ch. ${visible[0]}–${visible.at(-1)}`, `第${visible[0]}–${visible.at(-1)}章`)}</span>
            <Button variant="icon" size="sm" aria-label={text('下一组章节', 'Next chapters', '次の章グループ')} disabled={start >= maximum} onClick={() => setRequestedStart(Math.min(maximum, start + WINDOW))}>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        )}
        {snapshot && (
          <div className="stage-plot-legend" aria-hidden="true">
            <span><i data-state="occurred" />{text('已定稿发生', 'Happened in a final', '定稿で起きた出来事')}</span>
            <span><i data-state="planned" />{text('蓝图计划', 'Planned in the blueprint', 'ブループリントでの計画')}</span>
          </div>
        )}
        <div className="stage-plot-actions">
          {snapshot && (
            <span className="stage-plot-stamp">
              {text(`${new Date(snapshot.generatedAt).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })} 整理`, `Built ${new Date(snapshot.generatedAt).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`, `${new Date(snapshot.generatedAt).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}に整理`)}
              {stale && text(' · 之后资料有更新', ' · sources changed since', ' · その後に資料の更新あり')}
            </span>
          )}
          <select
            className="pi-input stage-plot-model"
            aria-label={text('本次整理用的模型', 'Model for this build', '今回の整理に使うモデル')}
            value={plot.selectedPlotModel?.id ?? ''}
            disabled={busy || plot.generationModels.length === 0}
            onChange={event => plot.setPlotModelId(event.target.value)}
          >
            <option value="" disabled>{text('选择模型', 'Choose a model', 'モデルを選択')}</option>
            {plot.generationModels.map(model => <option key={model.id} value={model.id}>{model.name || model.modelName}</option>)}
          </select>
          {snapshot && generateButton}
          <Menu
            label={text('剧情树的更多操作', 'More plot tree actions', 'プロットツリーのその他の操作')}
            icon={<MoreHorizontal size={16} aria-hidden="true" />}
            align="end"
            groups={[
              { id: 'records', items: [{ id: 'records', label: text('查看整理记录', 'View build records', '整理履歴を見る'), onSelect: onShowRecords }] },
              ...(snapshot ? [{ id: 'danger', tone: 'danger' as const, items: [{ id: 'clear', label: text('清除剧情树…', 'Clear plot tree…', 'プロットツリーを消去…'), onSelect: onClear, disabled: busy }] }] : []),
            ]}
          />
        </div>
      </div>

      {error && <Notice tone="danger" title={error} />}
      {sources?.storedSnapshotInvalid && (
        <Notice tone="warn" title={text('旧剧情树无法安全显示，已隔离', 'The stored plot tree could not be shown safely', '安全に表示できないため、以前のプロットツリーを隔離しました。')}>
          {text('你的资料没有被修改，请重新生成。', 'Your sources were not changed. Build it again.', '資料は元のままです。再生成してください。')}
        </Notice>
      )}

      {!snapshot ? (
        <EmptyState
          icon={<GitBranch />}
          heading={text('还没有剧情树', 'No plot tree yet', 'プロットツリーはまだありません')}
          description={sourceReady
            ? text('整理一次，就能按章回看主线与支线的走向。', 'Build it once to look back at the main plot and subplots chapter by chapter.', '一度整理すると、本筋とサブプロットの流れを章ごとに振り返れます。')
            : text('先在蓝图里规划章节，或定稿一章、建一条伏笔线索，再来整理剧情树。', 'Plan chapters in the blueprint, finalize a chapter or add a thread first.', 'ブループリントで章を計画するか、1章を定稿するか、伏線を作成してから、プロットツリーを整理してください。')}
          action={generateButton}
        />
      ) : (
        <div className="stage-plot-grid-wrap">
          <table className="stage-plot-grid" aria-label={text('剧情树', 'Plot tree', 'プロットツリー')}>
            <thead>
              <tr>
                <th scope="col" className="stage-plot-corner">{text('轨道', 'Track', 'トラック')}</th>
                {visible.map(chapter => (
                  <th key={chapter} scope="col" className="stage-plot-chapter" data-final={finalized.has(chapter) || undefined}>
                    {text('第 ', 'Chapter ', '第')}<span className="stage-plot-chapter-no">{chapter}</span>{text(' 章', '', '章')}
                    <b>{titles.get(chapter) ?? ''}{finalized.has(chapter) && <small>{text(' · 已定稿', ' · final', ' · 定稿済み')}</small>}</b>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {snapshot.tracks.map(track => (
                <tr key={track.id} data-role={track.role}>
                  <th scope="row" className="stage-plot-lane">
                    <b>{track.role === 'main' ? text('主线', 'Main plot', '本筋') : text('支线', 'Subplot', 'サブプロット')}</b>
                    <span>{track.title}</span>
                  </th>
                  {visible.map(chapter => (
                    <td key={chapter} className="stage-plot-cell" data-inside={chapter >= track.startChapter && chapter <= track.endChapter || undefined}>
                      {track.events.filter(event => event.chapterNumber === chapter).map((event, index) => (
                        <button
                          key={`${chapter}:${index}`}
                          type="button"
                          className="stage-plot-event"
                          data-state={event.status}
                          aria-pressed={selection?.event === event}
                          onClick={() => setSelection({ track, event })}
                        >
                          <span className="stage-plot-node" aria-hidden="true" />
                          {event.summary}
                        </button>
                      ))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {snapshot && selection && (
        <section className="stage-plot-detail" aria-label={text('事件详情', 'Event details', '出来事の詳細')}>
          <div>
            <div className="stage-plot-meta">
              {selection.track.role === 'main' ? text('主线', 'Main plot', '本筋') : text('支线', 'Subplot', 'サブプロット')} · {text(`第 ${selection.event.chapterNumber} 章`, `Chapter ${selection.event.chapterNumber}`, `第${selection.event.chapterNumber}章`)} · {selection.event.status === 'occurred' ? text('已定稿发生', 'Happened in a final', '定稿で起きた出来事') : text('蓝图计划', 'Planned in the blueprint', 'ブループリントでの計画')}
            </div>
            <h3>{selection.event.summary}</h3>
          </div>
          <div className="stage-plot-sources">
            {selection.event.sources.map((source, index) => (
              <Button key={`${source.type}:${index}`} variant="secondary" size="sm" onClick={() => plot.openPlotSource(source)}>
                <ExternalLink size={13} aria-hidden="true" />{text(`打开来源：${sourceLabel(source, text)}`, `Open source: ${sourceLabel(source, text)}`, `参照元を開く：${sourceLabel(source, text)}`)}
              </Button>
            ))}
          </div>
        </section>
      )}
    </>
  )
}
