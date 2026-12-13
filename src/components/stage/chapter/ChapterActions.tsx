import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BadgeCheck, MoreHorizontal, PencilLine, Search, Sparkles } from 'lucide-react'
import type { ReviewCycleProjection, ReviewFindingStatus } from '../../../shared/review-cycle'
import type { RevisionMeta } from '../../../../electron/repositories/revision-repository'
import { reopenFinalizedChapter } from '../../../services/chapter-reopen'
import type { HumanConfirmedReviewSnapshot } from '../../../shared/human-confirmed-review'
import { chapterLabel } from '../../../shared/chapter-label'
import { isOpenReopenDraft } from '../../../shared/chapter-reopen'
import { globalEventBus } from '../../../shared/event-bus'
import { displayedErrorMessage, resultFailure, authorErrorOr, catalogNote } from '../../../i18n/app-errors'
import { routeStageModel } from '../../../shared/model-stage-routing'
import { countDraftUnits } from '../../../shared/draft-units'
import { isGenerationModel, preferredGenerationModelId } from '../../../services/chapter-write-launch'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { openChapterPlan } from '../../../stores/navigation/stage-navigation'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { deriveChapters, type ChapterFacts } from '../../../stores/navigation/stage-progress'
import { fetchChapterDrafts, useDraftStore } from '../../../stores/draft-store'
import { useProjectStore } from '../../../stores/project-store'
import { includedCount, itemFinding, shownFindingStatus, useReviewChecklist } from '../../editor/review-checklist'
import type { AnnotationRevision } from '../../editor/CodeMirrorEditor'
import { reviewDimensions, type useDraftActions } from '../../editor/use-draft-actions'
import { deleteDraftVersion } from '../../panels/sidebar/draft-deletion'
import { deleteFinalizedChapter } from '../../panels/sidebar/finalized-chapter-deletion'
import { captureProjectSession, isProjectSessionCurrent } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { Menu, type MenuGroupSpec } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { toast } from '../../ui/Toast'
import { InkDialog } from '../InkDialog'
import { commandLabel } from '../shortcut-keys'
import SplitAction from '../write/SplitAction'
import { useAnchoredLayer } from '../../ui/use-anchored-layer'
import { useStageView } from '../use-stage-work'
import { openDraftInChapterView, swapChapterTab } from './chapter-tab-routing'
import type { ChapterStage } from './chapter-lifecycle'
import MergeView from './MergeView'
import PostProcessSteps from './PostProcessSteps'
import { ReplacementImpactPreview } from './ReplacementImpactNotices'
import ReviewSheet from './ReviewSheet'
import { useReplacementImpactPreview } from './use-replacement-impacts'
import type { LocalizedText } from '../../../i18n/core'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

type DraftActions = ReturnType<typeof useDraftActions>

interface LatestReview {
  report: string
  reviewId: number
  snapshot: HumanConfirmedReviewSnapshot | null
  cycle: ReviewCycleProjection | null
}

type Ask = 'refine' | 'finalize' | 'delete' | 'discard' | 'reopen' | null

function recheckSummary(statuses: Array<ReviewFindingStatus | undefined>, text: LocalizedText): string {
  const count = (status: ReviewFindingStatus) => statuses.filter(candidate => candidate === status).length
  const labels: Record<ReviewFindingStatus, (n: number) => string> = {
    resolved: n => text(`${n} 项已解决`, `${n} resolved`, `解決済み${n}件`),
    unresolved: n => text(`${n} 项未解决`, `${n} unresolved`, `未解決${n}件`),
    unknown: n => text(`${n} 项待核实`, `${n} unknown`, `要確認${n}件`),
    unverified: n => text(`${n} 项未验证`, `${n} unverified`, `未検証${n}件`),
    'author-waived': n => text(`${n} 项不修改`, `${n} waived`, `修正なし${n}件`),
  }
  const counts = (Object.keys(labels) as ReviewFindingStatus[]).filter(count).map(status => labels[status](count(status)))
  return text(`复验完成：${counts.join('，')}`, `Recheck: ${counts.join(', ')}`, `再検証：${counts.join('、')}`)
}

export default function ChapterActions({ sheetSlot, tab, stage, chapterNumber, title, draft, facts, review, focus, annotation, switching, whileSwitching }: {
  sheetSlot: HTMLDivElement | null
  tab: EditorTab
  stage: ChapterStage
  chapterNumber: number
  title: string
  draft: DraftActions
  facts: ChapterFacts | undefined
  review: LatestReview | null
  focus: boolean
  annotation: AnnotationRevision | null
  switching: boolean
  whileSwitching: (run: () => Promise<void>) => Promise<void>
}) {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const draftUnits = useDraftUnits()
  const models = useLLMStore(s => s.models)
  const defaultModelId = useLLMStore(s => s.defaultModelId)
  const refinementModelId = useLLMStore(s => routeStageModel('refinement', s).modelId)
  const { chapters } = useStageView()
  const filePath = tab.filePath!
  const projectKey = tab.projectKey!
  const meta = draft.meta!
  const checklist = useReviewChecklist({
    reportText: review?.report ?? '',
    draftPath: filePath,
    chapterNumber,
    chapterDir: `ai-novel://draft/ch${chapterNumber}`,
    reviewId: review?.reviewId,
    projectKey,
    initialSnapshot: review?.snapshot ?? null,
    cycle: review?.cycle ?? null,
  })
  const dims = reviewDimensions(text)
  const [checkedDims, setCheckedDims] = useState<Record<string, boolean>>(() => Object.fromEntries(dims.map(dim => [dim.key, true])))
  const [reviseModelId, setReviseModelId] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask>(null)
  const [refinePrompt, setRefinePrompt] = useState('')
  const [mergeLater, setMergeLater] = useState(false)
  const reviewOptions = useAnchoredLayer('start')
  const reviseOptions = useAnchoredLayer('start')

  const reviewSheet = useStageStore(s => s.sheet?.kind === 'review' && s.sheet.filePath === filePath)
  const sheetOpen = Boolean(review) && !focus && reviewSheet
  const setSheet = (open: boolean) => {
    if (open) useStageStore.setState({ sheet: { kind: 'review', filePath } })
    else if (useStageStore.getState().sheet?.kind === 'review') useStageStore.setState({ sheet: null })
  }
  const defaulted = useRef(false)
  useEffect(() => {
    if (defaulted.current || !review || stage !== 'reviewed') return
    defaulted.current = true
    if (useStageStore.getState().sheet?.kind !== 'run') useStageStore.setState({ sheet: { kind: 'review', filePath } })
  }, [review, stage, filePath])
  const included = includedCount(checklist.items)
  const restored = checklist.cycle?.restoredHistory === true
  const restoredHint = t('error.generationReviewRestoredHistory')
  const busy = draft.isChapterBusy || switching
  const annotating = annotation !== null
  const reviseLocked = busy || annotating
  const lockHint = annotating ? (
    <>
      {text('批注修改还在等你处理，修稿或换稿会冲掉它。先接受或取消批注修改。', 'Your annotation edits are still pending, and revising or switching drafts would discard them. Accept or cancel them first.', '改稿や原稿の切り替えで、保留中の注釈の変更が失われます。先に変更を採用するか、取り消してください。')}
      {annotation.reveal && <Button variant="text" size="sm" onClick={annotation.reveal}>{text('回到预览', 'Back to preview', 'プレビューに戻る')}</Button>}
    </>
  ) : switching ? text('正在切换稿件…', 'Switching drafts…', '原稿を切り替え中…') : null
  const generationModels = models.filter(isGenerationModel)
  const selectedReviseModel = reviseModelId ?? preferredGenerationModelId(models, refinementModelId)
  const pending = draft.pendingRevisions.find(revision => revision.id === facts?.mergeable.at(-1))
  const stale = draft.pendingRevisions.filter(revision => facts?.stale.some(entry => entry.id === revision.id))
  const staleReasons = new Set(facts?.stale.map(entry => entry.reason))
  const [opened, setOpened] = useState<RevisionMeta | null>(null)
  const versionLabel = text(`草稿 v${meta.version}`, `Draft v${meta.version}`, `草稿 v${meta.version}`)
  const editable = stage === 'draft' || stage === 'reviewed' || stage === 'merge' || stage === 'revised'
  const reopening = editable && isOpenReopenDraft(meta)
  const preview = useReplacementImpactPreview(meta.id, tab.content ?? '', ask === 'finalize' && reopening)
  const openReopenDraft = useDraftStore(s => stage === 'final' ? s.draftsByChapter[chapterNumber]?.find(isOpenReopenDraft) : undefined)
  const olderDraft = useDraftStore(s => editable && !reopening && (s.draftsByChapter[chapterNumber]?.some(candidate => candidate.status === 'finalized') ?? false))
  const finalizeLocked = !draft.canFinalize || olderDraft || switching
  const finalizeHint = olderDraft ? text('先以这一稿重新打开本章', 'Reopen the chapter with this draft first', '先にこの原稿で章を開き直してください。') : null

  const { mergeData, openPendingRevision } = draft
  const openRevision = useCallback((revision: RevisionMeta) => {
    setOpened(revision)
    void openPendingRevision(revision)
  }, [openPendingRevision])
  const autoOpened = useRef<number | null>(null)
  useEffect(() => {
    if (annotating && pending) autoOpened.current = pending.id
  }, [annotating, pending])
  useEffect(() => {
    if (stage !== 'merge' || !pending || switching || mergeData || mergeLater || autoOpened.current === pending.id) return
    autoOpened.current = pending.id
    openRevision(pending)
  }, [stage, pending, switching, mergeData, mergeLater, openRevision])

  const startReview = () => void draft.review(dims.filter(dim => checkedDims[dim.key]).map(dim => dim.promptLabel).join('、') || undefined)

  const revise = async () => {
    if (!selectedReviseModel) {
      checklist.setChecklistError(text('没有可用于文本生成的模型。请在设置中添加或启用一项生成模型。', 'No model can generate text. Add or enable a generation model in Settings.', '文章を生成できるモデルがありません。設定で生成モデルを追加するか、有効にしてください。'))
      setSheet(true)
      return
    }
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    const confirmed = checklist.editingChecklist || !checklist.confirmed ? await checklist.confirmChecklist() : checklist.confirmed
    if (!isProjectSessionCurrent(session)) return
    if (!confirmed) {
      setSheet(true)
      return
    }
    const error = await checklist.startConfirmedRevision(selectedReviseModel, confirmed)
    if (!isProjectSessionCurrent(session)) return
    if (error) {
      checklist.setChecklistError(error)
      setSheet(true)
    } else {
      setSheet(false)
    }
  }

  const waived = checklist.items.some(item => item.decision === 'waive')
  const confirmWaived = included === 0 && waived && (checklist.editingChecklist || !checklist.confirmed)
  const nothingToRevise = checklist.reportRead && included === 0 && !waived && !checklist.items.some(item => item.severity === 'error' || item.severity === 'warning')
  const toVerify = checklist.items.filter(item => item.severity === 'unknown').length
  const nothingToReviseHint = toVerify > 0
    ? text(`这次审稿没有需要修改的意见，有 ${toVerify} 项待你核实，看过再定稿`, `This review found nothing to revise. ${toVerify} ${toVerify === 1 ? 'item needs' : 'items need'} your check before you finalize.`, `今回のレビューに修正の指摘はありません。要確認の${toVerify}件を確認してから定稿してください。`)
    : text('这次审稿没有需要修改的意见，可以直接定稿', 'This review found nothing to revise. You can finalize now.', '今回のレビューに修正の指摘はありません。そのまま定稿できます。')
  const confirmWaiver = async () => {
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    const confirmed = await checklist.confirmChecklist()
    if (isProjectSessionCurrent(session) && !confirmed) setSheet(true)
  }

  const copyBody = () => {
    const body = useEditorStore.getState().tabs.find(candidate => candidate.id === tab.id)?.content ?? ''
    void navigator.clipboard.writeText(body)
      .then(() => toast.success(text('已复制本章正文', 'Chapter text copied', 'この章の本文をコピーしました。')))
      .catch(() => toast.error(text('无法复制正文', 'Could not copy the chapter text', '本文をコピーできませんでした。')))
  }

  const deleteThisDraft = () => whileSwitching(async () => {
    const project = useProjectStore.getState().currentProject
    const displayName = `${chapterLabel(chapterNumber, text)} v${meta.version}`
    const doneMessage = reopening ? text(`已放弃修改，${chapterLabel(chapterNumber, text)}回到原定稿`, `Changes discarded. ${chapterLabel(chapterNumber, text)} is back to its final.`, `変更を破棄し、${chapterLabel(chapterNumber, text)}を元の定稿に戻しました。`) : undefined
    if (!await deleteDraftVersion({ draft: meta, displayName, projectKey, project, doneMessage })) return
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session) return
    const [row] = deriveChapters({
      blueprints: [{ chapterNumber, title }],
      drafts: { [chapterNumber]: useDraftStore.getState().draftsByChapter[chapterNumber] ?? [] },
      runningChapters: new Set(),
    })
    const next = row?.draft
    await swapChapterTab(tab.id, next
      ? () => openDraftInChapterView(next, title, session)
      : () => { openChapterPlan(chapterNumber, title, session); return true })
  })

  const reopen = (initialDraftId?: number) => whileSwitching(async () => {
    setAsk(null)
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session) return
    const unsaved = () => useEditorStore.getState().tabs.find(candidate => candidate.id === tab.id)?.dirty
    if (initialDraftId !== undefined && unsaved()) {
      try {
        await draft.save(draft.currentBodyRef.current, true)
      } catch {
        return
      }
      if (unsaved()) return
    }
    const before = useEditorStore.getState().tabs.find(candidate => candidate.id === tab.id)?.content
    try {
      const result = await reopenFinalizedChapter(session, initialDraftId === undefined ? { chapterNumber } : { chapterNumber, initialDraftId })
      if (!result.success) throw authorErrorOr(currentInterfaceLocale(), resultFailure(result), catalogNote('error.unregisteredCode'))
      const reopened = (await fetchChapterDrafts(chapterNumber, session)).find(candidate => candidate.id === result.draftId)
      if (!isProjectSessionCurrent(session) || !reopened) return
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts'], projectPath: session.projectPath, projectSession: session })
      if (!result.created) toast.info(text('这一章已有一份重开稿，已打开它。', 'This chapter already has a reopened draft. It is open now.', 'この章には開き直した原稿があるため、その原稿を開きました。'))
      await swapChapterTab(tab.id, () => openDraftInChapterView(reopened, title, session), before)
    } catch (error) {
      if (!isProjectSessionCurrent(session)) return
      const reason = displayedErrorMessage(currentInterfaceLocale(), error)
      toast.error(text(`没能重新打开${chapterLabel(chapterNumber, text)}：${reason}`, `Could not reopen ${chapterLabel(chapterNumber, text).toLowerCase()}: ${reason}`, `${chapterLabel(chapterNumber, text)}を開き直せませんでした：${reason}`))
    }
  })

  const deleteManuscript = async () => {
    await deleteFinalizedChapter({
      project: useProjectStore.getState().currentProject,
      projectPath: projectKey,
      draftId: meta.id,
      chapterNumber,
      displayName: chapterLabel(chapterNumber, text),
      tabFilePath: filePath,
      surface: 'manuscript',
    })
    if (!useEditorStore.getState().tabs.some(candidate => candidate.id === tab.id)) navigate({ kind: 'chapter', chapterNumber })
  }

  const deleteLabel = reopening ? text('放弃修改…', 'Discard changes…', '変更を破棄…') : text('删除这一稿…', 'Delete this draft…', 'この原稿を削除…')
  const moreGroups: MenuGroupSpec[] = [
    { id: 'chapter', items: [
      ...(editable ? [{ id: 'refine', label: text('直接修稿…', 'Revise directly…', '直接改稿…'), disabled: reviseLocked, onSelect: () => { setRefinePrompt(''); setAsk('refine') } }] : []),
      ...(editable && stage !== 'revised' && !(stage === 'reviewed' && nothingToRevise && !restored) ? [{ id: 'finalize', label: text('定稿…', 'Finalize…', '定稿…'), disabled: finalizeLocked, onSelect: () => draft.requestFinalize(() => setAsk('finalize')) }] : []),
      ...(review && !sheetOpen && !focus ? [{ id: 'report', label: text('审稿报告', 'Review report', 'レビューレポート'), onSelect: () => setSheet(true) }] : []),
      { id: 'history', label: text('版本历史', 'Version history', 'バージョン履歴'), onSelect: () => navigate({ kind: 'resource', page: 'history' }) },
      { id: 'copy', label: text('复制本章正文', 'Copy chapter text', 'この章の本文をコピー'), onSelect: copyBody },
    ] },
    ...(stage === 'superseded' ? [] : [{ id: 'danger', tone: 'danger' as const, items: stage === 'final'
      ? [{ id: 'delete', label: text('删除正文…', 'Delete manuscript…', '本文を削除…'), disabled: busy, onSelect: () => void deleteManuscript() }]
      : [{ id: 'delete', label: deleteLabel, disabled: busy, onSelect: () => setAsk('delete') }] }]),
  ]
  const more = <Menu label={text('更多操作', 'More actions', 'その他の操作')} icon={<MoreHorizontal size={16} aria-hidden />} groups={moreGroups} />
  const reviewAgain = <Button variant="secondary" disabled={busy} onClick={startReview}>{text('重新审稿', 'Review again', 'もう一度レビュー')}</Button>
  const nextRow = chapters.find(row => row.number > chapterNumber)

  const recheck = checklist.cycle?.revisionStatus === 'merge-committed' ? checklist.cycle : null
  const revisedHint = recheck?.recheckDisposition === 'completed'
    ? recheckSummary(recheck.findings.map(finding => shownFindingStatus(checklist.items.find(item => itemFinding(item, recheck) === finding), finding)), text)
    : recheck?.recheckDisposition === 'required'
      ? restored ? restoredHint : text('合并后复验还没完成，可在审稿报告里重试', 'The post-merge recheck is incomplete; retry it in the review report', 'マージ後の再検証は未完了です。「レビューレポート」で再試行できます。')
      : text('修稿已合并，可以定稿', 'The revision is merged and ready to finalize', '改稿をマージしました。定稿できます。')

  const bar = (() => {
    switch (stage) {
      case 'draft':
        return (
          <>
            <SplitAction layer={reviewOptions} label={text('AI 审稿', 'AI review', 'AIレビュー')} icon={<Search size={15} aria-hidden />} disabled={busy} onRun={startReview} optionsLabel={text('检查维度', 'Review focus', 'チェック項目')} popoverClassName="stage-ch-options">
              <p className="pi-popover-title">{text('重点检查维度', 'Review focus', '重点チェック項目')}</p>
              {dims.map(dim => (
                <Check key={dim.key} checked={Boolean(checkedDims[dim.key])} onChange={checked => setCheckedDims(current => ({ ...current, [dim.key]: checked }))} label={<span className="stage-ch-dim">{dim.label}<small>{dim.desc}</small></span>} />
              ))}
              <p className="stage-ch-options-foot">{text('只用于这一次审稿', 'Applies to this review only', '今回のレビューにのみ適用されます。')}</p>
            </SplitAction>
            {more}
            <span className="stage-ch-hint">{lockHint ?? text(`可以直接改正文，${commandLabel('s')} 保存`, `Edit the text directly; ${commandLabel('s')} saves`, `本文を直接編集し、${commandLabel('s')}で保存できます。`)}</span>
          </>
        )
      case 'reviewed':
        if (restored) return (
          <>
            <Button variant="primary" disabled={busy} onClick={startReview}><Search size={15} aria-hidden />{text('重新审稿', 'Review again', 'もう一度レビュー')}</Button>
            {more}
            <span className="stage-ch-hint">{lockHint ?? restoredHint}</span>
          </>
        )
        return (
          <>
            {confirmWaived ? (
              <Button variant="primary" disabled={busy || checklist.confirming || checklist.processing} onClick={() => void confirmWaiver()}>
                {text('确认不修改', 'Confirm no revision', '修正しないと確定')}
              </Button>
            ) : nothingToRevise ? (
              <Button variant="primary" disabled={finalizeLocked} onClick={() => draft.requestFinalize(() => setAsk('finalize'))}>
                <BadgeCheck size={15} aria-hidden />{text('定稿', 'Finalize', '定稿')}
              </Button>
            ) : <SplitAction
              layer={reviseOptions}
              popoverClassName="stage-ch-options"
              label={text(`按 ${included} 项意见修稿`, `Revise with ${included} ${included === 1 ? 'note' : 'notes'}`, `${included}件の指摘をもとに改稿`)}
              icon={<Sparkles size={15} aria-hidden />}
              disabled={reviseLocked || included === 0 || checklist.confirming || checklist.processing}
              onRun={() => void revise()}
              optionsLabel={text('修稿选项', 'Revision options', '改稿オプション')}
            >
              <label className="pi-field">
                <span>{text('本次修稿模型', 'Model for this revision', '今回の改稿に使うモデル')} <em>{text('只用于这一次', 'This run only', '今回のみ')}</em></span>
                <select className="pi-input" value={selectedReviseModel ?? ''} disabled={generationModels.length === 0} onChange={event => setReviseModelId(event.target.value || null)}>
                  <option value="" disabled>{text('请选择可用生成模型', 'Select a generation model', '利用できる生成モデルを選択してください。')}</option>
                  {generationModels.map(model => <option key={model.id} value={model.id}>{model.name || model.modelName}{model.id === defaultModelId ? text('（默认）', ' (default)', '（デフォルト）') : ''}</option>)}
                </select>
              </label>
              <p className="stage-ch-options-foot">{text('只把勾选的意见和总体指导交给修稿，原始审稿不会成为模型指令。', 'Only checked notes and your guidance go to the revision; the raw review is not a model instruction.', '改稿には選んだ指摘と全体の改稿方針だけを使います。元のレビューはモデルへの指示に含めません。')}</p>
            </SplitAction>}
            {reviewAgain}
            {more}
            <span className="stage-ch-hint">{lockHint ?? (confirmWaived
              ? text('这些意见都不修改，确认后记进审稿记录', 'None of these notes will be revised; confirm to record that in the review', 'これらの指摘はすべて修正せず、確定するとレビュー記録に残ります。')
              : nothingToRevise
                ? finalizeHint ?? nothingToReviseHint
              : included > 0
                ? text('修稿结果会以差异给你确认，不会直接覆盖', 'You confirm the revision as a diff; nothing is overwritten', '改稿の差分を確認できます。本文は自動で上書きされません。')
                : waived
                  ? finalizeHint ?? text('已确认不修改，可以在「更多」里定稿', 'Confirmed with no revision; finalize from More', '修正しないと確定しました。「その他の操作」から定稿できます。')
                  : text('至少勾选一项意见', 'Check at least one note', '指摘を1件以上選んでください。'))}</span>
          </>
        )
      case 'merge':
        return (
          <>
            <Button variant="primary" disabled={reviseLocked} onClick={() => { setMergeLater(false); if (pending) openRevision(pending) }}>
              {text('打开修稿合并', 'Open revision merge', '改稿のマージを開く')}
            </Button>
            {more}
            <span className="stage-ch-hint">{lockHint ?? text('修稿已生成，逐段选择后完成合并', 'The revision is ready; choose paragraph by paragraph, then finish the merge', '改稿ができました。段落ごとに内容を選び、マージを完了してください。')}</span>
          </>
        )
      case 'revised':
        return (
          <>
            <Button variant="primary" disabled={finalizeLocked} onClick={() => draft.requestFinalize(() => setAsk('finalize'))}>
              <BadgeCheck size={15} aria-hidden />{text('定稿', 'Finalize', '定稿')}
            </Button>
            {reviewAgain}
            {more}
            <span className="stage-ch-hint" data-tone={!lockHint && !finalizeHint && recheck?.recheckDisposition === 'completed' ? 'ok' : undefined}>{lockHint ?? finalizeHint ?? revisedHint}</span>
          </>
        )
      case 'final':
        return (
          <>
            {nextRow && (
              <Button variant="primary" onClick={() => navigate({ kind: 'chapter', chapterNumber: nextRow.number })}>
                {nextRow.phase === 'todo' ? text(`写第 ${nextRow.number} 章`, `Write chapter ${nextRow.number}`, `第${nextRow.number}章を執筆`) : text(`打开第 ${nextRow.number} 章`, `Open chapter ${nextRow.number}`, `第${nextRow.number}章を開く`)}
              </Button>
            )}
            {openReopenDraft ? (
              <Button variant="secondary" onClick={() => navigate({ kind: 'chapter', chapterNumber })}>
                <PencilLine size={15} aria-hidden />{text('打开重开稿', 'Open reopened draft', '開き直した原稿を開く')}
              </Button>
            ) : (
              <Button variant="secondary" disabled={busy} onClick={() => setAsk('reopen')}>
                <PencilLine size={15} aria-hidden />{text('重新打开修改', 'Reopen to edit', '開き直して編集')}
              </Button>
            )}
            {more}
            <span className="stage-ch-hint">{lockHint ?? text('已定稿，只读', 'Finalized; read-only', '定稿済み・読み取り専用')}</span>
          </>
        )
      case 'archived':
        return (
          <>
            <Button variant="secondary" onClick={() => navigate({ kind: 'chapter', chapterNumber })}>{text('回到当前稿', 'Back to the current draft', '現在の原稿に戻る')}</Button>
            {more}
            <span className="stage-ch-hint">{text('已归档，只读', 'Archived; read-only', 'アーカイブ済み・読み取り専用')}</span>
          </>
        )
      case 'superseded':
        return (
          <>
            <Button variant="secondary" onClick={() => navigate({ kind: 'chapter', chapterNumber })}>{text('回到当前稿', 'Back to the current draft', '現在の原稿に戻る')}</Button>
            {more}
            <span className="stage-ch-hint">{text('已被替换的定稿，只读', 'Replaced final; read-only', '差し替え前の定稿・読み取り専用')}</span>
          </>
        )
      default:
        return null
    }
  })()

  const unitCount = countDraftUnits(tab.content ?? '')
  const units = draftUnits.amount(unitCount)

  return (
    <>
      {!draft.mergeData && <div className="stage-ch-actions stage-ch-actions-sticky">{bar}</div>}
      <div className="stage-ch-notices">
        {!draft.mergeData && reopening && (
          <Notice title={text(`正在修改已定稿的${chapterLabel(chapterNumber, text)}`, `Editing finalized ${chapterLabel(chapterNumber, text).toLowerCase()}`, `定稿済みの${chapterLabel(chapterNumber, text)}を編集中`)}>
            {text('定稿后替换原定稿；在那之前，后面的章节仍以原定稿为准。AI 审稿不检查与后续章节的一致性。', 'Finalizing replaces the current final; until then, later chapters still build on it. AI review does not check consistency with later chapters.', '定稿すると元の定稿が差し替わり、それまでは以降の章も元の定稿に従います。AIレビューでは以降の章との整合性は確認しません。')}
          </Notice>
        )}
        {!draft.mergeData && olderDraft && (
          <Notice
            title={text('这一稿不能直接定稿', 'This draft cannot be finalized directly', 'この原稿は直接定稿できません。')}
            actions={<Button variant="secondary" size="sm" disabled={reviseLocked} onClick={() => void reopen(meta.id)}>{text('以这一稿重新打开', 'Reopen with this draft', 'この原稿で開き直す')}</Button>}
          >
            {text(`${chapterLabel(chapterNumber, text)}已有定稿。要用这一稿替换它，以这一稿重新打开本章，改完再定稿。`, `${chapterLabel(chapterNumber, text)} is already finalized. To replace it with this draft, reopen the chapter with this draft, then finalize.`, `${chapterLabel(chapterNumber, text)}にはすでに定稿があります。差し替えるには、この原稿で章を開き直し、編集してから定稿してください。`)}
          </Notice>
        )}
        {!draft.mergeData && stale.length > 0 && (
          <Notice
            tone="warn"
            title={text(`有 ${stale.length} 份修稿不能再合并`, `${stale.length} revision(s) can no longer be merged`, `マージできない改稿が${stale.length}件あります。`)}
            actions={(
              <>
                <Button variant="secondary" size="sm" disabled={reviseLocked} onClick={() => openRevision(stale.at(-1)!)}>{text('查看修稿', 'View revision', '改稿を見る')}</Button>
                <Button variant="danger" size="sm" disabled={busy} onClick={() => setAsk('discard')}>{text('丢弃…', 'Discard…', '破棄…')}</Button>
              </>
            )}
          >
            {staleReasons.has('edited') && text('修稿生成之后正文又改过，合并会覆盖这些修改。', 'The text changed after the revision was generated, so merging would overwrite those edits. ', '改稿後に本文が変更されたため、マージするとその変更が失われます。')}
            {staleReasons.has('unsourced') && text('较早的修稿没有记下生成时依据的正文，无法确认合并会不会覆盖之后的修改。', 'An older revision did not record the text it was generated from, so there is no way to tell whether merging would overwrite later edits. ', '古い改稿には元の本文の記録がなく、マージするとその後の変更が失われるか確認できません。')}
            {text('可以查看修稿手动摘取，或丢弃后重新修稿。', 'View it to copy parts by hand, or discard it and revise again.', '改稿を開いて必要な箇所をコピーするか、破棄してもう一度改稿できます。')}
          </Notice>
        )}
        {draft.finalizationConflict && (
          <Notice tone="warn" title={text('已保留后续编辑', 'Later edits kept', '定稿後の編集は保持されています。')}>
            {text('定稿完成事件没有覆盖这次编辑；请先处理本地后续修改与已定稿版本的差异。', 'Finalization did not overwrite this edit. Resolve the difference between your later local changes and the finalized version first.', '定稿しても、その後の編集内容は上書きされていません。先に手元の変更と定稿の差分を確認して反映してください。')}
          </Notice>
        )}
      </div>
      {stage === 'final' && (
        <PostProcessSteps
          chapterNumber={chapterNumber}
          publication={draft.finalizationPublication}
          busy={busy}
          onRetryStep={stepKey => void draft.repairFinalize(stepKey)}
          onRetryFailed={() => void draft.repairFinalize()}
          onRetryPublication={() => void draft.retryManuscriptPublication()}
        />
      )}
      {draft.mergeData && (
        <MergeView
          data={draft.mergeData}
          versionLabel={versionLabel}
          recheck={opened?.recheckOnMerge === true}
          onComplete={draft.completeMerge}
          onLater={() => { setMergeLater(true); draft.closeMerge() }}
        />
      )}
      {sheetOpen && review && sheetSlot && createPortal(
        <ReviewSheet
          checklist={checklist}
          reportText={review.report}
          subtitle={text(`基于草稿 v${meta.version}`, `Based on draft v${meta.version}`, `草稿 v${meta.version}をもとに作成`)}
          onClose={() => setSheet(false)}
        />,
        sheetSlot,
      )}
      <InkDialog
        open={ask === 'refine'}
        onOpenChange={open => { if (!open) setAsk(null) }}
        title={text('直接修稿', 'Revise directly', '直接改稿')}
        description={text('不经审稿，AI 对全文做基础润色、优化用词，增强画面与表现力；结果以差异给你逐段确认。', 'Without a review, AI polishes the whole chapter and strengthens imagery; you confirm the result paragraph by paragraph.', 'レビューを省き、AIが全文の言葉遣いや描写を磨きます。差分を段落ごとに確認できます。')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setAsk(null)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button variant="primary" onClick={() => { setAsk(null); void draft.refine(refinePrompt) }}>{text('开始修稿', 'Start revision', '改稿を開始')}</Button>
          </>
        )}
      >
        <label className="pi-field">
          <span>{text('附加修稿要求', 'Additional guidance', '改稿への追加指示')} <em>{text('可选', 'Optional', '任意')}</em></span>
          <textarea
            className="pi-input stage-ch-textarea"
            rows={4}
            value={refinePrompt}
            placeholder={text('例如：加强打斗场面的画面感；对白太书面化，改为口语化。', 'For example: make the action more vivid; make the dialogue less formal.', '例：戦闘場面の描写を鮮明にし、堅い台詞を話し言葉にしてください。')}
            onChange={event => setRefinePrompt(event.target.value)}
          />
        </label>
      </InkDialog>
      <InkDialog
        open={ask === 'finalize'}
        onOpenChange={open => { if (!open) setAsk(null) }}
        title={text(`定稿第 ${chapterNumber} 章？`, `Finalize chapter ${chapterNumber}?`, `第${chapterNumber}章を定稿しますか？`)}
        description={reopening
          ? text(`定稿后这一稿替换第 ${chapterNumber} 章现在的定稿，后面的章节都以它为准。`, `Finalizing replaces the current final of chapter ${chapterNumber} with this draft. Later chapters build on it.`, `定稿すると、この原稿が第${chapterNumber}章の定稿に代わり、以降の章は新しい定稿に従います。`)
          : text('定稿是这部作品里的一次提交。提交后本章只读，后面的章节都以它为准。', 'Finalizing commits this chapter to the book. It becomes read-only and later chapters build on it.', '定稿すると、この原稿が作品に確定版として記録されます。この章は読み取り専用になり、以降の章はこの定稿に従います。')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setAsk(null)}>{text('再看看', 'Not yet', 'もう一度確認')}</Button>
            <Button variant="primary" disabled={!draft.canFinalize || preview.pending} onClick={() => { setAsk(null); void draft.finalize() }}>{text('确认定稿', 'Finalize', '定稿を確定')}</Button>
          </>
        )}
      >
        <ul className="stage-ch-commit">
          {reopening
            ? <li><b>{text('替换正文。', 'Replaces the manuscript.', '本文を差し替えます。')}</b>{text(`这 ${units}成为第 ${chapterNumber} 章正文，同时保存为正文文件；原定稿留在版本历史里。`, `This draft (${units}) becomes chapter ${chapterNumber} and is saved as the manuscript file. The previous final stays in version history.`, `この${units}が第${chapterNumber}章の本文となり、本文ファイルにも保存されます。元の定稿はバージョン履歴に残ります。`)}</li>
            : <li><b>{text('写入正文。', 'Writes the manuscript.', '本文を書き込みます。')}</b>{text(`这 ${units}成为第 ${chapterNumber} 章正文，同时保存为正文文件。`, `This draft (${units}) becomes chapter ${chapterNumber} and is saved as the manuscript file.`, `この${units}が第${chapterNumber}章の本文となり、本文ファイルにも保存されます。`)}</li>}
          <li><b>{text('自动做定稿后处理。', 'Runs post-finalization steps.', '定稿後処理を自動で行います。')}</b>{text('完成后在本章页面显示每一步的结果，失败的步骤可以单独重试。', 'Each step’s result appears on this chapter; a failed step can be retried on its own.', '完了すると、この章のページに各ステップの結果が表示されます。失敗したステップは個別に再試行できます。')}</li>
          <li><b>{text('之后不能直接修改。', 'No direct edits afterwards.', '定稿後は直接編集できません。')}</b>{text('要再改，在本章点「重新打开修改」。', 'To change it again, choose Reopen to edit on this chapter.', '再び編集するには、この章で「開き直して編集」を選んでください。')}</li>
        </ul>
        {reopening && <ReplacementImpactPreview impact={preview.impact} />}
        {tab.dirty && <Notice tone="info" title={text('还没保存的修改会一并定稿', 'Unsaved edits are included', '未保存の変更も含めて定稿します。')}>{text('定稿以你现在看到的正文为准。', 'Finalization uses the text exactly as you see it now.', '今表示されている本文が定稿になります。')}</Notice>}
      </InkDialog>
      <DangerConfirm
        open={ask === 'discard'}
        onOpenChange={open => { if (!open) setAsk(null) }}
        title={text(`丢弃 ${stale.length} 份不能合并的修稿？`, `Discard ${stale.length} unmergeable revision(s)?`, `マージできない改稿${stale.length}件を破棄しますか？`)}
        consequence={text('这些修稿不再出现在这一章里；正文不变。', 'These revisions no longer appear on this chapter. The text is unchanged.', 'これらの改稿はこの章に表示されなくなります。本文は変わりません。')}
        recoverability={text('丢弃后不能再查看或合并。', 'Discarded revisions cannot be viewed or merged again.', '破棄すると、閲覧もマージもできなくなります。')}
        confirmLabel={text('丢弃修稿', 'Discard revisions', '改稿を破棄')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        onConfirm={() => void draft.discardRevisions(stale.map(revision => revision.id))}
      />
      <DangerConfirm
        open={ask === 'delete'}
        onOpenChange={open => { if (!open) setAsk(null) }}
        title={reopening
          ? text(`放弃对${chapterLabel(chapterNumber, text)}的修改？`, `Discard changes to ${chapterLabel(chapterNumber, text).toLowerCase()}?`, `${chapterLabel(chapterNumber, text)}の変更を破棄しますか？`)
          : text(`删除${chapterLabel(chapterNumber, text)} v${meta.version}？`, `Delete ${chapterLabel(chapterNumber, text)} v${meta.version}?`, `${chapterLabel(chapterNumber, text)} v${meta.version}を削除しますか？`)}
        consequence={reopening
          ? text(`这份重开稿和它的审稿、修稿记录都会被删除，${chapterLabel(chapterNumber, text)}回到原定稿。`, `This reopened draft and its review and revision records are deleted. ${chapterLabel(chapterNumber, text)} goes back to its final.`, `開き直した原稿とそのレビュー・改稿の記録が削除され、${chapterLabel(chapterNumber, text)}は元の定稿に戻ります。`)
          : text('这一稿的正文以及它的审稿、修稿记录都会被删除。', 'This draft’s text and its review and revision records are deleted.', 'この原稿の本文と、そのレビュー・改稿の記録が削除されます。')}
        recoverability={reopening
          ? text('放弃后这些修改无法恢复；原定稿不受影响。', 'These changes cannot be recovered. The final is not affected.', '破棄した変更は復元できません。元の定稿はそのままです。')
          : text('删除后无法恢复；本章其他版本不受影响。', 'This cannot be undone. Other versions of this chapter are kept.', '削除すると復元できません。この章の他のバージョンはそのままです。')}
        confirmLabel={reopening ? text('放弃修改', 'Discard changes', '変更を破棄') : text('删除这一稿', 'Delete this draft', 'この原稿を削除')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        onConfirm={() => void deleteThisDraft()}
      />
      <InkDialog
        open={ask === 'reopen'}
        onOpenChange={open => { if (!open) setAsk(null) }}
        title={text(`重新打开第 ${chapterNumber} 章？`, `Reopen chapter ${chapterNumber}?`, `第${chapterNumber}章を開き直しますか？`)}
        description={text('现在的定稿会复制成新稿，照常编辑、审稿、修稿。新稿定稿后替换现在的定稿，在那之前仍用现在的定稿。', 'The current final is copied into a new draft to edit, review and revise as usual. Finalizing it replaces the current final; until then, the current final still applies.', '現在の定稿をコピーした新しい原稿で、編集・レビュー・改稿ができます。新しい原稿を定稿すると、現在の定稿が差し替わります。')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setAsk(null)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void reopen()}>{text('重新打开', 'Reopen', '開き直す')}</Button>
          </>
        )}
      >
        <ul className="stage-ch-commit">
          <li><b>{text('后面的章节不会跟着改。', 'Later chapters are not changed.', '以降の章は自動では変わりません。')}</b>{text('已写的后续章、蓝图和角色状态都保留；新稿定稿后会列出可能和它不符的地方。', 'Later chapters, blueprints and character states are kept. After the new draft is finalized, you see what may no longer match it.', '執筆済みの後続の章、ブループリント、人物の状態は保持されます。新しい原稿を定稿すると、食い違いがありそうな箇所が表示されます。')}</li>
          <li><b>{text('随时可以放弃。', 'You can discard it.', 'いつでも変更を破棄できます。')}</b>{text(`在「更多」里放弃修改，第 ${chapterNumber} 章回到现在的定稿。`, `Choose Discard changes under More to return chapter ${chapterNumber} to its current final.`, `「その他の操作」で変更を破棄すると、第${chapterNumber}章は現在の定稿に戻ります。`)}</li>
        </ul>
      </InkDialog>
    </>
  )
}
