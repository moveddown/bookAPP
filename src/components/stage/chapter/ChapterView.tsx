import { ignoreFailure } from '../../../shared/ignore-failure'
import { useCallback, useEffect, useRef, useState } from 'react'
import { DRAFT_STATUS_INFO } from '../../../shared/draft-status'
import { countDraftUnits } from '../../../shared/draft-units'
import { formatResourceUri } from '../../../shared/project-paths'
import type { EditorTab } from '../../../stores/editor-store'
import { readResourceContent } from '../../../services/resource-protocol'
import { useLocaleStore } from '../../../stores/locale-store'
import { chapterPhase } from '../../../stores/navigation/stage-progress'
import { useStageStore, type StageSheet } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import type { ReviewMeta } from '../../../../electron/repositories/review-repository'
import { ipc } from '../../../services/ipc-client'
import type { ReviewCycleProjection } from '../../../shared/review-cycle'
import { confirmationSourceReviewId, parseHumanConfirmedReviewSnapshot } from '../../../shared/human-confirmed-review'
import CodeMirrorEditor, { type AnnotationRevision } from '../../editor/CodeMirrorEditor'
import { reviewSession } from '../../editor/review-checklist'
import { useDraftActions } from '../../editor/use-draft-actions'
import { sameProjectSessionContext } from '../../../shared/project-session-context'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import ChapterActions from './ChapterActions'
import ChapterHead from './ChapterHead'
import DeletionCleanupNotices from './DeletionCleanupNotices'
import ReplacementImpactNotices from './ReplacementImpactNotices'
import { useChapterBlueprint } from './use-chapter-blueprint'
import ChapterPlan from './ChapterPlan'
import { STAGE_STEP } from './chapter-lifecycle'
import VersionSwitcher from './VersionSwitcher'
import AnnotationRevisionHistory from './AnnotationRevisionHistory'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

interface ShownReview { key: string; id: number; content: string; cycle: ReviewCycleProjection | null }

function useShownReview(reviews: readonly ReviewMeta[], projectKey: string, refreshKey: string) {
  const key = reviews.map(review => review.id).join(',')
  const [report, setReport] = useState<ShownReview | null>(null)
  useEffect(() => {
    if (reviews.length === 0) return
    const session = captureProjectSession(useProjectStore.getState().currentProject)
    if (!session || !isProjectSessionPath(session, projectKey)) return
    let cancelled = false
    const live = () => !cancelled && isProjectSessionCurrent(session)
    void (async () => {
      let shown: Omit<ShownReview, 'key'> | null = null
      for (const entry of [...reviews].reverse()) {
        // 读不出原文时按空报告处理：动作条照常出现，侧页里没有可勾选的意见，作者可以重新审稿。
        const content = await readResourceContent(formatResourceUri({ kind: 'review', id: entry.id }), session).catch(() => '')
        if (!live()) return
        const cycleReviewId = confirmationSourceReviewId(parseHumanConfirmedReviewSnapshot(content), entry.id)
        const cycle = await ignoreFailure('review cycle unavailable', () =>
          ipc.invokeWithProjectSession(session, 'db:review-cycle-get', cycleReviewId, session.projectPath))
        if (!live()) return
        if (cycle === undefined) {
          const fallback = shown ?? { id: entry.id, content, cycle: null }
          setReport(previous => previous?.id === entry.id ? { ...previous, key } : { key, ...fallback })
          return
        }
        shown ??= { id: entry.id, content, cycle }
        if (cycle) {
          shown = { id: entry.id, content, cycle }
          break
        }
      }
      if (shown) setReport({ key, ...shown })
    })()
    return () => { cancelled = true }
  }, [reviews, key, projectKey, refreshKey])
  return report?.key === key ? report : null
}

const stickyActionsHeight = (inside: HTMLElement) => inside.closest('.stage-ch-scroll')?.querySelector<HTMLElement>('.stage-ch-actions-sticky')?.offsetHeight ?? 0

const syncStickyTopVar = (scroller: HTMLDivElement | null) => {
  if (!scroller) return
  const observer = new ResizeObserver(() => scroller.style.setProperty('--stage-ch-sticky-top', `${stickyActionsHeight(scroller)}px`))
  observer.observe(scroller.firstElementChild!)
  return () => observer.disconnect()
}

export default function ChapterView({ tab }: { tab: EditorTab }) {
  const project = useProjectStore(s => s.currentProject)
  const session = captureProjectSession(project)
  const sessionKey = session && tab.projectKey && isProjectSessionPath(session, tab.projectKey)
    ? `${session.projectId}:${session.leaseId}`
    : `inactive:${tab.projectKey}`
  if (!tab.projectKey || tab.chapterNumber === undefined && !tab.filePath) return null
  if (!tab.filePath) return <ChapterPlan key={sessionKey} tab={tab} chapterNumber={tab.chapterNumber!} projectKey={tab.projectKey} />
  return <DraftChapter key={sessionKey} tab={tab} filePath={tab.filePath} projectKey={tab.projectKey} />
}

function DraftChapter({ tab, filePath, projectKey }: { tab: EditorTab; filePath: string; projectKey: string }) {
  const session = captureProjectSession(useProjectStore(s => s.currentProject))
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const focus = useStageStore(s => s.focus)
  const request = useStageStore(s => s.chapterRequest)
  const draft = useDraftActions({ tabId: tab.id, filePath, content: tab.content ?? '', projectKey })
  const chapterNumber = draft.meta?.chapterNumber ?? tab.chapterNumber
  const { blueprint } = useChapterBlueprint(chapterNumber, projectKey)
  const latest = useShownReview(draft.reviews, projectKey,
    `${draft.status}:${draft.pendingRevisions.map(revision => revision.id).join(',')}`)
  const review = reviewSession(latest?.content ?? '', latest?.id, projectKey)
  const [charCount, setCharCount] = useState(() => countDraftUnits(tab.content ?? ''))
  const [annotationHistoryRevision, setAnnotationHistoryRevision] = useState(0)
  const target = useProjectStore(s => s.currentProject?.novelConfig.wordsPerChapter) || 0
  const [sheetSlot, setSheetSlot] = useState<HTMLDivElement | null>(null)
  const sheetFree = useStageStore(s => s.focus || s.sheet === null || (s.sheet.kind === 'review' && (s.sheet.filePath !== filePath || latest === null)))
  const sheetBeforeDock = useRef<StageSheet | null>(null)

  const facts = useStageStore(s => draft.meta && s.chapterFacts && session && sameProjectSessionContext(s.chapterFacts.session, session)
    ? s.chapterFacts.byDraft[draft.meta.id]
    : undefined)
  const reviewReady = draft.loaded && (draft.reviews.length === 0 || latest !== null)
  const stage = draft.loaded && draft.meta
    ? draft.status === 'archived' || draft.status === 'superseded' ? draft.status : chapterPhase(draft.status, facts)
    : null

  const { reload } = draft
  useEffect(() => {
    if (!request || request.filePath !== filePath || !sameProjectSessionContext(request.session, captureProjectSession(useProjectStore.getState().currentProject))) return
    useStageStore.setState({ chapterRequest: null, sheet: null })
    sheetBeforeDock.current = null
    reload()
  }, [request, filePath, reload])

  const [annotationRevision, setAnnotationRevision] = useState<AnnotationRevision | null>(null)
  const covered = draft.mergeData !== null || annotationRevision?.phase === 'review'
  const [switching, setSwitching] = useState(false)
  const whileSwitching = useCallback(async (run: () => Promise<void>) => {
    setSwitching(true)
    try {
      await run()
    } finally {
      setSwitching(false)
    }
  }, [])
  const recovery = useStageStore(s => !covered && s.selectionRequest?.filePath === filePath && session && sameProjectSessionContext(s.selectionRequest.session, session)
    ? s.selectionRequest : undefined)
  useEffect(() => {
    if (!recovery) return
    useStageStore.setState({ selectionRequest: null, sheet: null })
    sheetBeforeDock.current = null
  }, [recovery])
  useEffect(() => {
    if (!covered) return
    useStageStore.setState({ coveredProseFile: filePath })
    return () => useStageStore.setState({ coveredProseFile: null })
  }, [covered, filePath])

  const title = blueprint?.title || draft.meta?.chapterTitle || ''
  const draftUnits = useDraftUnits()
  const units = draftUnits.amount(charCount)
  const [labelZh, labelEn, labelJa] = DRAFT_STATUS_INFO[stage === 'archived' || stage === 'superseded' || stage === 'revised' ? stage : 'draft'].label
  const versionLabel = !draft.meta ? text('读取中…', 'Loading…', '読み込み中…')
    : stage === 'final' ? text(`定稿 · ${units}`, `Final · ${units}`, `定稿 · ${units}`)
      : text(`${labelZh} v${draft.meta.version} · ${units}`, `${labelEn} v${draft.meta.version} · ${units}`, `${labelJa} v${draft.meta.version} · ${units}`)
  const editable = !draft.isReadonly && !draft.isChapterBusy

  return (
    <div className="stage-ch" data-focus={focus || undefined}>
      <div ref={syncStickyTopVar} className="stage-ch-scroll">
        <article className="stage-ch-page" aria-busy={!draft.loaded}>
          {chapterNumber !== undefined && (
            <ChapterHead
              chapterNumber={chapterNumber}
              role={blueprint?.role}
              title={title}
              step={stage === 'archived' || stage === 'superseded' || stage === null ? null : STAGE_STEP[stage]}
              focus={focus}
              version={draft.meta
                ? <VersionSwitcher tab={tab} current={draft.meta} label={versionLabel} title={title} disabled={annotationRevision !== null || switching} whileSwitching={whileSwitching} onSave={() => draft.save(draft.currentBodyRef.current, true)} />
                : <span className="stage-ch-version stage-ch-version-chip" role="status">{versionLabel}</span>}
            />
          )}
          {draft.meta && stage && chapterNumber !== undefined && reviewReady && (
            <ChapterActions
              key={review.sessionKey}
              sheetSlot={sheetSlot}
              tab={tab}
              stage={stage}
              chapterNumber={chapterNumber}
              title={title}
              draft={draft}
              facts={facts}
              review={latest ? { report: latest.content, reviewId: latest.id, snapshot: review.snapshot, cycle: latest.cycle } : null}
              focus={focus}
              annotation={annotationRevision}
              switching={switching}
              whileSwitching={whileSwitching}
            />
          )}
          {chapterNumber !== undefined && (
            <div className="stage-ch-notices">
              <DeletionCleanupNotices projectKey={projectKey} chapterNumber={chapterNumber} />
              {stage && stage !== 'archived' && stage !== 'superseded' && (
                <ReplacementImpactNotices projectKey={projectKey} chapterNumber={chapterNumber} showOwn={stage === 'final'} />
              )}
            </div>
          )}
          {!draft.mergeData && (
            <div className="stage-ch-prose" data-readonly={!editable || undefined}>
              <CodeMirrorEditor
                mode="prose"
                fitContent
                stickyTopInset={stickyActionsHeight}
                paragraphIndent
                content={tab.content ?? ''}
                filePath={filePath}
                chapterNumber={chapterNumber}
                recoveryHandle={recovery?.handle}
                recoveryNonce={recovery?.nonce}
                editable={editable && !switching}
                draftReadonly={draft.isReadonly}
                hideStatusBar
                onCharCountChange={setCharCount}
                onChange={draft.onBodyChange}
                onSave={body => draft.save(body)}
                annotationSlot={sheetFree ? sheetSlot : null}
                onAnnotationAdded={first => {
                  const { sheet } = useStageStore.getState()
                  if (sheet) sheetBeforeDock.current = sheet
                  else if (first) sheetBeforeDock.current = null
                  useStageStore.setState({ sheet: null })
                }}
                onAnnotationsCleared={() => {
                  const sheet = sheetBeforeDock.current
                  sheetBeforeDock.current = null
                  if (sheet && useStageStore.getState().sheet === null) useStageStore.setState({ sheet })
                }}
                onAnnotationRevisionChange={setAnnotationRevision}
                chapterAnnotations
                onCommitAnnotations={async (before, after, annotations) => {
                  await draft.commitAnnotations(before, after, annotations)
                  setAnnotationHistoryRevision(value => value + 1)
                }}
              />
              {draft.meta && <AnnotationRevisionHistory draftId={draft.meta.id} projectKey={projectKey} refresh={annotationHistoryRevision} />}
            </div>
          )}
        </article>
      </div>
      <div ref={setSheetSlot} className="stage-ch-sheet-slot" />
      {focus && (
        <footer className="stage-ch-focusbar" aria-label={text('写作状态', 'Writing status', '執筆状況')}>
          {target ? (
            <>
              <span>{`${charCount.toLocaleString(locale)} / ${draftUnits.amount(target)}`}</span>
              <span className="stage-ch-focus-progress" role="progressbar" aria-label={text(`本章目标${draftUnits.name()}数进度`, 'Progress toward the chapter target', `この章の目標${draftUnits.name()}数に対する進捗`)}
                aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(charCount, target)}>
                <span style={{ width: `${Math.min(100, charCount / target * 100)}%` }} />
              </span>
            </>
          ) : <span>{units}</span>}
          <span>{tab.dirty ? text('有未保存的修改', 'Unsaved changes', '未保存の変更あり') : text('已保存', 'Saved', '保存済み')}</span>
        </footer>
      )}
    </div>
  )
}
