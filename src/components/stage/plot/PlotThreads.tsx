import { useId, useState, type ReactNode } from 'react'
import { Check, MoreHorizontal, Plus, Sparkles, TriangleAlert } from 'lucide-react'
import type { LocalizedText } from '../../../i18n/core'
import type { NarrativeThreadEventType, NarrativeThreadView } from '../../../shared/narrative-thread'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Menu } from '../../ui/Menu'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { InkDialog } from '../InkDialog'
import { threadRoute, type RouteStop } from './plot-shape'
import type { PlotThreads as PlotThreadsData } from './StagePlot'
import { STATUS_LABELS } from './use-plot-threads'
import { pluralEn } from '../../../shared/plural-en'

const EVENT_TYPES: readonly { value: NarrativeThreadEventType; label: [string, string, string] }[] = [
  { value: 'planted', label: ['埋设', 'Plant', '仕込み'] },
  { value: 'progressing', label: ['推进', 'Advance', '進展'] },
  { value: 'resolved', label: ['解决', 'Resolve', '回収'] },
  { value: 'abandoned', label: ['放弃', 'Abandon', '断念'] },
]

const STOP_NAMES: Record<RouteStop['kind'], [string, string, string]> = {
  planted: ['埋', 'Plant', '仕込み'],
  progressing: ['推', 'Adv.', '進展'],
  resolved: ['解', 'Res.', '回収'],
}

function Route({ thread, text }: { thread: NarrativeThreadView; text: LocalizedText }) {
  return (
    <ol className="stage-thread-route" aria-label={text('线索路线', 'Thread route', '伏線の流れ')}>
      {threadRoute(thread).map(stop => (
        <li key={stop.kind} data-state={stop.state}>
          {text(...STOP_NAMES[stop.kind])}{stop.chapter !== null && text(` · 第 ${stop.chapter} 章`, ` · Ch. ${stop.chapter}`, ` · 第${stop.chapter}章`)}
        </li>
      ))}
    </ol>
  )
}

function threadNote(thread: NarrativeThreadView, dormantThreshold: number, text: LocalizedText) {
  const open = thread.status !== 'resolved' && thread.status !== 'abandoned'
  if (open && thread.overdue) return <span className="stage-thread-sub" data-tone="warn"><TriangleAlert size={12} aria-hidden="true" />{text('已过计划章节，还没有推进到位', 'Past its planned chapter and not advanced yet', '予定の章を過ぎましたが、予定どおりに進展していません。')}</span>
  if (open && thread.dormantChapters >= dormantThreshold) return <span className="stage-thread-sub" data-tone="warn"><TriangleAlert size={12} aria-hidden="true" />{text(`已沉寂 ${thread.dormantChapters} 章`, `Quiet for ${thread.dormantChapters} ${pluralEn(thread.dormantChapters, 'chapter')}`, `${thread.dormantChapters}章にわたり動きがありません。`)}</span>
  return <span className="stage-thread-sub">{thread.type} · {text(...STATUS_LABELS[thread.status])}</span>
}

function threadDeferrals(thread: NarrativeThreadView, text: LocalizedText) {
  return thread.assignments?.filter(item => item.kind === 'resolve').map(({ chapterNumber, note }) => (
    <span key={chapterNumber} className="stage-thread-sub">
      {chapterNumber === thread.targetEndChapter
        ? text(`延到第 ${chapterNumber} 章`, `Moved to Ch. ${chapterNumber}`, `第${chapterNumber}章に延期`)
        : text(`曾延到第 ${chapterNumber} 章`, `Once moved to Ch. ${chapterNumber}`, `以前は第${chapterNumber}章に延期`)}
      {note && ` · ${note}`}
    </span>
  ))
}

function beyondPlan(thread: NarrativeThreadView, plannedChapters: number | undefined, text: LocalizedText) {
  const open = thread.status !== 'resolved' && thread.status !== 'abandoned'
  if (!open || !plannedChapters || thread.targetEndChapter <= plannedChapters) return null
  return <span className="stage-thread-sub">{text(`回收章超出当前规划（共 ${plannedChapters} 章）`, `Paid off after the ${plannedChapters} planned ${pluralEn(plannedChapters, 'chapter')}`, `回収する章が現在の計画（全${plannedChapters}章）を超えています。`)}</span>
}

interface PlotThreadsProps {
  plot: PlotThreadsData
  onDelete: (thread: NarrativeThreadView) => void
}

export default function PlotThreads({ plot, onDelete }: PlotThreadsProps) {
  const text = useLocaleStore(s => s.text)
  const plannedChapters = useProjectStore(s => s.currentProject?.novelConfig.totalChapters)
  const ids = useId()
  const [formOpen, setFormOpen] = useState(false)
  const eventThread = plot.threads.find(thread => thread.id === plot.eventPlanId) ?? null
  const planValid = Boolean(plot.plan.title.trim() && plot.plan.type.trim() && plot.plan.authorIntent.trim()) && plot.plan.targetEndChapter >= plot.plan.targetStartChapter
  const generating = plot.plotBusy || plot.aiBusy

  const openForm = (thread?: NarrativeThreadView) => {
    if (thread) plot.startEditingPlan(thread)
    else plot.resetPlan()
    setFormOpen(true)
  }

  const savePlan = async () => {
    if (await plot.savePlan()) setFormOpen(false)
  }

  const findEvents = () => {
    plot.openAI('event')
    void plot.generateEventCandidates()
  }

  const suggestPlans = () => {
    void plot.generatePlanCandidates()
  }

  const field = (id: string, label: string, input: ReactNode) => (
    <label className="pi-field" htmlFor={`${ids}-${id}`}>{label}{input}</label>
  )

  return (
    <div className="stage-threads">
      <section className="stage-threads-plans" aria-label={text('线索计划', 'Thread plans', '伏線の計画')}>
        <header className="stage-threads-head">
          <div>
            <h2 className="stage-plot-h2">{text('线索计划', 'Thread plans', '伏線の計画')} <span className="stage-plot-count">{text(`${plot.threads.length} 条`, `${plot.threads.length}`, `${plot.threads.length}件`)}</span></h2>
            <p className="stage-plot-help">{text('每条线索计划在哪章埋下、哪章推进、哪章解决。写正文时会参考这里，到期和逾期的排在最前。', 'Each thread plans where it is planted, advanced and resolved. Drafting follows it, due and overdue threads first.', '各伏線をどの章で仕込み、どこで進展させ、回収するかを計画します。本文の執筆時に参照され、期限を迎えた伏線や期限を過ぎた伏線が先頭に並びます。')}</p>
          </div>
          <Button variant="secondary" onClick={() => openForm()}><Plus size={14} aria-hidden="true" />{text('新建线索', 'New thread', '伏線を新規作成')}</Button>
        </header>
        {plot.threads.length === 0 ? (
          <EmptyState
            heading={text('还没有伏笔线索', 'No threads yet', '伏線はまだありません')}
            description={text('为一条伏笔定下埋设与回收的章节，写作时会提醒它；也可以让 AI 按蓝图先给出建议。', 'Set where a foreshadowing thread is planted and paid off and writing will keep it in mind. AI can also suggest some from the blueprint.', '伏線を仕込む章と回収する章を決めると、執筆時に通知されます。先にAIにブループリントから伏線を提案させることもできます。')}
            action={<Button variant="secondary" onClick={() => openForm()}><Plus size={14} aria-hidden="true" />{text('新建线索', 'New thread', '伏線を新規作成')}</Button>}
          />
        ) : (
          <ul className="stage-thread-list">
            {plot.threads.map(thread => (
              <li key={thread.id} id={`narrative-plan-${thread.id}`} className="stage-thread" data-source={plot.sourcePlanId === thread.id || undefined} data-event={plot.eventPlanId === thread.id || undefined}>
                <div className="stage-thread-name">
                  <b>{thread.title}</b>
                  {threadNote(thread, plot.dormantThreshold, text)}
                  {threadDeferrals(thread, text)}
                  {beyondPlan(thread, plannedChapters, text)}
                </div>
                <Route thread={thread} text={text} />
                <Menu
                  label={text(`「${thread.title}」的更多操作`, `More actions for “${thread.title}”`, `「${thread.title}」のその他の操作`)}
                  icon={<MoreHorizontal size={16} aria-hidden="true" />}
                  align="end"
                  groups={[
                    { id: 'edit', items: [
                      { id: 'edit', label: text('编辑线索', 'Edit thread', '伏線を編集'), onSelect: () => openForm(thread) },
                      { id: 'event', label: text('记录定稿里的变化', 'Record a change from a final', '定稿での変化を記録'), onSelect: () => plot.startEvent(thread.id), disabled: plot.finalizedDrafts.length === 0 },
                    ] },
                    { id: 'danger', tone: 'danger', items: [{ id: 'delete', label: text('删除线索…', 'Delete thread…', '伏線を削除…'), onSelect: () => onDelete(thread), disabled: plot.busy }] },
                  ]}
                />
                {thread.events.length > 0 && (
                  <ul className="stage-thread-events" aria-label={text('已确认的定稿事件', 'Confirmed events', '定稿で確認済みの出来事')}>
                    {thread.events.map(event => (
                      <li key={event.id}>{text(`第 ${event.chapterNumber} 章`, `Ch. ${event.chapterNumber}`, `第${event.chapterNumber}章`)} · {text(...STATUS_LABELS[event.type])} · {event.evidence}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <aside className="stage-threads-side">
        <section className="stage-threads-card" aria-label={text('定稿里的线索变化', 'Thread changes in finals', '定稿での伏線の変化')}>
          <h2 className="stage-plot-h2">{text('定稿里的线索变化', 'Thread changes in finals', '定稿での伏線の変化')}</h2>
          <p className="stage-plot-help">{text('从定稿正文里摘一句证据，记下这条线索在这一章埋设、推进还是解决。确认后才会记入线索计划。', 'Quote a line from a final as evidence and record whether the thread is planted, advanced or resolved there. Nothing is recorded until you confirm.', '定稿の本文から根拠となる一文を抜き出し、この章で伏線を仕込んだか、進展させたか、回収したかを記録します。確認すると伏線の計画に反映されます。')}</p>
          {!eventThread ? (
            <p className="stage-plot-help">{plot.finalizedDrafts.length === 0
              ? text('还没有定稿的章节。', 'No chapter is final yet.', '定稿済みの章はまだありません。')
              : text('在线索的「更多」里选「记录定稿里的变化」。', 'Choose “Record a change from a final” in a thread’s menu.', '伏線の「その他の操作」から「定稿での変化を記録」を選んでください。')}</p>
          ) : (
            <div className="stage-threads-form">
              <div className="stage-threads-target">{eventThread.title}</div>
              {field('draft', text('定稿章节', 'Final chapter', '定稿済みの章'), (
                <select id={`${ids}-draft`} className="pi-input" value={plot.eventDraftId} onChange={event => plot.setEventDraftId(Number(event.target.value))}>
                  {plot.finalizedDrafts.map(draft => <option key={draft.id} value={draft.id}>{text(`第 ${draft.chapterNumber} 章 · 定稿 v${draft.version}`, `Chapter ${draft.chapterNumber} · final v${draft.version}`, `第${draft.chapterNumber}章 · 定稿 v${draft.version}`)}</option>)}
                </select>
              ))}
              <SegmentedControl<NarrativeThreadEventType>
                label={text('这一章里线索的变化', 'What happens to the thread here', 'この章での伏線の変化')}
                value={plot.eventType}
                onChange={plot.setEventType}
                options={EVENT_TYPES.map(type => ({ value: type.value, label: text(...type.label) }))}
              />
              {field('evidence', text('定稿里的原文', 'Quote from the final', '定稿の原文'), (
                <input id={`${ids}-evidence`} className="pi-input" placeholder={text('粘贴这一章里实际出现的一句话', 'Paste a line that appears in this chapter', 'この章に実際にある一文を貼り付け')} value={plot.eventEvidence} onChange={event => plot.setEventEvidence(event.target.value)} />
              ))}
              {field('reason', text('理由', 'Why', '理由'), (
                <input id={`${ids}-reason`} className="pi-input" value={plot.eventReason} onChange={event => plot.setEventReason(event.target.value)} />
              ))}
              {plot.eventError && <p role="alert" className="stage-plot-error">{plot.eventError}</p>}
              <div className="stage-threads-actions">
                <Button variant="text" onClick={() => plot.startEvent(null)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
                <Button variant="secondary" disabled={plot.busy || generating || Boolean(plot.modelSelectionError)} onClick={findEvents}>
                  <Sparkles size={14} aria-hidden="true" />{plot.aiBusy && plot.aiMode === 'event' ? text('识别中…', 'Finding…', '識別中…') : text('让 AI 识别', 'Find with AI', 'AIで識別')}
                </Button>
                <Button variant="primary" disabled={plot.busy || !plot.eventEvidence.trim() || !plot.eventReason.trim()} onClick={() => void plot.saveEvent()}>
                  <Check size={14} aria-hidden="true" />{text('记入线索', 'Record', '伏線に記録')}
                </Button>
              </div>
            </div>
          )}
          {plot.eventCandidates.map((candidate, index) => (
            <article key={`${candidate.type}:${index}`} className="stage-candidate" aria-label={text('事件候选', 'Event candidate', '出来事の候補')}>
              <div className="stage-candidate-head">
                <b>{text(...STATUS_LABELS[candidate.type])}</b>
                <span>{text(`第 ${candidate.chapterNumber} 章定稿`, `Chapter ${candidate.chapterNumber} final`, `第${candidate.chapterNumber}章の定稿`)}</span>
              </div>
              <blockquote>{candidate.evidence}</blockquote>
              <p>{text(`理由：${candidate.reason}`, `Why: ${candidate.reason}`, `理由：${candidate.reason}`)}</p>
              <div className="stage-candidate-foot">
                <Button variant="text" size="sm" disabled={plot.busy} onClick={() => plot.rejectEventCandidate(candidate)}>{text('不采纳', 'Dismiss', '採用しない')}</Button>
                <Button variant="secondary" size="sm" disabled={plot.busy || candidate.generationIndex !== undefined && plot.graphRecovery?.sourceStatus !== 'current'} onClick={() => void plot.confirmEventCandidate(candidate)}>
                  <Check size={13} aria-hidden="true" />{text('确认', 'Confirm', '確認')}
                </Button>
              </div>
            </article>
          ))}
          {plot.reviewCandidates.length > 0 && <p className="stage-plot-help">{text('审稿认为这些线索已在定稿里回收。确认后才记入线索，不确认不会有变化。', 'Review found these threads resolved in a final. Nothing is recorded until you confirm.', 'レビューで、定稿中に回収されたと判断された伏線です。確認したものだけを伏線に記録します。')}</p>}
          {plot.reviewCandidates.map(candidate => (
            <article key={`${candidate.planId}:${candidate.draftId}`} className="stage-candidate" aria-label={text('审稿发现的回收', 'Resolution found in review', 'レビューで見つかった伏線の回収')}>
              <div className="stage-candidate-head">
                <b>{candidate.threadTitle}</b>
                <span>{text(`第 ${candidate.chapterNumber} 章审稿`, `Chapter ${candidate.chapterNumber} review`, `第${candidate.chapterNumber}章のレビュー`)}</span>
              </div>
              <blockquote>{candidate.evidence}</blockquote>
              <p>{text(`理由：${candidate.reason}`, `Why: ${candidate.reason}`, `理由：${candidate.reason}`)}</p>
              <div className="stage-candidate-foot">
                <Button variant="secondary" size="sm" disabled={plot.busy} onClick={() => void plot.confirmEventCandidate(candidate)}>
                  <Check size={13} aria-hidden="true" />{text('确认已回收', 'Confirm resolved', '回収済みと確認')}
                </Button>
              </div>
            </article>
          ))}
        </section>

        <section className="stage-threads-card" aria-label={text('AI 建议的伏笔', 'Suggested threads', 'AIが提案した伏線')}>
          <h2 className="stage-plot-h2">{text('AI 建议的伏笔', 'Suggested threads', 'AIが提案した伏線')}</h2>
          <p className="stage-plot-help">{text('AI 读一章蓝图，建议可以提前埋下的伏笔。建议只列在这里，由你决定是否加入计划。', 'AI reads a chapter of the blueprint and suggests threads to plant early. Suggestions stay here until you add them.', 'AIが1章分のブループリントを読み、先に仕込める伏線を提案します。提案が表示されたら、計画に加えるかどうかを選べます。')}</p>
          <div className="stage-threads-ai">
            <select className="pi-input" aria-label={text('蓝图章节', 'Blueprint chapter', 'ブループリントの章')} value={plot.aiBlueprintChapter} disabled={plot.aiBusy} onChange={event => plot.setAiBlueprintChapter(Number(event.target.value))}>
              {plot.blueprints.map(blueprint => <option key={blueprint.chapterNumber} value={blueprint.chapterNumber}>{text(`第 ${blueprint.chapterNumber} 章 · ${blueprint.title}`, `Chapter ${blueprint.chapterNumber} · ${blueprint.title}`, `第${blueprint.chapterNumber}章 · ${blueprint.title}`)}</option>)}
            </select>
            <select className="pi-input" aria-label={text('本次识别用的模型', 'Model for this analysis', '今回の識別に使うモデル')} value={plot.selectedModelId ?? ''} disabled={plot.aiBusy || plot.generationModels.length === 0} onChange={event => plot.setAiModelId(event.target.value || null)}>
              <option value="" disabled>{text('选择模型', 'Choose a model', 'モデルを選択')}</option>
              {plot.generationModels.map(model => <option key={model.id} value={model.id}>{model.name || model.modelName}</option>)}
            </select>
            <Button variant="secondary" disabled={generating || plot.blueprints.length === 0 || !plot.aiBlueprintChapter || Boolean(plot.modelSelectionError)} onClick={suggestPlans}>
              <Sparkles size={14} aria-hidden="true" />{plot.aiBusy && plot.aiMode === 'plan' ? text('建议中…', 'Suggesting…', '提案中…') : text('根据蓝图建议伏笔', 'Suggest from the blueprint', 'ブループリントから伏線を提案')}
            </Button>
          </div>
          {plot.modelSelectionError && <p role="alert" className="stage-plot-error">{plot.modelSelectionError}</p>}
          {plot.aiError && <p role="alert" className="stage-plot-error">{plot.aiError}</p>}
          {plot.planCandidates.map((candidate, index) => (
            <article key={`${candidate.title}:${index}`} className="stage-candidate" aria-label={text('伏笔建议', 'Thread suggestion', '伏線の提案')}>
              <div className="stage-candidate-head">
                <b>{candidate.title}</b>
                <span>{candidate.type} · {text(`第 ${candidate.targetStartChapter}–${candidate.targetEndChapter} 章`, `Ch. ${candidate.targetStartChapter}–${candidate.targetEndChapter}`, `第${candidate.targetStartChapter}–${candidate.targetEndChapter}章`)}</span>
              </div>
              <p>{candidate.authorIntent}</p>
              <div className="stage-candidate-foot">
                <Button variant="text" size="sm" disabled={plot.busy} onClick={() => plot.rejectPlanCandidate(candidate)}>{text('不采纳', 'Dismiss', '採用しない')}</Button>
                <Button variant="secondary" size="sm" disabled={plot.busy || candidate.generationIndex !== undefined && plot.graphRecovery?.sourceStatus !== 'current'} onClick={() => void plot.confirmPlanCandidate(candidate)}>
                  <Plus size={13} aria-hidden="true" />{text('加入计划', 'Add to plan', '計画に追加')}
                </Button>
              </div>
            </article>
          ))}
        </section>
      </aside>

      <InkDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        title={plot.editingId === null ? text('新建线索', 'New thread', '伏線を新規作成') : text('编辑线索', 'Edit thread', '伏線を編集')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setFormOpen(false)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button variant="primary" disabled={plot.busy || !planValid} onClick={() => void savePlan()}>{text('保存线索', 'Save thread', '伏線を保存')}</Button>
          </>
        )}
      >
        <div className="stage-threads-plan-form">
          {field('title', text('名称', 'Name', '名前'), <input id={`${ids}-title`} className="pi-input" value={plot.plan.title} onChange={event => plot.setPlan({ ...plot.plan, title: event.target.value })} />)}
          {field('type', text('类型', 'Kind', '種類'), <input id={`${ids}-type`} className="pi-input" placeholder={text('主线、支线、人物……', 'Main plot, subplot, character…', '本筋、サブプロット、人物など')} value={plot.plan.type} onChange={event => plot.setPlan({ ...plot.plan, type: event.target.value })} />)}
          {field('start', text('埋设章', 'Planted in chapter', '伏線を仕込む章'), <input id={`${ids}-start`} className="pi-input" type="number" min={1} value={plot.plan.targetStartChapter} onChange={event => plot.setPlan({ ...plot.plan, targetStartChapter: Number(event.target.value) })} />)}
          {field('end', text('回收章', 'Paid off in chapter', '回収する章'), <input id={`${ids}-end`} className="pi-input" type="number" min={1} value={plot.plan.targetEndChapter} onChange={event => plot.setPlan({ ...plot.plan, targetEndChapter: Number(event.target.value) })} />)}
          {field('intent', text('你的打算', 'Your intent', '作者の意図'), <textarea id={`${ids}-intent`} className="pi-input stage-threads-intent" value={plot.plan.authorIntent} onChange={event => plot.setPlan({ ...plot.plan, authorIntent: event.target.value })} />)}
        </div>
      </InkDialog>
    </div>
  )
}
