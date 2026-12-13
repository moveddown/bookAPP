import { LegacyRosterRecoveryPanel } from './LegacyRosterRecoveryPanel'
import { resourceWriteAllowed } from '../../shared/project-paths'
import { useState, useCallback, useRef, useEffect } from 'react'
import { Save, RefreshCw, Sparkles, Loader2, AlertTriangle, FileText } from 'lucide-react'
import { renderIcon } from '../panels/sidebar/sidebar-icons'

import { registerEditorExitSaveHandler, useEditorStore, type PlanningRecoverySaveSnapshot } from '../../stores/editor-store'
import ArchitectureConfirmDialog from '../dialogs/ArchitectureConfirmDialog'
import { ARCH_STEP_NAMES, archSectionHasContent, judgeArchCore, type ArchStepKey } from '../../services/architecture-step-selection'
import { Button } from '../ui/Button'
import { ipc } from '../../services/ipc-client'
import { requireIpcSuccess } from '../../services/ipc-result'
import { CORE_FIELD_MAP, parseCoreField } from '../../services/resource-protocol'
import { appErrorMessage, authorError } from '../../i18n/app-errors'
import { toast } from '../ui/Toast'
import { CharacterCardImportButton } from '../characters/CharacterCardImportButton'
import CodeMirrorEditor from './CodeMirrorEditor'
import { SaveFeedback, type SaveOutcome } from './save-feedback'
import { useProjectStore } from '../../stores/project-store'
import { activeInterfaceLocale, currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { draftUnitsText } from '../../shared/draft-units'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { useDraftUnits } from '../../hooks/useDraftUnits'
import { launchCreativeWorkflow } from '../../services/workflows/creative-workflow-launcher'
import { createArchitectureWorkflow } from '../../services/workflows/architecture-workflow'
import { validPlotOutlineAuthorPrefix, withPlotOutlineCoverageNote, type PlotOutlineRangeSource } from '../../shared/plot-outline-contract'
import { useWorkflowStore } from '../../stores/workflow-store'
import { outlineProgress } from '../../shared/plot-outline-checkpoint'
import { archOutlineSource, readArchCheckpoint } from '../../services/architecture-service'
import { Notice } from '../ui/Notice'
import { PlanningRecoveryFrame } from '../stage/PlanningRecoveryFrame'
import { outlineRecoveryView } from './outline-recovery-view'
import { globalEventBus } from '../../shared/event-bus'
import {
  ARCH_REFRESH_BLOCKED_MESSAGE,
  ARCH_PROJECT_MISMATCH_MESSAGE,
  ArchReloadGate,
  archEditStoreAction,
  decideArchExternalRefresh,
  didArchSaveSettle,
  hasUnsavedArchEdit,
  isArchProjectCurrent,
  reassertBlockedArchEdit,
  shouldRefreshArchOnWorkflowComplete,
  writeArchEditState,
} from './arch-file-refresh-policy'
import {
  canExplicitlyRepairCharacterRoster,
  getCharacterRosterRepairPresentation,
} from './character-roster-repair-state'
import { useCharacterRosterRepair } from './use-character-roster-repair'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../project-session-gate'
import { note } from '../../shared/failure'


const ARCH_META: Record<ArchStepKey, { iconName: string; view: readonly [string, string, string]; desc: string; descEn: string; descJa: string }> = {
  premise: { iconName: 'target', view: ARCH_STEP_NAMES.premise, desc: 'Logline、核心冲突、金手指定位', descEn: 'Logline, central conflict, and story hook', descJa: 'ログライン、中心となる対立、主人公の強みの位置づけ' },
  characters: { iconName: 'users', view: ['角色名单全文', 'Cast as text', '登場人物一覧の全文'], desc: '角色弧光、关系网、矛盾交织', descEn: 'Character arcs, relationships, and conflicts', descJa: '人物の成長、関係の広がり、絡み合う対立' },
  worldbuilding: { iconName: 'globe', view: ARCH_STEP_NAMES.worldbuilding, desc: '核心规则、阶层断层、深层危机', descEn: 'Core rules, social divides, and deeper crises', descJa: '基本ルール、階層間の隔たり、潜在的な危機' },
  synopsis: { iconName: 'map', view: ARCH_STEP_NAMES.synopsis, desc: '三幕式情节骨架', descEn: 'Three-act story structure', descJa: '三幕構成のプロットの骨組み' },
}

function castTextForView(markdown: string): string {
  return markdown.replace(/^# (?:角色图谱|Character graph)\n+/u, '')
}

function detectStepKey(filePath: string): ArchStepKey | null {
  const field = parseCoreField(filePath)
  const coreKey = Object.keys(CORE_FIELD_MAP).find(key => CORE_FIELD_MAP[key] === field)
  if (coreKey) return coreKey as ArchStepKey
  if (filePath.endsWith('premise.md')) return 'premise'
  if (filePath.endsWith('characters.md')) return 'characters'
  if (filePath.endsWith('worldbuilding.md')) return 'worldbuilding'
  if (filePath.endsWith('synopsis.md')) return 'synopsis'
  return null
}

interface Props {
  tabId: string
  filePath: string
  projectKey: string
  content: string
  savedContent: string
}

export default function ArchFileViewer(props: Props) {
  const currentProject = useProjectStore(s => s.currentProject)
  const projectSession = captureProjectSession(currentProject)
  const sessionKey = projectSession && isProjectSessionPath(projectSession, props.projectKey)
    ? `${projectSession.projectId}:${projectSession.leaseId}`
    : `inactive:${props.projectKey}`

  return <ArchFileViewerSession key={sessionKey} {...props} />
}

function ArchFileViewerSession({
  tabId,
  filePath,
  projectKey,
  content: initialContent,
  savedContent: initialSavedContent,
}: Props) {
  const stepKey = detectStepKey(filePath)
  const isCharacterProjection = stepKey === 'characters'
  const meta = stepKey ? ARCH_META[stepKey] : null
  const currentProject = useProjectStore(s => s.currentProject)
  const text = useLocaleStore(s => s.text)
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const draftUnits = useDraftUnits()
  const recoveryTab = useEditorStore(s => s.tabs.find(tab => tab.id === tabId && tab.planningRecovery))
  const [recovery, setRecovery] = useState(recoveryTab?.planningRecovery)
  const [authorEnd, setAuthorEnd] = useState(String(recoveryTab?.planningSaveEnd ?? ''))
  const [recoveryError, setRecoveryError] = useState('')
  const [continuing, setContinuing] = useState(false)
  const recoverySession = useRef(captureProjectSession(currentProject))
  const authorEndRef = useRef(authorEnd)
  const recoveryRef = useRef(recovery)
  const hasRecovery = Boolean(recoveryTab)
  const currentProjectKey = currentProject?.path
  const projectMatches = isArchProjectCurrent(projectKey, currentProjectKey)
  const planningTarget = (count: number) => draftUnitsText(count, resolveWritingLanguage(recovery?.plotOutline?.sourceExpected.writingLanguage), interfaceLocale)

  const refreshRecovery = useCallback(async () => {
    const session = recoverySession.current
    const original = recoveryTab?.planningRecovery
    if (!session || !original || !isProjectSessionCurrent(session)) return
    const next = await ipc.invokeWithProjectSession(session, 'generation:read-context', { handle: original.handle })
    if (isProjectSessionCurrent(session)) { recoveryRef.current = next; setRecovery(next) }
    return next
  }, [recoveryTab?.planningRecovery])
  useEffect(() => {
    if (!hasRecovery) return
    void refreshRecovery().catch(error => setRecoveryError(appErrorMessage(currentInterfaceLocale(), error)))
  }, [hasRecovery, refreshRecovery])

  const savedContentRef = useRef(initialSavedContent)
  const currentContentRef = useRef(initialContent)
  const [editorContent, setEditorContent] = useState(initialContent)

  const [saving, setSaving] = useState(false)
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome>('idle')
  const [loading, setLoading] = useState(false)
  const [showDialog, setShowDialog] = useState(false)
  const [checkingArch, setCheckingArch] = useState(false)
  const [fullArchStatus, setFullArchStatus] = useState<Record<string, boolean>>({})
  const [fullArchConfirmed, setFullArchConfirmed] = useState<Record<string, boolean>>({})
  const [synopsisSource, setSynopsisSource] = useState<PlotOutlineRangeSource>({ synopsis: '', totalChapters: 0, writingLanguage: 'zh-CN' })
  const lastCompletedArchitectureRunRef = useRef<string | null>(null)
  const [refreshBlockedMessage, setRefreshBlockedMessage] = useState<string | null>(null)
  const reloadGateRef = useRef(new ArchReloadGate())

  const isArchRunning = useWorkflowStore(s => s.isTypeRunning('architecture_generation'))
  const {
    snapshot: rosterSnapshot,
    repairError: rosterRepairError,
    isRepairing: extracting,
    refresh: loadCharacterRosterStatus,
    migrate: handleRepairCharacterRoster,
  } = useCharacterRosterRepair({ projectKey, enabled: isCharacterProjection })

  const [charCount, setCharCount] = useState(0)

  const [isDirty, setIsDirty] = useState(initialContent !== initialSavedContent)
  const visibleBlockedMessage = projectMatches
    ? refreshBlockedMessage
    : ARCH_PROJECT_MISMATCH_MESSAGE

  useEffect(() => {
    if (!projectMatches) return
    const decision = decideArchExternalRefresh({
      savedContent: savedContentRef.current,
      currentContent: currentContentRef.current,
    }, initialContent)
    if (decision.kind === 'blocked') {
      reassertBlockedArchEdit(
        useEditorStore.getState(),
        tabId,
        currentContentRef.current,
      )
      setRefreshBlockedMessage(ARCH_REFRESH_BLOCKED_MESSAGE)
      return
    }
    if (decision.kind === 'apply') {
      reloadGateRef.current.invalidate()
      setLoading(false)
      savedContentRef.current = initialContent
      currentContentRef.current = initialContent
      setEditorContent(initialContent)
      setIsDirty(false)
      setRefreshBlockedMessage(null)
    }
  }, [initialContent, projectMatches, tabId])


  const handleChange = useCallback((md: string) => {
    if (isCharacterProjection) return
    reloadGateRef.current.invalidate()
    setLoading(false)
    setSaveOutcome('idle')
    currentContentRef.current = md
    const storeAction = archEditStoreAction({
      savedContent: savedContentRef.current,
      currentContent: md,
    })
    const dirty = storeAction === 'update-dirty'
    setIsDirty(dirty)
    writeArchEditState(useEditorStore.getState(), tabId, md, storeAction)
  }, [isCharacterProjection, tabId])

  const handleSave = useCallback(async (md: string, propagateFailure = false) => {
    if (isCharacterProjection) return
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) {
      return
    }
    reloadGateRef.current.invalidate()
    setLoading(false)
    setSaving(true)
    setSaveOutcome('idle')
    const savedSnapshot = useEditorStore.getState().tabs.find(tab => tab.id === tabId)
    let submittedSnapshot = { content: md, contentRevision: savedSnapshot?.contentRevision ?? 0 }
    try {
      if (!resourceWriteAllowed(filePath)) throw authorError(currentInterfaceLocale(), { note: note('这里的内容是只读的，没有保存。', 'This content is read-only, so it was not saved.', 'この内容は読み取り専用のため、保存していません。') })
      if (recoveryRef.current) {
        const original = recoveryRef.current
        const session = recoverySession.current
        if (!session || !isProjectSessionCurrent(session)) throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，请重新打开恢复稿', 'The project session changed. Reopen the recovery draft.', 'プロジェクトのセッションが切り替わりました。復元稿を開き直してください。') })
        const fresh = await ipc.invokeWithProjectSession(session, 'generation:read-context', { handle: original.handle })
        const progress = original.plotOutline
        const candidate = fresh.plotOutlineRecovery
        const tab = useEditorStore.getState().tabs.find(tab => tab.id === tabId)
        const operationId = tab?.planningSaveOperationId
        if (!progress || !candidate || !operationId || candidate.leaseEpoch !== session.leaseId) throw authorError(currentInterfaceLocale(), { note: note('恢复内容暂时无法读取，请重新打开恢复稿', 'Recovery content is unavailable. Reopen the recovery draft.', '復元内容を読み込めません。復元稿を開き直してください。') })
        const pending = tab?.planningSaveSnapshot
        if (pending?.status === 'saved' || candidate.saved && !pending) throw authorError(currentInterfaceLocale(), { note: note('本次恢复已保存，后续修改仅供复制。', 'This recovery is saved. Further edits can only be copied.', 'この復元は保存済みです。以降の編集はコピー用です。') })
        if (candidate.writeState.kind !== 'ready' && !candidate.saved) throw authorError(currentInterfaceLocale(), { note: note('当前无法保存，请等待生成结束或检查来源变化', 'Wait for generation to finish or check changed sources before saving.', '今は保存できません。生成の終了を待つか、元の内容の変更を確認してください。') })
        let submission = pending
        if (!submission) {
          const committedRange = { from: progress.range.from, to: Number(authorEndRef.current) }
          let synopsis = md.trimEnd()
          if (!validPlotOutlineAuthorPrefix(synopsis, progress, committedRange)) synopsis = withPlotOutlineCoverageNote(synopsis, committedRange.to, progress, tab.planningRecovery?.plotOutline)
          if (!validPlotOutlineAuthorPrefix(synopsis, progress, committedRange)) throw authorError(currentInterfaceLocale(), { note: note('请保留连续完整章节，并移除所选保存终点之后的未完成内容。原有范围外内容和文末的分批说明须保持不变。', 'Keep complete consecutive chapters and remove incomplete content after the selected ending chapter. Preserve the original content outside this range and the batch note at the end.', '連続した完全な章を残し、選んだ保存終点より後の未完成の内容を削除してください。元の範囲外の内容と末尾の分割生成メモは変えないでください。') })
          submission = {
            ...submittedSnapshot, status: 'pending', channel: 'db:project-core-synopsis-commit',
            request: { synopsis, expected: progress.sourceExpected,
              authorRecovery: { sourceHandle: candidate.sourceHandle, leaseEpoch: candidate.leaseEpoch, operationId, committedRange } },
          } satisfies PlanningRecoverySaveSnapshot
          useEditorStore.getState().setPlanningSaveSnapshot(tabId, submission)
        }
        if (submission.channel !== 'db:project-core-synopsis-commit') throw new Error('INVALID_PLANNING_SAVE_CHANNEL')
        const result = await ipc.invokeWithProjectSession(session, 'db:project-core-synopsis-commit', {
          ...submission.request, authorRecovery: { ...submission.request.authorRecovery, leaseEpoch: candidate.leaseEpoch },
        }, projectKey)
        if (!result.success && !pending && isProjectSessionCurrent(session)) useEditorStore.getState().setPlanningSaveSnapshot(tabId, undefined)
        requireIpcSuccess(result, ['保存恢复大纲', 'save the recovered outline', '復元したアウトラインの保存'])
        if (!isProjectSessionCurrent(session)) return
        submittedSnapshot = { ...submission, content: submission.request.synopsis }
        const currentTab = useEditorStore.getState().tabs.find(tab => tab.id === tabId)
        if (submission.content !== submittedSnapshot.content && currentTab?.content === submission.content
          && (currentTab.contentRevision ?? 0) === submission.contentRevision && currentContentRef.current === submission.content) {
          currentContentRef.current = submittedSnapshot.content
          setEditorContent(submittedSnapshot.content)
          useEditorStore.getState().syncTabContent(tabId, submittedSnapshot.content)
          submittedSnapshot.contentRevision = useEditorStore.getState().tabs.find(tab => tab.id === tabId)?.contentRevision ?? 0
        }
        useEditorStore.getState().setPlanningSaveSnapshot(tabId, { ...submission, status: 'saved' })
        setRecoveryError('')
      } else {
        const dbField = parseCoreField(filePath)
        if (!dbField) throw authorError(currentInterfaceLocale(), { note: note('这里的内容是只读的，没有保存。', 'This content is read-only, so it was not saved.', 'この内容は読み取り専用のため、保存していません。') })
        requireIpcSuccess(await ipc.invokeWithProjectSession(
          projectSession,
          'db:project-core-update',
          { [dbField]: md },
          projectSession.projectPath,
        ), ['保存架构文件', 'save the architecture file', '物語の構成の保存'])
      }
      if (isProjectSessionCurrent(projectSession)) {
        reloadGateRef.current.invalidate()
        setLoading(false)
        const savedContent = submittedSnapshot.content
        savedContentRef.current = savedContent
        if (recoveryRef.current) useEditorStore.getState().settleTabSave(tabId, submittedSnapshot)
        const settled = recoveryRef.current
          ? !useEditorStore.getState().tabs.find(tab => tab.id === tabId)?.dirty
          : didArchSaveSettle(savedContent, currentContentRef.current)
        if (settled) {
          setIsDirty(false)
          setRefreshBlockedMessage(null)
          if (!recoveryRef.current) useEditorStore.getState().markTabSaved(tabId, savedContent)
          setSaveOutcome('saved')
        } else {
          setIsDirty(true)
          if (!recoveryRef.current) useEditorStore.getState().updateTabContent(tabId, currentContentRef.current)
          setSaveOutcome('idle')
        }
        if (recoveryRef.current) await refreshRecovery()
      }
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) {
        if (recoveryRef.current) setRecoveryError(appErrorMessage(currentInterfaceLocale(), error))
        setSaveOutcome('failed')
        toast.error(appErrorMessage(currentInterfaceLocale(), error))
      }
      if (propagateFailure) throw error
    } finally {
      if (isProjectSessionCurrent(projectSession)) setSaving(false)
    }
  }, [filePath, isCharacterProjection, projectKey, tabId, refreshRecovery])

  useEffect(() => {
    if (isCharacterProjection) return
    registerEditorExitSaveHandler({
      tabId,
      type: 'arch-file',
      projectKey,
      save: () => handleSave(currentContentRef.current, true),
    })
  }, [handleSave, isCharacterProjection, projectKey, tabId])

  const handleReload = useCallback(async () => {
    if (recoveryRef.current) {
      try {
        await refreshRecovery()
        setRecoveryError('')
      } catch (error) {
        setRecoveryError(appErrorMessage(currentInterfaceLocale(), error))
      }
      return
    }
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) {
      return
    }
    if (hasUnsavedArchEdit({
      savedContent: savedContentRef.current,
      currentContent: currentContentRef.current,
    })) {
      reassertBlockedArchEdit(
        useEditorStore.getState(),
        tabId,
        currentContentRef.current,
      )
      setRefreshBlockedMessage(ARCH_REFRESH_BLOCKED_MESSAGE)
      return
    }

    const reloadToken = reloadGateRef.current.begin()
    setLoading(true)
    try {
      let newContent = ''
      if (filePath.startsWith('ai-novel://core/')) {
        const core = await ipc.invokeWithProjectSession(
          projectSession,
          'db:project-core-get',
          projectSession.projectPath,
        )
        const dbField = parseCoreField(filePath)
        newContent = dbField && core
          ? String(core[dbField as keyof typeof core] ?? '')
          : ''
      } else {
        console.warn('[ArchFileViewer] 非预期的物理路径刷新:', filePath)
        const res = await ipc.invokeWithProjectSession(
          projectSession,
          'fs:read-file',
          filePath,
          projectSession.projectPath,
        )
        if (res.success) newContent = res.content
      }
      const currentTab = useEditorStore.getState().tabs.find(tab => tab.id === tabId)
      if (
        !reloadGateRef.current.isCurrent(reloadToken)
        || !isProjectSessionCurrent(projectSession)
        || currentTab?.projectKey !== projectKey
      ) {
        return
      }
      const decision = decideArchExternalRefresh({
        savedContent: savedContentRef.current,
        currentContent: currentContentRef.current,
      }, newContent)
      if (decision.kind === 'blocked') {
        reassertBlockedArchEdit(
          useEditorStore.getState(),
          tabId,
          currentContentRef.current,
        )
        setRefreshBlockedMessage(ARCH_REFRESH_BLOCKED_MESSAGE)
        return
      }
      if (decision.kind === 'apply') {
        savedContentRef.current = decision.content
        currentContentRef.current = decision.content
        setEditorContent(decision.content)
        setIsDirty(false)
        setRefreshBlockedMessage(null)
        useEditorStore.getState().markTabSaved(tabId, decision.content)
      }
    } catch (error) {
      if (
        reloadGateRef.current.isCurrent(reloadToken)
        && isProjectSessionCurrent(projectSession)
      ) {
        console.warn('[ArchFileViewer] 架构文档刷新失败:', error)
      }
    } finally {
      if (reloadGateRef.current.isCurrent(reloadToken) && isProjectSessionCurrent(projectSession)) {
        setLoading(false)
      }
    }
  }, [filePath, projectKey, tabId, refreshRecovery])

  useEffect(() => {
    const reloadGate = reloadGateRef.current
    return () => {
      reloadGate.invalidate()
    }
  }, [])

  useEffect(() => {
    return globalEventBus.on('WORKFLOW_COMPLETE', (payload) => {
      const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
      if (!projectSession || !isProjectSessionCurrent(projectSession)) return
      if (!shouldRefreshArchOnWorkflowComplete(
        payload,
        projectSession,
        lastCompletedArchitectureRunRef.current,
      )) return
      lastCompletedArchitectureRunRef.current = payload.runId
      void handleReload()
      void loadCharacterRosterStatus()
    })
  }, [handleReload, loadCharacterRosterStatus, projectKey])

  const handleConfirm = async (
    selectedSteps: ArchStepKey[],
    stepGuidance: Record<string, string>,
    synopsisRange?: { from: number; to: number },
    targetUnits?: number,
  ) => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey) || !isProjectSessionCurrent(projectSession)) {
      throw authorError(currentInterfaceLocale(), { note: note('项目会话已切换，未启动架构生成', 'The project session changed, so architecture generation did not start.', 'プロジェクトのセッションが切り替わったため、構成の生成を開始しませんでした。') })
    }
    await launchCreativeWorkflow({
      workflow: 'generate_architecture',
      selectedSteps,
      stepGuidance,
      synopsisRange,
      targetUnits,
    }, projectSession)
  }

  const handleOpenDialog = async () => {
    const projectSession = captureProjectSession(currentProject)
    if (!stepKey || !projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) {
      return
    }
    setCheckingArch(true)
    try {
      const core = await ipc.invokeWithProjectSession(
        projectSession,
        'db:project-core-get',
        projectSession.projectPath,
      )
      if (!isProjectSessionCurrent(projectSession)) return
      const source = archOutlineSource(core, currentProject?.novelConfig)
      const [checkpoint, roster] = await Promise.all([
        readArchCheckpoint(projectSession),
        ipc.invokeWithProjectSession(projectSession, 'db:character-roster-read', projectSession.projectPath),
      ])
      if (!isProjectSessionCurrent(projectSession)) return
      const judged = judgeArchCore(core, outlineProgress(source.synopsis, checkpoint, source.writingLanguage, source.totalChapters).kind)
      const rosterReady = roster.status === 'ready'
      const status: Record<string, boolean> = { ...judged.hasContent, characters: rosterReady }
      const confirmed: Record<string, boolean> = { ...judged.confirmed, characters: rosterReady }
      if (archSectionHasContent(currentContentRef.current)) status[stepKey] = true
      setFullArchStatus(status)
      setFullArchConfirmed(confirmed)
      setSynopsisSource(source)
      setShowDialog(true)
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) {
        console.warn('[ArchFileViewer] 检查架构状态失败:', error)
      }
    } finally {
      if (isProjectSessionCurrent(projectSession)) setCheckingArch(false)
    }
  }

  const continuePlanning = async () => {
    if (continuing || saving) return
    setContinuing(true)
    try {
      const next = await refreshRecovery()
      const continuation = next?.planningContinuation
      const session = recoverySession.current
      if (!session || !isProjectSessionCurrent(session) || !continuation?.remainingRange
        || !['ready', 'continued'].includes(continuation.state)) throw authorError(currentInterfaceLocale(), { note: note('当前不能继续，请先保存完整章节或等待生成结束', 'Save completed chapters or wait for generation to finish before continuing.', '今は続行できません。完成した章を保存するか、生成の終了を待ってください。') })
      await useWorkflowStore.getState().startWorkflow(createArchitectureWorkflow({
        projectPath: projectKey, projectSession: session, selectedSteps: ['synopsis'],
        synopsisRange: continuation.remainingRange, targetUnits: continuation.targetUnits, restartFrom: continuation.sourceHandle,
      }))
      await refreshRecovery()
    } catch (error) { setRecoveryError(appErrorMessage(currentInterfaceLocale(), error)) }
    finally { setContinuing(false) }
  }
  const generated = initialContent.length > 50 && !initialContent.includes('待生成')

  const rosterPresentation = stepKey === 'characters'
    ? getCharacterRosterRepairPresentation(rosterSnapshot, text, rosterRepairError)
    : null
  const canRepairRoster = canExplicitlyRepairCharacterRoster(rosterPresentation)
  const discardCharacterProjectionDraft = useCallback(() => {
    if (!isCharacterProjection) return
    const projection = rosterSnapshot?.renderedMarkdown ?? initialSavedContent
    savedContentRef.current = projection
    currentContentRef.current = projection
    setEditorContent(projection)
    setIsDirty(false)
    writeArchEditState(useEditorStore.getState(), tabId, projection, 'sync-saved')
  }, [initialSavedContent, isCharacterProjection, rosterSnapshot?.renderedMarkdown, tabId])

  const editor = (
    <CodeMirrorEditor
      mode="document"
      content={isCharacterProjection && rosterSnapshot?.status === 'ready' ? castTextForView(editorContent) : editorContent}
      filePath={filePath}
      editable={!isCharacterProjection}
      onChange={isCharacterProjection ? undefined : handleChange}
      onSave={isCharacterProjection ? undefined : handleSave}
      onCharCountChange={setCharCount}
      hideStatusBar
      placeholder={text(
        '尚未生成内容，点击右上角「AI 生成」或直接在此编辑...',
        'No content yet. Click “AI Generate” in the top-right or start editing here...',
        'まだ内容がありません。右上の「AIで生成」を選ぶか、ここに直接入力してください。',
      )}
    />
  )

  if (recovery) {
    const view = outlineRecoveryView(recovery, recoveryTab?.planningSaveSnapshot?.status, interfaceLocale, text, planningTarget)
    const editable = view.phase === 'editable' && projectMatches
    return (
      <PlanningRecoveryFrame
        label={text('大纲恢复', 'Outline recovery', 'アウトラインの復元')}
        eyebrow={text('架构 · 大纲恢复稿', 'Architecture · Outline recovery draft', '物語の構成 · アウトラインの復元稿')}
        heading={text('补齐中断的大纲', 'Finish the interrupted outline', '中断したアウトラインを完成させる')}
        busy={saving || continuing}
        end={{ value: authorEnd, min: recovery.plotOutline?.range.from, max: recovery.plotOutline?.range.to, disabled: !editable, onChange: value => {
          authorEndRef.current = value; setAuthorEnd(value)
          useEditorStore.setState(state => ({ tabs: state.tabs.map(tab => tab.id === tabId ? { ...tab, planningSaveEnd: value } : tab) }))
        } }}
        proceed={{ disabled: continuing || saving || !projectMatches || !view.continuable, onClick: () => { void continuePlanning() } }}
        save={{ label: text('保存恢复大纲', 'Save recovered outline', '復元したアウトラインを保存'), title: text('只写入本地，不调用模型', 'Saves locally. No model call.', 'ローカルにのみ保存します。モデルは使用しません。'), disabled: saving || !editable || !isDirty, onClick: () => { void handleSave(currentContentRef.current) } }}
        primary={projectMatches ? view.primary : null}
        tools={(
          <Button variant="icon" aria-label={text('重新读取恢复状态', 'Reload recovery status', '復元状態を再読み込み')} title={text('重新读取恢复状态', 'Reload recovery status', '復元状態を再読み込み')} disabled={!projectMatches} onClick={() => { void handleReload() }}>
            <RefreshCw size={15} aria-hidden />
          </Button>
        )}
        notices={<>
          {visibleBlockedMessage && <Notice tone="warn" title={visibleBlockedMessage} />}
          <Notice tone={view.notice.tone} title={view.notice.title}>
            {view.notice.lines.map(line => <p key={line}>{line}</p>)}
          </Notice>
        </>}
        error={recoveryError}
        original={recovery.plotOutlineRecovery?.rejectedReply ?? recoveryTab?.originalContent}
      >
        {editor}
      </PlanningRecoveryFrame>
    )
  }

  const reloadLabel = text('从磁盘重新加载（AI 生成完成后可点击刷新）', 'Reload from disk (refresh after AI generation completes)', 'ディスクから再読み込み（AI生成の完了後に更新できます）')
  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div
        className="flex items-center justify-between gap-2 px-3 h-9 flex-shrink-0"
        style={{
          borderBottom: '1px solid var(--rule-strong)',
          backgroundColor: 'var(--paper)',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="flex-shrink-0" style={{ color: 'var(--ink-3)', opacity: 0.6 }}>{meta ? renderIcon(meta.iconName, 14) : <FileText size={14} />}</span>
          <span className="text-xs font-medium flex-shrink-0" style={{ color: 'var(--ink-2)' }}>
            {meta ? text(...meta.view) : text('架构文档', 'Architecture document', '物語の構成文書')}
          </span>
          {meta && (
            <span className="text-xs truncate hidden sm:inline" style={{ color: 'var(--ink-3)' }}>
              — {text(meta.desc, meta.descEn, meta.descJa)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {isCharacterProjection && (
            <CharacterCardImportButton projectKey={projectKey} disabled={!projectMatches} />
          )}

          {charCount > 0 && (
            <span className="text-xs tabular-nums" style={{ color: 'var(--ink-3)' }}>
              {draftUnits.amount(charCount)}
            </span>
          )}

          {saving && (
            <span className="text-xs" style={{ color: 'var(--accent)' }}>{text('保存中...', 'Saving...', '保存中…')}</span>
          )}
          {isDirty && !saving && (
            <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--color-warning)' }} title={text('有未保存的修改', 'Unsaved changes', '未保存の変更があります')} />
          )}
          <SaveFeedback dirty={isDirty} saving={saving} outcome={saveOutcome} />

          <Button
            variant="icon"
            size="sm"
            onClick={handleReload}
            title={reloadLabel}
            aria-label={reloadLabel}
            disabled={loading || !projectMatches}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </Button>

          {!isCharacterProjection && isDirty && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => { void handleSave(currentContentRef.current) }}
              disabled={saving || !projectMatches}
              title={text('保存（Cmd+S）', 'Save (Cmd+S)', '保存（Cmd+S）')}
            >
              <Save size={12} />
              {text('保存', 'Save', '保存')}
            </Button>
          )}

          {stepKey === 'characters' && canRepairRoster && !isArchRunning && rosterPresentation?.actionLabel && (
            <Button
              variant="primary"
              size="sm"
              disabled={extracting || !projectMatches}
              onClick={() => { void handleRepairCharacterRoster() }}
              className="gap-1.5 bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-sm hover:from-amber-600 hover:to-orange-600 border-none hover:shadow hover:-translate-y-[0.5px] transition-all"
              title={rosterPresentation.actionTitle}
            >
              {extracting
                ? <RefreshCw size={12} className="animate-spin opacity-90" />
                : <AlertTriangle size={12} className="opacity-90" />
              }
              {extracting ? text('处理中...', 'Working...', '処理中…') : rosterPresentation.actionLabel}
            </Button>
          )}

          {stepKey && meta && (
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenDialog}
              disabled={checkingArch || !projectMatches}
              title={generated
                ? text(`AI 重新生成「${ARCH_STEP_NAMES[stepKey][0]}」`, `AI Regenerate “${ARCH_STEP_NAMES[stepKey][1]}”`, `AIで「${ARCH_STEP_NAMES[stepKey][2]}」を再生成`)
                : text(`AI 生成「${ARCH_STEP_NAMES[stepKey][0]}」`, `AI Generate “${ARCH_STEP_NAMES[stepKey][1]}”`, `AIで「${ARCH_STEP_NAMES[stepKey][2]}」を生成`)}
            >
              {checkingArch ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {generated ? text('AI 重新生成', 'AI Regenerate', 'AIで再生成') : text('AI 生成', 'AI Generate', 'AIで生成')}
            </Button>
          )}
        </div>
      </div>

      {projectMatches && stepKey === 'characters' && <LegacyRosterRecoveryPanel onRecover={handleRepairCharacterRoster} busy={extracting} />}
      {stepKey === 'characters' && rosterPresentation && (
        <div
          role="status"
          className="flex items-start gap-2 px-3 py-2 text-xs"
          style={{
            color: rosterPresentation.kind === 'ready' || rosterPresentation.kind === 'empty'
              ? 'var(--ink-2)'
              : 'var(--warn)',
            backgroundColor: 'var(--paper)',
            borderBottom: '1px solid var(--rule-strong)',
          }}
        >
          {rosterPresentation.kind === 'ready' || rosterPresentation.kind === 'empty'
            ? <FileText size={13} className="flex-shrink-0 mt-0.5" />
            : <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />}
          <span><strong>{rosterPresentation.label}</strong> · {rosterPresentation.description}</span>
        </div>
      )}

      {isCharacterProjection && (
        <div
          role="note"
          className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
          style={{
            color: 'var(--ink-2)',
            backgroundColor: 'var(--paper)',
            borderBottom: '1px solid var(--rule-strong)',
          }}
        >
          <span>{text('这是角色名单的只读全文，由名单自动生成。修改角色身份、档案和关系请到「角色名单」页。', 'This is the read-only text of the cast, generated from it. Edit identities, profiles and relationships on the Cast page.', '登場人物一覧のデータから自動生成した、読み取り専用の全文です。人物の素性、プロフィール、関係は「登場人物一覧」で編集してください。')}</span>
          {isDirty && (
            <Button
              variant="secondary"
              size="sm"
              onClick={discardCharacterProjectionDraft}
              title={text('旧草稿可先复制；点击后明确放弃并加载当前的角色名单全文', 'Copy the legacy draft first; this explicitly discards it and loads the current cast text.', '古い草稿は先にコピーできます。続けると古い草稿を破棄し、現在の登場人物一覧の全文を読み込みます。')}
            >
              {text('放弃旧草稿并加载投影', 'Discard draft and load projection', '古い草稿を破棄して登場人物一覧の全文を読み込む')}
            </Button>
          )}
        </div>
      )}

      {visibleBlockedMessage && (
        <div
          role="status"
          className="flex items-center gap-2 px-3 py-2 text-xs"
          style={{
            color: 'var(--warn)',
            backgroundColor: 'var(--paper)',
            borderBottom: '1px solid var(--rule-strong)',
          }}
        >
          <AlertTriangle size={13} className="flex-shrink-0" />
          <span>{visibleBlockedMessage}</span>
        </div>
      )}

      <div className="flex-1 overflow-hidden">{editor}</div>

      {stepKey && (
        <ArchitectureConfirmDialog
          isOpen={showDialog}
          onClose={() => setShowDialog(false)}
          archStatus={fullArchStatus}
          confirmed={fullArchConfirmed}
          synopsisSource={synopsisSource}
          initialSelectedSteps={[stepKey]}
          onConfirm={handleConfirm}
        />
      )}
    </div>
  )
}
