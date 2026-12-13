import type { LocalizedText } from '../../i18n/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatResourceUri, parseResourceUri, resourceWriteAllowed } from '../../shared/project-paths'
import { useProjectStore } from '../../stores/project-store'
import { registerEditorExitSaveHandler, useEditorStore } from '../../stores/editor-store'
import { useWorkflowStore, workflowResourceKey, type WorkflowDefinition, type WorkflowRun } from '../../stores/workflow-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { toast } from '../ui/Toast'
import { actionToast, type ActionToastAction } from '../ui/ActionToast'
import { chapterLabel } from '../../shared/chapter-label'
import { authorError, caughtFailure, failureText, reasonOf, resultFailure, titledFailure, titledFallback } from '../../i18n/app-errors'
import { draftWriteFailure } from '../../services/draft-write-failure'
import { note, type Failure } from '../../shared/failure'
import {
  draftAIResourceClaims,
  finalizeResourceClaims,
  parseDraftMeta,
  type DraftStatus,
  type FrozenDraftSourceIdentity,
} from '../../services/workflows/chapter-workflow'
import { DRAFT_STATUS_INFO } from '../../shared/draft-status'
import type { DraftMeta } from '../../../electron/repositories/draft-repository'
import type { RevisionMeta } from '../../../electron/repositories/revision-repository'
import type { ReviewMeta } from '../../../electron/repositories/review-repository'
import { isRevisionSourceCurrent, refreshChapterFacts } from '../../stores/navigation/chapter-facts'
import { readResourceContent } from '../../services/resource-protocol'
import { markRestoredPublished, restoredPublicationKey, useRestoredPublicationStore } from '../../stores/restored-publication-store'
import { ipc } from '../../services/ipc-client'
import { retryFinalizationPublication } from '../../services/finalization-client'
import { captureFinalizationSnapshot } from '../../services/finalization-snapshot'
import { countDraftUnits } from '../../shared/draft-units'
import { globalEventBus } from '../../shared/event-bus'
import { sameProjectSessionContext } from '../../shared/project-session-context'
import type { SaveOutcome } from './save-feedback'
import { forgetMergeChoices, mergeChoicesKey } from './merge-segments'
import type { EditorInlineAnnotation } from '../../shared/editor-inline-generation'
import { guardRepairPostProcess } from '../../services/workflow-guards'
import { LatestRequestGate } from '../../shared/latest-request-gate'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../project-session-gate'

const SAVE_FAILED = note('草稿保存失败', 'Could not save the draft.', '草稿を保存できませんでした。')

export function reviewDimensions(text: LocalizedText) {
  return [
    { key: 'continuity', label: text('剧情连贯性', 'Story continuity', 'プロットの一貫性'), desc: text('与前文是否矛盾', 'Consistency with earlier chapters', '前の章との矛盾'), promptLabel: '剧情连贯性' },
    { key: 'logic', label: text('剧情合理性', 'Story logic', 'プロットの妥当性'), desc: text('因果逻辑、动机、常识', 'Causality, motivation, and plausibility', '因果関係、動機、常識との整合性'), promptLabel: '剧情合理性' },
    { key: 'character', label: text('角色状态', 'Character state', '人物の状態'), desc: text('能力/位置/情感一致性', 'Ability, location, and emotional consistency', '能力、居場所、感情の一貫性'), promptLabel: '角色状态' },
    { key: 'foreshadow', label: text('前后章节串联', 'Chapter connections', '章と章のつながり'), desc: text('伏笔、悬念连贯', 'Foreshadowing and suspense continuity', '伏線と緊張感の連続性'), promptLabel: '前后章节串联' },
  ]
}

type OccupiedAction = 'finalize' | 'review' | 'refine'

const OCCUPIED_ACTION_VERB: Record<OccupiedAction, readonly [string, string, string]> = {
  finalize: ['定稿', 'finalize', '定稿'],
  review: ['审稿', 'review', 'レビュー'],
  refine: ['修稿', 'revise', '改稿'],
}

type Occupier = 'cancelling' | 'run' | 'batch-chapter' | 'paused-batch-chapter' | 'batch-shared' | 'paused-batch-shared'

function occupierOf(run: WorkflowRun, chapterNumber: number): Occupier {
  if (run.status === 'cancelling') return 'cancelling'
  if (run.type !== 'batch_generate') return 'run'
  const holds = run.resourceKeys?.includes(workflowResourceKey('chapter', chapterNumber)) ? 'chapter' : 'shared'
  return run.status === 'paused' ? `paused-batch-${holds}` : `batch-${holds}`
}

const OCCUPIED_REASON: Record<Occupier, (title: string, verbZh: string, verbEn: string, verbJa: string) => readonly [string, string, string]> = {
  'cancelling': (title, verbZh, verbEn, verbJa) => [
    `「${title}」正在取消，${verbZh}要等它停下。`,
    `“${title}” is being cancelled. Wait for it to stop before you ${verbEn}.`,
    `「${title}」のキャンセル中です。${verbJa}する前に、停止するまでお待ちください。`,
  ],
  'run': (title, verbZh, verbEn, verbJa) => [
    `「${title}」还在进行，等它结束后再${verbZh}。`,
    `“${title}” is still running. ${verbEn[0].toUpperCase()}${verbEn.slice(1)} after it finishes.`,
    `「${title}」は実行中です。終了後に${verbJa}できます。`,
  ],
  'batch-chapter': (title, verbZh, verbEn, verbJa) => [
    `批量创作「${title}」正在进行，占着这一章。取消批量创作后就能${verbZh}，已写好的草稿都会保留。`,
    `The batch “${title}” is running and holds this chapter. Cancel the batch to ${verbEn} now; drafts already written are kept.`,
    `一括執筆「${title}」がこの章を使用中です。一括執筆をキャンセルすると${verbJa}でき、執筆済みの草稿は保持されます。`,
  ],
  'paused-batch-chapter': (title, verbZh, verbEn, verbJa) => [
    `批量创作「${title}」已暂停，但还占着这一章。取消批量创作后就能${verbZh}，已写好的草稿都会保留。`,
    `The batch “${title}” is paused but still holds this chapter. Cancel the batch to ${verbEn} now; drafts already written are kept.`,
    `一括執筆「${title}」は一時停止中ですが、この章を使用しています。一括執筆をキャンセルすると${verbJa}でき、執筆済みの草稿は保持されます。`,
  ],
  'batch-shared': (title, verbZh, verbEn, verbJa) => [
    `批量创作「${title}」占着角色状态和章节要点，暂时不能${verbZh}这一章。等它结束或取消它就能${verbZh}，草稿不会丢。`,
    `The batch “${title}” is using the character states and chapter notes, so you can’t ${verbEn} this chapter yet. Wait for it to finish or cancel it; drafts are kept.`,
    `一括執筆「${title}」が人物の状態と章の要点を使用中のため、この章を${verbJa}できません。終了を待つかキャンセルすると${verbJa}でき、草稿は保持されます。`,
  ],
  'paused-batch-shared': (title, verbZh, verbEn, verbJa) => [
    `批量创作「${title}」已暂停，但仍占着角色状态和章节要点，暂时不能${verbZh}这一章。取消它就能${verbZh}，草稿不会丢。`,
    `The batch “${title}” is paused but still holds the character states and chapter notes, so you can’t ${verbEn} this chapter yet. Cancel it to ${verbEn}; drafts are kept.`,
    `一時停止中の一括執筆「${title}」が人物の状態と章の要点を使用しているため、この章を${verbJa}できません。一括執筆をキャンセルすると${verbJa}でき、草稿は保持されます。`,
  ],
}

function explainChapterOccupied(run: WorkflowRun, chapterNumber: number, action: OccupiedAction, text: LocalizedText, draftSaved: boolean) {
  const [verbZh, verbEn, verbJa] = OCCUPIED_ACTION_VERB[action]
  const chapter = chapterLabel(chapterNumber, text)
  const occupier = occupierOf(run, chapterNumber)
  const cancellable = occupier !== 'cancelling' && occupier !== 'run'
  const reason = text(...OCCUPIED_REASON[occupier](run.title, verbZh, verbEn, verbJa))
  const actions: ActionToastAction[] = [
    ...(cancellable ? [{ label: text('取消批量创作', 'Cancel batch', '一括執筆をキャンセル'), onClick: () => useWorkflowStore.getState().cancelWorkflow(run.id) }] : []),
    { label: text('查看运行', 'Open run', '実行状況を見る'), variant: 'ghost', onClick: () => navigate({ kind: 'run', facet: 'output', runId: run.id }) },
  ]
  actionToast.show({
    type: 'warning',
    message: text(
      `${chapter}还不能${verbZh}\n\n${draftSaved ? '' : '正文保持原样。'}${reason}`,
      `You can’t ${verbEn} ${chapter} yet\n\n${draftSaved ? '' : 'The draft is unchanged. '}${reason}`,
      `${chapter}はまだ${verbJa}できません。\n\n${draftSaved ? '' : '本文はそのままです。'}${reason}`,
    ),
    actions,
    duration: 12000,
  })
}

export interface MergeData {
  originalContent: string
  modifiedContent: string
  revisionPath: string
  choicesKey: string
  targetSnapshot: { content: string; contentRevision: number }
  staleReason: string | null
}

interface DraftTarget {
  tabId: string
  filePath: string
  content: string
  projectKey: string
}

export function useDraftActions({ tabId, filePath, content, projectKey }: DraftTarget) {
  const [meta, setMeta] = useState<DraftMeta | null>(null)
  const editorTab = useEditorStore(
    state => state.tabs.find(tab => tab.id === tabId && tab.projectKey === projectKey),
  )
  const currentProject = useProjectStore(s => s.currentProject)
  const text = useLocaleStore(s => s.text)
  const projectMatches = currentProject?.path === projectKey
  const tabDraftStatus = editorTab?.draftStatus
  const [pendingRevisions, setPendingRevisions] = useState<RevisionMeta[]>([])
  const [reviews, setReviews] = useState<ReviewMeta[]>([])
  const [loaded, setLoaded] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [mergeData, setMergeData] = useState<MergeData | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome>('idle')
  const currentBodyRef = useRef(content)

  const reload = useCallback(() => setReloadKey(key => key + 1), [])
  const mergeReads = useRef(new LatestRequestGate())
  const closeMerge = useCallback(() => {
    mergeReads.current.begin()
    setMergeData(null)
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const projectSession = captureProjectSession(currentProject)
      if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
      const m = await parseDraftMeta(filePath, projectKey, projectSession)
      if (cancelled || !isProjectSessionCurrent(projectSession) || !m) return
      const bps = await ipc.invokeWithProjectSession(
        projectSession,
        'db:blueprint-get-all',
        projectSession.projectPath,
      )
      if (cancelled || !isProjectSessionCurrent(projectSession)) return
      const bp = Array.isArray(bps) ? bps.find((b: unknown) => (b as { chapterNumber?: number }).chapterNumber === m.chapterNumber) : null
      setMeta({ ...m, chapterTitle: bp ? (bp as { title?: string }).title : undefined, createdAt: m.updatedAt ?? m.createdAt })
      const [pending, versionReviews] = await Promise.all([
        ipc.invoke('db:revision-get-pending', m.id, projectKey),
        ipc.invoke('db:review-list', m.id, projectKey),
        refreshChapterFacts([m], projectSession),
      ])
      if (cancelled || !isProjectSessionCurrent(projectSession)) return
      setPendingRevisions(pending)
      setReviews(versionReviews)
      setLoaded(true)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [currentProject, filePath, projectKey, reloadKey])

  useEffect(() => globalEventBus.on('WORKFLOW_COMPLETE', ({ projectSession }) => {
    if (sameProjectSessionContext(projectSession, captureProjectSession(useProjectStore.getState().currentProject))) reload()
  }), [reload])

  const status: DraftStatus = tabDraftStatus ?? meta?.status ?? 'draft'
  const isReadonly = DRAFT_STATUS_INFO[status].readOnly || !resourceWriteAllowed(filePath)

  const activeRuns = useWorkflowStore(s => s.activeRuns)
  const activeChapterRun = activeRuns.find(r =>
    r.projectPath === projectKey
    && r.type === 'chapter_creation'
    && meta
    && r.resourceKeys?.includes(workflowResourceKey('chapter', meta.chapterNumber))
  )
  const isChapterBusy = !!activeChapterRun
  const isDirty = editorTab?.dirty ?? false
  const restoredKey = meta && currentProject?.sessionLease ? restoredPublicationKey(currentProject.sessionLease, meta.id) : null
  const restored = useRestoredPublicationStore(state => (restoredKey ? state[restoredKey] : undefined))
  const finalizationPublication = restored?.publication ?? editorTab?.finalizationPublication
  const finalizationPending = finalizationPublication === 'pending'
  const finalizationConflict = editorTab?.finalizationConflict

  const onBodyChange = (body: string) => {
    currentBodyRef.current = body
    setSaveOutcome('idle')
    useEditorStore.getState().updateTabContent(tabId, body)
  }

  const annotationCommitRef = useRef<Promise<void> | null>(null)

  const save = async (draftContent: string, propagateFailure = false) => {
    await annotationCommitRef.current?.catch(() => undefined)
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    const targetTab = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (
      !targetTab
      || (targetTab.draftStatus && DRAFT_STATUS_INFO[targetTab.draftStatus].readOnly)
      || DRAFT_STATUS_INFO[status].readOnly
    ) return
    const saveSnapshot = {
      content: targetTab.content ?? draftContent,
      contentRevision: targetTab.contentRevision ?? 0,
    }
    setSaving(true)
    setSaveOutcome('idle')
    try {
      const resource = parseResourceUri(filePath)
      if (!resourceWriteAllowed(filePath) || resource?.kind !== 'draft') throw authorError(currentInterfaceLocale(), { note: note('这里的内容是只读的，没有保存。', 'This content is read-only, so it was not saved.', 'この内容は読み取り専用のため、保存していません。') })
      const result = await ipc.invokeWithProjectSession(
        projectSession,
        'db:draft-update-content',
        resource.id,
        saveSnapshot.content,
        countDraftUnits(saveSnapshot.content),
        projectSession.projectPath,
      )
      if (!result.success) throw authorError(currentInterfaceLocale(), titledFallback(SAVE_FAILED, draftWriteFailure(result)))
      if (!isProjectSessionCurrent(projectSession)) return
      const currentTab = useEditorStore.getState().tabs.find(
        tab => tab.id === tabId && tab.projectKey === projectKey,
      )
      if (currentTab) {
        useEditorStore.getState().settleTabSave(currentTab.id, saveSnapshot)
        const settledTab = useEditorStore.getState().tabs.find(tab => tab.id === currentTab.id)
        setSaveOutcome(settledTab?.dirty ? 'idle' : 'saved')
      }
      if (pendingRevisions.length > 0) reload()
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) {
        setSaveOutcome('failed')
        toast.error(failureText(currentInterfaceLocale(), titledFallback(SAVE_FAILED, reasonOf(error))))
      }
      if (propagateFailure) throw error
    } finally {
      if (isProjectSessionCurrent(projectSession)) setSaving(false)
    }
  }

  const annotationTab = () => useEditorStore.getState().tabs.find(
    tab => tab.id === tabId && tab.projectKey === projectKey && (tab.draftId === undefined || tab.draftId === meta?.id),
  )
  const commitAnnotations = (before: string, after: string, annotations: EditorInlineAnnotation[]) => {
    const run = (async () => {
      const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
      const savedTab = annotationTab()
      if (!projectSession || !isProjectSessionPath(projectSession, projectKey) || !meta || !savedTab || typeof savedTab.savedContent !== 'string' || savedTab.content !== before) throw new Error('SOURCE_DRAFT_CHANGED')
      const result = await ipc.invokeWithProjectSession(projectSession, 'db:annotation-commit', { draftId: meta.id, expectedSaved: savedTab.savedContent, before, after, annotations }, projectSession.projectPath)
      if (!result.success) throw new Error(resultFailure(result)?.code ?? 'ANNOTATION_COMMIT_FAILED')
      if (!isProjectSessionCurrent(projectSession)) return
      if (pendingRevisions.length > 0) reload()
      const current = annotationTab()
      if (!current || current.content !== before) return
      onBodyChange(after)
      const updated = annotationTab()
      if (updated) useEditorStore.getState().settleTabSave(tabId, { content: after, contentRevision: updated.contentRevision ?? 0 })
    })()
    annotationCommitRef.current = run
    return run.finally(() => { if (annotationCommitRef.current === run) annotationCommitRef.current = null })
  }

  const exitSaveRef = useRef(save)
  useEffect(() => {
    exitSaveRef.current = save
  })
  useEffect(() => {
    registerEditorExitSaveHandler({
      tabId,
      type: 'chapter',
      projectKey,
      save: () => exitSaveRef.current(currentBodyRef.current, true),
    })
  }, [projectKey, tabId])

  const freezeDraftSourceForAI = async (projectSession: NonNullable<ReturnType<typeof captureProjectSession>>) => {
    if (!meta) return null
    const targetTab = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (!targetTab || (targetTab.draftId !== undefined && targetTab.draftId !== meta.id)) {
      toast.warning(text(
        '草稿已切换，请重新打开后再用 AI。',
        'The draft changed. Reopen it before using AI.',
        '草稿が切り替わりました。開き直してから AI を使ってください。',
      ))
      return null
    }
    const body = targetTab.content ?? currentBodyRef.current
    const sourceDraft = Object.freeze({
      id: meta.id,
      chapterNumber: meta.chapterNumber,
      version: meta.version,
      status: targetTab.draftStatus ?? meta.status,
      contentRevision: targetTab.contentRevision ?? 0,
    })

    if (targetTab.dirty) await save(body, true)
    if (!isProjectSessionCurrent(projectSession)) return null
    return Object.freeze({ body, sourceDraft, saved: targetTab.dirty })
  }

  const isFrozenAISourceCurrent = (
    body: string,
    sourceDraft: FrozenDraftSourceIdentity,
  ): boolean => {
    const currentTab = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (
      !currentTab
      || currentTab.content !== body
      || (currentTab.contentRevision ?? 0) !== sourceDraft.contentRevision
      || (currentTab.draftId !== undefined && currentTab.draftId !== sourceDraft.id)
      || (currentTab.chapterNumber !== undefined && currentTab.chapterNumber !== sourceDraft.chapterNumber)
      || (currentTab.draftStatus !== undefined && currentTab.draftStatus !== sourceDraft.status)
    ) {
      toast.warning(text(
        '确认后正文已变化，本次 AI 操作未启动',
        'The draft changed after confirmation, so the AI action was not started.',
        '確認後に本文が変わったため、今回のAI操作は開始していません。',
      ))
      return false
    }
    return true
  }

  const explainIfOccupied = (
    definition: Pick<WorkflowDefinition, 'projectPath' | 'resourceKeys' | 'readResourceKeys'>,
    action: OccupiedAction,
    draftSaved = false,
  ): boolean => {
    const run = useWorkflowStore.getState().getResourceConflict(definition)
    if (run && meta) explainChapterOccupied(run, meta.chapterNumber, action, text, draftSaved)
    return Boolean(run)
  }

  const refine = async (userRefinePrompt: string) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !currentProject || !meta || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    try {
      if (explainIfOccupied({ projectPath: projectSession.projectPath, ...draftAIResourceClaims(meta.chapterNumber) }, 'refine')) return
      const source = await freezeDraftSourceForAI(projectSession)
      if (!source || !isProjectSessionCurrent(projectSession)) return
      const { createRefineOnlyWorkflow } = await import('../../services/workflows/chapter-workflow')
      if (!isProjectSessionCurrent(projectSession)) return
      if (!isFrozenAISourceCurrent(source.body, source.sourceDraft)) return

      const definition = createRefineOnlyWorkflow({
        projectPath: projectSession.projectPath,
        chapterNumber: meta.chapterNumber,
        chapterTitle: meta.chapterTitle ?? '未知标题',
        draftPath: filePath,
        draftContent: source.body,
        sourceDraft: source.sourceDraft,
        userRefinePrompt: userRefinePrompt.trim() || undefined,
      }, projectSession)
      if (explainIfOccupied(definition, 'refine', source.saved)) return
      useWorkflowStore.getState().startWorkflow(definition, false)
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('修稿启动失败', 'Could not start AI revision.', '改稿を開始できませんでした。'), reasonOf(e))))
    }
  }

  const review = async (reviewFocus: string | undefined) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !currentProject || !meta || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    try {
      if (explainIfOccupied({ projectPath: projectSession.projectPath, ...draftAIResourceClaims(meta.chapterNumber) }, 'review')) return
      const source = await freezeDraftSourceForAI(projectSession)
      if (!source || !isProjectSessionCurrent(projectSession)) return
      const { createReviewOnlyWorkflow } = await import('../../services/workflows/chapter-workflow')
      if (!isProjectSessionCurrent(projectSession)) return
      if (!isFrozenAISourceCurrent(source.body, source.sourceDraft)) return

      const definition = createReviewOnlyWorkflow({
        projectPath: projectSession.projectPath,
        chapterNumber: meta.chapterNumber,
        chapterTitle: meta.chapterTitle ?? '未知标题',
        draftPath: filePath,
        draftContent: source.body,
        sourceDraft: source.sourceDraft,
        reviewFocus,
      }, projectSession)
      if (explainIfOccupied(definition, 'review', source.saved)) return
      useWorkflowStore.getState().startWorkflow(definition, false)
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('审稿启动失败', 'Could not start AI review.', 'レビューを開始できませんでした。'), reasonOf(e))))
    }
  }

  const canFinalize = Boolean(projectMatches && currentProject && meta && !isChapterBusy && !finalizationConflict && !finalizationPending)

  const requestFinalize = (openConfirm: () => void) => {
    if (meta && explainIfOccupied({ projectPath: projectKey, ...finalizeResourceClaims(meta.chapterNumber) }, 'finalize')) return
    openConfirm()
  }

  const finalize = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!canFinalize || !currentProject || !meta || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    try {
      const { createFinalizeWorkflow } = await import('../../services/workflows/chapter-workflow')
      if (!isProjectSessionCurrent(projectSession)) return
      const targetTab = useEditorStore.getState().tabs.find(
        tab => tab.id === tabId && tab.projectKey === projectKey,
      )
      if (!targetTab) {
        throw authorError(currentInterfaceLocale(), { note: note('当前草稿或项目会话已失效，无法冻结定稿内容', 'The draft or project session is no longer available.', '草稿またはプロジェクトのセッションが無効になったため、定稿の内容を固定できません。') })
      }
      const snapshot = captureFinalizationSnapshot({
        tab: {
          ...targetTab,
          draftId: targetTab.draftId ?? meta.id,
          chapterNumber: targetTab.chapterNumber ?? meta.chapterNumber,
          content: targetTab.content ?? currentBodyRef.current,
        },
        projectSession,
        chapterTitle: meta.chapterTitle ?? '未知标题',
      })
      if (!isProjectSessionCurrent(projectSession)) return
      const definition = createFinalizeWorkflow({
        projectPath: projectSession.projectPath,
        chapterNumber: meta.chapterNumber,
        chapterTitle: meta.chapterTitle ?? '未知标题',
        draftPath: filePath,
        draftContent: snapshot.content,
        snapshot,
      }, projectSession)
      if (explainIfOccupied(definition, 'finalize')) return
      useEditorStore.setState(state => ({
        tabs: state.tabs.map(tab => tab.id === snapshot.tabId && tab.projectKey === snapshot.projectPath
          ? {
              ...tab,
              draftId: snapshot.draftId,
              chapterNumber: snapshot.chapterNumber,
              projectSessionLease: snapshot.projectSession.leaseId,
              finalizationConflict: undefined,
            }
          : tab),
      }))

      if (!isProjectSessionCurrent(projectSession)) return
      useWorkflowStore.getState().startWorkflow(definition, false)
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('定稿启动失败', 'Could not start finalization.', '定稿を開始できませんでした。'), caughtFailure(e))))
    }
  }

  const retryManuscriptPublication = useCallback(async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    const finalizationId = restored?.finalizationId ?? useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )?.finalizationId
    if (!finalizationId) return
    try {
      const result = await retryFinalizationPublication(finalizationId, projectSession)
      if (!isProjectSessionCurrent(projectSession)) return
      if (!result.success) {
        throw authorError(currentInterfaceLocale(), titledFallback(note('实体稿发布仍未完成', 'Manuscript publication is not complete.', '原稿ファイルの公開がまだ完了していません。'), result.failure))
      }
      useEditorStore.setState(state => ({
        tabs: state.tabs.map(tab => tab.id === tabId
          && tab.projectKey === projectKey
          && tab.finalizationId === finalizationId
          ? { ...tab, finalizationPublication: 'published' }
          : tab),
      }))
      if (meta) markRestoredPublished(projectSession.leaseId, meta.id, finalizationId)
      toast.success(text('实体稿已发布', 'Manuscript published', '原稿ファイルを公開しました。'))
    } catch (error) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('实体稿发布失败', 'Could not publish the manuscript.', '原稿ファイルを公開できませんでした。'), caughtFailure(error))))
    }
  }, [currentProject, meta, projectKey, restored, tabId, text])

  const repairFinalize = useCallback(async (stepKey?: string) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !currentProject || !meta || isChapterBusy || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    try {
      const guard = await guardRepairPostProcess(meta.chapterNumber, projectKey, projectSession)
      if (!isProjectSessionCurrent(projectSession)) return
      if (!guard.ok) {
        toast.error(guard.note ? failureText(currentInterfaceLocale(), { note: guard.note }) : text('无法执行修复', 'Could not run the repair.', '修復を実行できません。'))
        return
      }
      const { createRepairFinalizeWorkflow } = await import('../../services/workflows/chapter-workflow')
      if (!isProjectSessionCurrent(projectSession)) return
      useWorkflowStore.getState().startWorkflow(
        createRepairFinalizeWorkflow(meta.chapterNumber, projectSession.projectPath, projectSession, stepKey),
        false,
      )
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('修复启动失败', 'Could not start the repair.', '修復を開始できませんでした。'), caughtFailure(e))))
    }
  }, [currentProject, isChapterBusy, meta, projectKey, projectMatches, text])

  const openPendingRevision = async (rev: RevisionMeta) => {
    const request = mergeReads.current.begin()
    const projectSession = captureProjectSession(currentProject)
    if (!meta || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    const targetTab = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (!targetTab || targetTab.dirty) {
      toast.warning(text(
        '当前正文有未保存修改，请先保存并重新打开修订对比',
        'The draft has unsaved changes. Save it and reopen the revision comparison.',
        '本文に未保存の変更があります。保存してから改稿の比較を開き直してください。',
      ))
      return
    }
    const targetSnapshot = {
      content: targetTab.content ?? content,
      contentRevision: targetTab.contentRevision ?? 0,
    }
    const revPath = formatResourceUri({ kind: 'revision', id: rev.id })

    const [currentSavedContent, revision] = await Promise.all([
      readResourceContent(filePath, projectSession),
      ipc.invokeWithProjectSession(projectSession, 'db:revision-get-full', rev.id, projectKey),
    ])
    if (!isProjectSessionCurrent(projectSession) || !mergeReads.current.isLatest(request)) return
    if (!revision) return
    const currentTarget = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (
      !currentTarget
      || currentTarget.dirty
      || currentTarget.content !== targetSnapshot.content
      || (currentTarget.contentRevision ?? 0) !== targetSnapshot.contentRevision
    ) {
      toast.warning(text(
        '读取修订期间正文已变化，请保存后重新打开修订对比',
        'The draft changed while the revision was loading. Save it and reopen the comparison.',
        '改稿を読み込む間に本文が変わりました。保存してから改稿の比較を開き直してください。',
      ))
      return
    }

    const source = revision.sourceDraft
    const staleReason = !source
      ? text(
          '旧修订稿缺少生成时源稿，修订仍可查看但不能合并。',
          'This legacy revision has no generation source. It remains viewable but cannot be merged.',
          'この改稿には生成時の元の原稿がありません。改稿の閲覧はできますが、マージはできません。',
        )
      : !isRevisionSourceCurrent(source, { ...meta, status: currentTarget.draftStatus ?? meta.status, content: currentSavedContent })
        ? text(
            '当前草稿已不是该修订稿的生成时源稿，修订仍可查看但不能合并。',
            'The current draft no longer matches this revision’s generation source. It remains viewable but cannot be merged.',
            '現在の草稿はこの改稿を生成したときの原稿と異なります。改稿の閲覧はできますが、マージはできません。',
          )
        : null

    setMergeData({
      originalContent: source?.content ?? '',
      modifiedContent: revision.content,
      revisionPath: revPath,
      choicesKey: mergeChoicesKey(projectSession.projectId, rev.id),
      targetSnapshot,
      staleReason,
    })
  }

  const completeMerge = async (mergedText: string): Promise<boolean> => {
    const projectSession = captureProjectSession(currentProject)
    if (!meta || !mergeData || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return false
    if (mergeData.staleReason) {
      toast.warning(mergeData.staleReason)
      return false
    }
    const currentTarget = useEditorStore.getState().tabs.find(
      tab => tab.id === tabId && tab.projectKey === projectKey,
    )
    if (
      !currentTarget
      || currentTarget.dirty
      || currentTarget.content !== mergeData.targetSnapshot.content
      || (currentTarget.contentRevision ?? 0) !== mergeData.targetSnapshot.contentRevision
    ) {
      toast.warning(text(
        '打开对比后正文已变化，未提交修订；请保存后重新打开',
        'The draft changed after the comparison opened. The revision was not committed; save and reopen it.',
        '比較を開いた後に本文が変わったため、改稿は反映されていません。本文を保存してから開き直してください。',
      ))
      return false
    }

    try {
      const { useDraftStore } = await import('../../stores/draft-store')
      const result = await useDraftStore.getState().applyMergedRevision(
        meta.chapterNumber,
        filePath,
        mergeData.revisionPath,
        mergedText,
        mergeData.originalContent,
        projectKey,
        projectSession,
      )

      if (!isProjectSessionCurrent(projectSession)) return false
      if (result.success) {
        closeMerge()
        forgetMergeChoices(mergeData.choicesKey)
        setMeta(prev => prev ? { ...prev, status: 'revised' } : prev)
        useEditorStore.setState(state => ({
          tabs: state.tabs.map(tab => tab.id === tabId && tab.projectKey === projectKey && tab.draftStatus !== undefined
            ? { ...tab, draftStatus: 'revised' }
            : tab),
        }))
        toast.success(text('合并完成，草稿已更新', 'Merge complete. The draft is updated.', 'マージが完了し、草稿を更新しました。'))
        if (result.postCommitError) toast.warning(text(
          '合并已持久化，但自动复验未启动；请从审稿报告重试。',
          'The merge is durable, but the automatic recheck did not start. Retry it from the review report.',
          'マージは保存されましたが、自動の再検証を開始できませんでした。レビューレポートから再試行してください。',
        ))
        reload()
        return true
      }
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('合并失败', 'Could not merge the revision.', 'マージできませんでした。'), result.failure)))
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return false
      toast.error(failureText(currentInterfaceLocale(), titledFailure(note('合并出错', 'An error occurred while merging the revision.', 'マージ中にエラーが発生しました。'), reasonOf(e))))
    }
    return false
  }

  const discardRevisions = async (ids: readonly number[]) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    const discardFailed = (because: Failure | undefined) => {
      if (isProjectSessionCurrent(projectSession)) toast.error(failureText(currentInterfaceLocale(), titledFailure(note('丢弃修稿失败', 'Could not discard the revision.', '改稿を破棄できませんでした。'), because)))
    }
    try {
      for (const id of ids) {
        const result = await ipc.invokeWithProjectSession(projectSession, 'db:revision-mark-discarded', id, projectSession.projectPath)
        if (!result.success) {
          discardFailed(resultFailure(result))
          break
        }
        forgetMergeChoices(mergeChoicesKey(projectSession.projectId, id))
      }
    } catch (error) {
      discardFailed(reasonOf(error))
    }
    if (isProjectSessionCurrent(projectSession)) reload()
  }

  return {
    meta, status, isReadonly, isChapterBusy, isDirty, finalizationPublication, finalizationPending, finalizationConflict,
    pendingRevisions, reviews, loaded, reload,
    saving, saveOutcome, currentBodyRef, onBodyChange, save, commitAnnotations,
    refine, review, canFinalize, requestFinalize, finalize, retryManuscriptPublication, repairFinalize,
    mergeData, closeMerge, openPendingRevision, completeMerge, discardRevisions,
  }
}
