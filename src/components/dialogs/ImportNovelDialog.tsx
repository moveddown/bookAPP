import type { ProjectDirectoryGrant } from '../../shared/ipc-channels'
import { useState, useCallback, useEffect } from 'react'
import { Check, FileUp, FolderOpen, BookOpen, FileText, Zap, Clock, AlertTriangle, RotateCcw } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { ipc } from '../../services/ipc-client'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type {
  ImportInspectionSummary,
  ImportPurpose,
  ImportRunPreparationResult,
  ImportRunPrepareFromInspectionRequest,
  ImportRunSnapshot,
} from '../../shared/import-run'
import type { AuthorManuscriptImportPreview } from '../../shared/author-manuscript-import'
import {
  createImportWorkflow,
  estimateImportCost,
  loadAuthorImportChapterNumbers,
} from '../../services/workflows/import-workflow'
import {
  Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription,
} from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Label } from '../ui/Label'
import { Check as Checkbox } from '../ui/Check'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { authorError, caughtFailure, displayedErrorMessage, failureText, resultFailure, titledFallback, wireFailure } from '../../i18n/app-errors'
import { errorLocaleForRun } from '../../i18n/core'
import type { Locale } from '../../i18n/types'
import { note } from '../../shared/failure'
import { captureProjectSession, isProjectSessionCurrent } from '../project-session-gate'
import { randomUUID } from '../../utils/id'
import { pluralEn } from '../../shared/plural-en'
import { useDraftUnits } from '../../hooks/useDraftUnits'
import { resolveWritingLanguage, type WritingLanguage } from '../../shared/writing-language'

interface ImportNovelDialogProps {
  open: boolean
  onClose: () => void
}

const kTokens = (tokens: number) => `${(tokens / 1_000).toFixed(0)}K`

const importFailureText = (runLocale: Locale, error: unknown) =>
  failureText(errorLocaleForRun(runLocale, currentInterfaceLocale()), caughtFailure(error))

const ESTIMATE_BOX_STYLE = {
  backgroundColor: 'color-mix(in srgb, var(--color-info) 6%, transparent)',
  border: '1px solid color-mix(in srgb, var(--color-info) 15%, transparent)',
}

export default function ImportNovelDialog({ open, onClose }: ImportNovelDialogProps) {
  const createProject = useProjectStore((s) => s.createProject)
  const currentProject = useProjectStore((s) => s.currentProject)
  const startWorkflow = useWorkflowStore((s) => s.startWorkflow)
  const activeWorkflows = useWorkflowStore((s) => s.activeRuns)
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const [inspectedLanguage, setInspectedLanguage] = useState<WritingLanguage>()
  const draftUnits = useDraftUnits(inspectedLanguage)

  const [name, setName] = useState('')
  const [savePath, setSavePath] = useState<ProjectDirectoryGrant | null>(null)
  const [targetMode, setTargetMode] = useState<'new' | 'current'>('new')
  const [purpose, setPurpose] = useState<ImportPurpose>('reference')
  const [authorInference, setAuthorInference] = useState(true)

  const [previousOpen, setPreviousOpen] = useState(open)
  if (previousOpen !== open) {
    setPreviousOpen(open)
    if (open) {
      setSavePath(null)
    }
  }

  const [inspection, setInspection] = useState<ImportInspectionSummary | null>(null)
  const [splitting, setSplitting] = useState(false)
  const [splitDone, setSplitDone] = useState(false)
  const [splitError, setSplitError] = useState('')
  const [authorPreview, setAuthorPreview] = useState<AuthorManuscriptImportPreview | null>(null)
  const [authorPreviewLoading, setAuthorPreviewLoading] = useState(false)
  const [selectionPreparation, setSelectionPreparation] = useState<ImportRunPreparationResult | null>(null)
  const [selectionProjectLeaseId, setSelectionProjectLeaseId] = useState('')

  const [importing, setImporting] = useState(false)
  const [importNotice, setImportNotice] = useState('')
  const [resumableState, setResumableState] = useState<{
    projectLeaseId: string
    runs: ImportRunSnapshot[]
  } | null>(null)
  const [selectedResumableRunId, setSelectedResumableRunId] = useState('')
  const resumableRuns = resumableState && currentProject?.sessionLease === resumableState.projectLeaseId
    ? resumableState.runs.filter(run => run.purpose === purpose)
    : []
  const resumableRun = resumableRuns.find(run => run.id === selectedResumableRunId)
    ?? resumableRuns[0]
    ?? null
  const resumableFailure = resumableRun?.status === 'failed' ? failureText(currentInterfaceLocale(), wireFailure(resumableRun.lastFailure)) : ''
  const resumableRunIsActive = resumableRun
    ? activeWorkflows.some(workflow => workflow.id === resumableRun.id)
    : false
  const resumableRunCanRestart = resumableRun
    ? resumableRun.purpose !== 'author-manuscript'
      && ['failed', 'cancelled', 'running'].includes(resumableRun.status)
    : false
  const runProgress = (run: ImportRunSnapshot) => ({
    completed: run.progressCompleted ?? run.completedChapters,
    total: run.progressTotal ?? run.totalChapters,
  })

  useEffect(() => {
    if (!open || !currentProject) return
    const session = captureProjectSession(currentProject)
    if (!session) return
    let active = true
    void ipc.invokeWithProjectSession(session, 'db:import-run-list-resumable', currentProject.path)
      .then(runs => {
        if (active && isProjectSessionCurrent(session)) {
          setResumableState(runs.length > 0 ? { projectLeaseId: session.leaseId, runs } : null)
          setSelectedResumableRunId(selected => (
            runs.some(run => run.id === selected) ? selected : (runs[0]?.id ?? '')
          ))
        }
      })
      .catch(() => {
        if (active && isProjectSessionCurrent(session)) setResumableState(null)
      })
    return () => { active = false }
  }, [open, currentProject])

  useEffect(() => {
    if (purpose !== 'author-manuscript' || !inspection || targetMode !== 'current' || !currentProject) {
      return
    }
    const session = captureProjectSession(currentProject)
    if (!session) return
    let active = true
    void ipc.invokeWithProjectSession(
      session,
      'db:import-run-author-preview',
      inspection.inspectionId,
      currentProject.path,
    ).then(preview => {
      if (!active || !isProjectSessionCurrent(session)) return
      setAuthorPreview(preview)
      if (preview.classification === 'conflict') {
        if (preview.authorityInvalid) {
          setSplitError(text(
            '现有正文里有章节存在重复定稿，请先修复重复定稿再导入。',
            'Some existing chapters have more than one finalized version. Repair the duplicate finalized chapters before importing.',
            '既存の本文に定稿が重複している章があります。重複を解消してから取り込んでください。',
          ))
        } else if (preview.conflictChapterNumbers.length > 0) {
          setSplitError(text(
            `以下章节与现有权威正文内容冲突：${preview.conflictChapterNumbers.join(', ')}。请修改编号或内容后重新选择。`,
            `These chapters conflict with authoritative manuscript text: ${preview.conflictChapterNumbers.join(', ')}. Change their numbers or content, then choose the files again.`,
            `次の章は正式な本文と内容が異なります：${preview.conflictChapterNumbers.join(', ')}。章番号か内容を直して選び直してください。`,
          ))
        } else {
          setSplitError(text(
            `导入不能从当前下一章连续追加；请从第 ${preview.firstGapChapterNumber ?? '?'} 章开始。`,
            `The import is not a continuous append. Start with Chapter ${preview.firstGapChapterNumber ?? '?'}.`,
            `次の章から連続して追加できません。第${preview.firstGapChapterNumber ?? '?'}章から取り込んでください。`,
          ))
        }
      }
    }).catch(error => {
      if (active && isProjectSessionCurrent(session)) {
        setAuthorPreview(null)
        setSplitError(failureText(currentInterfaceLocale(), caughtFailure(error)))
      }
    }).finally(() => {
      if (active && isProjectSessionCurrent(session)) setAuthorPreviewLoading(false)
    })
    return () => { active = false }
  }, [currentProject, inspection, locale, purpose, targetMode, text])

  const changePurpose = useCallback((nextPurpose: ImportPurpose) => {
    setPurpose(nextPurpose)
    setInspection(null)
    setAuthorPreview(null)
    setAuthorPreviewLoading(false)
    setSelectionPreparation(null)
    setSelectionProjectLeaseId('')
    setSplitDone(false)
    setSplitError('')
    setImportNotice('')
    if (nextPurpose === 'author-manuscript') setTargetMode('current')
  }, [])

  const handleSelectFiles = useCallback(async (
    explicitRun?: Pick<ImportRunSnapshot, 'id' | 'locale'>,
  ) => {
    setSplitting(true)
    setSplitError('')
    let operationSession: ReturnType<typeof captureProjectSession> = null
    try {
      let project = useProjectStore.getState().currentProject
      let projectSession = captureProjectSession(project)
      if (targetMode === 'new' && !explicitRun) {
        if (!name.trim() || !savePath) throw authorError(currentInterfaceLocale(), { note: note('请先填写新项目名称和保存位置，再选择小说文件。', 'Enter the new project name and save location before choosing novel files.', '先に新しい作品の名前と保存場所を入力してから、小説ファイルを選んでください。') })
        const success = await createProject({
          name: name.trim(),
          parentGrantId: savePath.grantId,
          genre: '',
          targetAudience: '',
          writingLanguage: locale,
        })
        setSavePath(null)
        if (!success) return
        project = useProjectStore.getState().currentProject
        projectSession = captureProjectSession(project)
        setTargetMode('current')
      }
      if (!project || !projectSession) throw authorError(currentInterfaceLocale(), { note: note('目标项目缺少有效会话，已拒绝读取小说文件。', 'The target project has no valid session, so the novel files were not read.', 'プロジェクトのセッションが無効なため、小説ファイルを読み込みませんでした。') })
      operationSession = projectSession
      const runId = explicitRun?.id ?? randomUUID()
      const runLocale = explicitRun?.locale ?? locale
      const result = await ipc.invoke('dialog:select-novel-files', {
        runId,
        purpose,
        locale: runLocale,
        expectedProjectPath: project.path,
      }, projectSession)
      if (!isProjectSessionCurrent(projectSession)) return
      if (!result) return
      setInspectedLanguage(resolveWritingLanguage(project.novelConfig.writingLanguage))
      setSplitDone(false)
      setSplitError('')
      setImportNotice('')
      setInspection(null)
      setAuthorPreview(null)
      setAuthorPreviewLoading(false)
      setSelectionPreparation(null)
      setSelectionProjectLeaseId('')
      if (purpose === 'author-manuscript' && result.success && result.inspection) {
        setAuthorPreviewLoading(true)
        setInspection(result.inspection)
        setSplitDone(true)
      } else if (purpose === 'reference' && result.success && result.preparation) {
        const prepared = result.preparation
        setSelectionPreparation(prepared)
        setSelectionProjectLeaseId(projectSession.leaseId)
        const preparedRun = prepared.run
        const chapterCount = preparedRun?.totalChapters
          ?? prepared.newChapterNumbers.length
          + prepared.duplicateChapterNumbers.length
          + prepared.conflictChapterNumbers.length
        setInspection(prepared.inspection ?? {
          inspectionId: runId,
          purpose,
          sourceCount: preparedRun?.sourceDisplay.length ?? 0,
          sourceDisplayNames: preparedRun?.sourceDisplay.map(source => source.displayName) ?? [],
          chapterCount,
          totalWords: preparedRun?.manifestWordCount ?? 0,
          totalBytes: preparedRun?.totalContentSize ?? 0,
          preview: [],
          previewRemaining: chapterCount,
        })
        setSplitDone(true)
      } else {
        setSplitError(failureText(errorLocaleForRun(result.locale ?? runLocale, currentInterfaceLocale()), titledFallback(note('拆章失败', 'Could not split chapters.', '章の分割に失敗しました。'), resultFailure(result))))
      }
    } catch (e) {
      if (operationSession && !isProjectSessionCurrent(operationSession)) return
      setSplitError(displayedErrorMessage(currentInterfaceLocale(), e))
    } finally {
      setSplitting(false)
    }
  }, [createProject, locale, name, purpose, savePath, targetMode])

  const handleSelectFolder = useCallback(async () => {
    const selected = await ipc.invoke('dialog:select-folder', 'project-create')
    if (selected) setSavePath(selected)
  }, [])

  const launchRun = useCallback(async (run: ImportRunSnapshot) => {
    const project = useProjectStore.getState().currentProject
    const projectSession = captureProjectSession(project)
    if (!project || !projectSession) {
      throw authorError(currentInterfaceLocale(), { note: note('当前项目会话已失效，无法启动导入', 'The project session expired, so the import cannot start.', 'プロジェクトのセッションが無効になったため、取り込みを開始できません。') })
    }
    const authorChapterNumbers = run.purpose === 'author-manuscript'
      ? await loadAuthorImportChapterNumbers(run, projectSession, project.path)
      : undefined
    if (!isProjectSessionCurrent(projectSession)) return
    const workflow = createImportWorkflow({
      run,
      projectPath: project.path,
      projectSession,
      executionOwner: randomUUID(),
      authorChapterNumbers,
    })
    void startWorkflow(workflow, false).catch(error => {
      console.error('[ImportNovel] 导入工作流失败:', error)
    })
    if (isProjectSessionCurrent(projectSession)) onClose()
  }, [onClose, startWorkflow])

  const applyPreparation = useCallback(async (
    preparation: ImportRunPreparationResult,
    projectSession: ProjectSessionContext,
    consumedRunId?: string,
  ) => {
    if (consumedRunId) {
      setResumableState(previous => {
        if (previous?.projectLeaseId !== projectSession.leaseId) return previous
        const runs = previous.runs.filter(run => run.id !== consumedRunId)
        return runs.length > 0 ? { ...previous, runs } : null
      })
    }
    if (preparation.classification === 'exact-duplicate') {
      setImportNotice(text(
        '该来源与已完成导入完全一致；未创建任务，也未调用模型。',
        'This source exactly matches a completed import. No task or model call was created.',
        '取り込み済みの内容と完全に一致します。タスクは作成せず、モデルも呼び出していません。',
      ))
      return
    }
    if (preparation.classification === 'conflict') {
      const chaptersText = preparation.conflictChapterNumbers.join(', ')
      setSplitError(text(
        `以下章节号已有不同参照内容，请先调整编号或拆分文件：${chaptersText}`,
        `These chapter numbers already contain different reference content. Renumber or split them before importing: ${chaptersText}`,
        `次の章番号には別の参考資料があります：${chaptersText}。章番号を直すかファイルを分けてください。`,
      ))
      return
    }
    if (preparation.classification === 'resumable' && preparation.run) {
      setResumableState(previous => {
        const previousRuns = previous?.projectLeaseId === projectSession.leaseId ? previous.runs : []
        return {
          projectLeaseId: projectSession.leaseId,
          runs: [preparation.run!, ...previousRuns.filter(run => run.id !== preparation.run!.id)],
        }
      })
      setSelectedResumableRunId(preparation.run.id)
      setImportNotice(text(
        '发现同一来源的未完成导入，请选择继续或重新开始。',
        'An unfinished import for this source is available. Continue it or start over.',
        '同じ取り込み元の未完了の取り込みがあります。再開するか、最初からやり直すかを選んでください。',
      ))
      return
    }
    if (!preparation.run) throw authorError(currentInterfaceLocale(), { note: note('导入运行缺少持久化记录', 'The import run has no persisted record.', '取り込みの実行記録が保存されていません。') })
    await launchRun(preparation.run)
  }, [launchRun, text])

  const handleImport = useCallback(async () => {
    if (
      !inspection
      || (purpose === 'author-manuscript' && (!authorPreview || authorPreview.classification === 'conflict'))
      || (purpose === 'reference' && (
        !selectionPreparation
        || currentProject?.sessionLease !== selectionProjectLeaseId
      ))
      || !currentProject
    ) return

    setImporting(true)
    setSplitError('')
    setImportNotice('')
    try {
      const project = useProjectStore.getState().currentProject
      const projectSession = captureProjectSession(project)
      if (!project || !projectSession) throw authorError(currentInterfaceLocale(), { note: note('目标项目缺少有效会话，已拒绝导入', 'The target project has no valid session, so the import was rejected.', 'プロジェクトのセッションが無効なため、取り込みを拒否しました。') })

      if (purpose === 'reference') {
        setInspection(null)
        setSplitDone(false)
        const preparation = selectionPreparation!
        setSelectionPreparation(null)
        setSelectionProjectLeaseId('')
        await applyPreparation(preparation, projectSession)
        return
      }

      const prepareRequest: ImportRunPrepareFromInspectionRequest = {
        runId: randomUUID(),
        inspectionId: inspection.inspectionId,
        purpose,
        locale,
        authorityFingerprint: authorPreview!.authorityFingerprint,
        manifestFingerprint: authorPreview!.manifestFingerprint,
        authorInference,
      }
      const prepared = await ipc.invokeWithProjectSession(
        projectSession,
        'db:import-run-prepare-inspection',
        prepareRequest,
        project.path,
      )
      if (!prepared.success) {
        throw authorError(currentInterfaceLocale(), resultFailure(prepared) ?? { note: note('无法创建导入运行', 'Could not create the import run.', '取り込みを作成できませんでした。') })
      }
      setInspection(null)
      setSplitDone(false)
      const preparation = prepared.preparation
      if (preparation.classification === 'exact-duplicate') {
        setImportNotice(text(
          '这些章节已是相同的权威定稿；未重复发布，也未创建任务。',
          'These chapters already exist as identical authoritative finalized text. Nothing was republished and no task was created.',
          'これらの章は同じ内容で定稿として確定済みです。再公開もタスクの作成も行っていません。',
        ))
        return
      }
      if (preparation.classification === 'conflict') {
        const chaptersText = preparation.conflictChapterNumbers.join(', ')
        setSplitError(text(
          `原稿预览已过期或章节与权威正文冲突：${chaptersText || '请重新预览'}。`,
          `The manuscript preview is stale or conflicts with authoritative text: ${chaptersText || 'preview again'}.`,
          `原稿のプレビューが古いか、章の内容が正式な本文と一致しません（${chaptersText || 'もう一度プレビューしてください'}）。`,
        ))
        return
      }
      if (preparation.classification === 'resumable' && preparation.run) {
        setResumableState(previous => {
          const previousRuns = previous?.projectLeaseId === projectSession.leaseId ? previous.runs : []
          return {
            projectLeaseId: projectSession.leaseId,
            runs: [preparation.run!, ...previousRuns.filter(run => run.id !== preparation.run!.id)],
          }
        })
        setSelectedResumableRunId(preparation.run.id)
        setImportNotice(text(
          '发现同一来源的未完成导入，请选择继续或重新开始。',
          'An unfinished import for this source is available. Continue it or start over.',
          '同じ取り込み元の未完了の取り込みがあります。再開するか、最初からやり直すかを選んでください。',
        ))
        return
      }
      if (!preparation.run) throw authorError(currentInterfaceLocale(), { note: note('导入运行缺少持久化记录', 'The import run has no persisted record.', '取り込みの実行記録が保存されていません。') })
      await launchRun(preparation.run)
    } catch (e) {
      console.error('[ImportNovel] 导入失败:', e)
      if (purpose === 'author-manuscript') {
        setInspection(null)
        setAuthorPreview(null)
        setSplitDone(false)
      }
      setSplitError(importFailureText(locale, e))
    } finally {
      setImporting(false)
    }
  }, [
    applyPreparation, authorInference, authorPreview, currentProject, inspection, launchRun, locale, purpose,
    selectionPreparation, selectionProjectLeaseId, text,
  ])

  const handleResume = async () => {
    if (!resumableRun) return
    if (resumableRun.stage === 'parsing') {
      const completed = resumableRun.progressCompleted ?? resumableRun.completedSources ?? 0
      const total = resumableRun.progressTotal ?? resumableRun.totalSources ?? 0
      if (total < 1 || completed !== total) {
        void handleSelectFiles(resumableRun)
        return
      }
      const project = useProjectStore.getState().currentProject
      const projectSession = captureProjectSession(project)
      if (!project || !projectSession) return
      setImporting(true)
      setSplitError('')
      setImportNotice('')
      try {
        const result = await ipc.invokeWithProjectSession(
          projectSession,
          'db:import-run-finalize-parsing',
          resumableRun.id,
          project.path,
        )
        if (!isProjectSessionCurrent(projectSession)) return
        if (!result.success || !result.preparation) throw authorError(currentInterfaceLocale(), resultFailure(result) ?? { note: note('无法完成已解析的导入，请重试。', 'Could not finalize the parsed import. Please try again.', '解析済みの取り込みを完了できませんでした。もう一度お試しください。') })
        await applyPreparation(result.preparation, projectSession, resumableRun.id)
      } catch (error) {
        if (!isProjectSessionCurrent(projectSession)) return
        setSplitError(importFailureText(resumableRun.locale, error))
      } finally {
        setImporting(false)
      }
      return
    }
    await launchRun(resumableRun)
  }

  const handleRestart = async () => {
    if (!resumableRun) return
    const project = useProjectStore.getState().currentProject
    const session = captureProjectSession(project)
    if (!project || !session) return
    setImporting(true)
    setSplitError('')
    try {
      const result = await ipc.invokeWithProjectSession(
        session,
        'db:import-run-restart',
        resumableRun.id,
        randomUUID(),
        project.path,
      )
      if (!isProjectSessionCurrent(session)) return
      if (!result.success || !result.run) throw authorError(currentInterfaceLocale(), resultFailure(result) ?? { note: note('无法重新开始导入', 'Could not restart the import.', '取り込みをやり直せませんでした。') })
      if (result.run.stage === 'parsing') {
        const restartedRun = result.run
        setResumableState(previous => {
          const previousRuns = previous?.projectLeaseId === session.leaseId ? previous.runs : []
          return {
            projectLeaseId: session.leaseId,
            runs: [restartedRun, ...previousRuns.filter(run => (
              run.id !== resumableRun.id && run.id !== restartedRun.id
            ))],
          }
        })
        setSelectedResumableRunId(restartedRun.id)
        await handleSelectFiles(restartedRun)
        if (!isProjectSessionCurrent(session)) return
        return
      }
      await launchRun(result.run)
    } catch (error) {
      if (!isProjectSessionCurrent(session)) return
      setSplitError(importFailureText(resumableRun.locale, error))
    } finally {
      setImporting(false)
    }
  }

  const authorNewChapters = purpose === 'author-manuscript' && splitDone && !authorPreviewLoading && authorPreview?.classification === 'ready'
    ? authorPreview.newChapterNumbers.length
    : null
  const costEstimate = purpose === 'reference' && splitDone && inspection
    ? estimateImportCost(inspection.totalWords, inspection.chapterCount)
    : null

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent style={{ width: 'calc(100vw - 48px)', maxWidth: 560, maxHeight: 'none', overflow: 'auto' }}>
        <DialogHeader style={{ flexDirection: 'column', gap: 2, paddingRight: 56 }}>
          <DialogTitle className="flex items-center gap-2">
            <FileUp size={18} className="text-[var(--accent)]" />
            {purpose === 'reference'
              ? text('小说拆解与仿写', 'Novel analysis and style study', '小説の分析と模倣')
              : text('导入作者原稿', 'Import author manuscript', '作者原稿を取り込む')}
          </DialogTitle>
          <DialogDescription>
            {purpose === 'reference'
              ? text(
                  '选择参考小说文件，AI 将执行结构拆解、文风提取、蓝图反推，并生成后续写作可用的仿写约束。',
                  'Select reference novel files. AI will analyze their structure and style, infer blueprints, and create imitation constraints for future writing.',
                  '参考小説のファイルを選んでください。AIが構成と文体を分析し、ブループリントを推定して、今後の執筆に使う模倣の指針を作成します。',
                )
              : text(
                  '选择我的原稿文件，按章节号导入为当前项目的不可变权威定稿；不会进入参考语料或触发仿写拆解。',
                  'Select manuscript files to import by chapter number as immutable authoritative finalized text in the current project. They are not added to the reference corpus or imitation analysis.',
                  '自分の原稿ファイルを選ぶと、章番号順に現在のプロジェクトの変更できない正式な定稿として取り込みます。参考資料には加えず、模倣のための分析も行いません。',
                )}
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 py-4 space-y-4 max-h-[60vh] overflow-y-auto">
          <div>
            <Label>{text('文本用途', 'Text purpose', 'テキストの用途')}</Label>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label={text('文本用途', 'Text purpose', 'テキストの用途')}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-pressed={purpose === 'reference'}
                data-testid="import-purpose-reference"
                onClick={() => changePurpose('reference')}
              >
                {purpose === 'reference' && <Check aria-hidden />}
                <BookOpen size={14} />
                {text('参考小说', 'Reference novel', '参考小説')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-pressed={purpose === 'author-manuscript'}
                data-testid="import-purpose-author"
                onClick={() => changePurpose('author-manuscript')}
              >
                {purpose === 'author-manuscript' && <Check aria-hidden />}
                <FileText size={14} />
                {text('我的原稿', 'My manuscript', '自分の原稿')}
              </Button>
            </div>
            <div className="mt-2 text-xs" style={{ color: 'var(--ink-2)' }} data-testid="import-purpose-explanation">
              {purpose === 'reference'
                ? text('用于知识库、结构与文风拆解，不会变成章节草稿或正文。', 'Used for knowledge, structure, and style analysis. It never becomes a draft or manuscript chapter.', 'ナレッジベースや構成・文体の分析に使います。章の草稿や本文にはなりません。')
                : text('按章节号导入为不可变权威定稿，用于连续性与后续写作；不会进入参考语料或生成仿写拆解。', 'Imported by chapter number as immutable authoritative finalized text for continuity and future writing. It is not added to reference corpus or imitation analysis.', '章番号順に変更できない正式な定稿として取り込み、整合性の確認や続きの執筆に使います。参考資料には加えず、模倣のための分析も行いません。')}
            </div>
            {purpose === 'author-manuscript' && (
              <div className="mt-3" data-testid="author-inference-option">
                <Checkbox
                  checked={authorInference}
                  onChange={setAuthorInference}
                  label={(
                    <span className="flex flex-col gap-0.5">
                      <span>{text('同时反推设定、架构、角色和蓝图', 'Also infer settings, architecture, characters, and blueprints', '作品設定、物語の構成、登場人物、ブループリントも推定')}</span>
                      <span className="text-xs" style={{ color: 'var(--ink-2)' }}>
                        {text('只补空白，不覆盖已有内容', 'Fills only what is empty; existing content is kept', '未入力の項目だけを補い、既存の内容は残します。')}
                      </span>
                    </span>
                  )}
                />
              </div>
            )}
          </div>

          <div>
            <Label>{text('导入目标', 'Import destination', '取り込み先')}</Label>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label={text('导入目标', 'Import destination', '取り込み先')}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-pressed={targetMode === 'new'}
                data-testid="import-target-new"
                disabled={purpose === 'author-manuscript'}
                onClick={() => {
                  setTargetMode('new')
                  setInspection(null)
                  setAuthorPreview(null)
                  setAuthorPreviewLoading(false)
                  setSelectionPreparation(null)
                  setSelectionProjectLeaseId('')
                  setSplitDone(false)
                }}
              >
                {targetMode === 'new' && <Check aria-hidden />}
                {text('创建新项目', 'Create new project', 'プロジェクトを新規作成')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-pressed={targetMode === 'current'}
                data-testid="import-target-current"
                disabled={!currentProject}
                onClick={() => {
                  setTargetMode('current')
                  setInspection(null)
                  setAuthorPreview(null)
                  setAuthorPreviewLoading(false)
                  setSelectionPreparation(null)
                  setSelectionProjectLeaseId('')
                  setSplitDone(false)
                }}
              >
                {targetMode === 'current' && <Check aria-hidden />}
                {text('导入当前项目', 'Import into current project', '現在のプロジェクトに取り込む')}
              </Button>
            </div>
            {targetMode === 'current' && currentProject && (
              <div className="mt-2 text-xs" style={{ color: 'var(--ink-2)' }} data-testid="import-current-project-name">
                {text(`当前项目：${currentProject.name}`, `Current project: ${currentProject.name}`, `現在のプロジェクト：${currentProject.name}`)}
              </div>
            )}
            {purpose === 'author-manuscript' && !currentProject && (
              <div className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>
                {text('请先打开或创建项目，再导入我的原稿。', 'Open or create a project before importing your manuscript.', '自分の原稿を取り込むには、先にプロジェクトを開くか、新規作成してください。')}
              </div>
            )}
          </div>

          {targetMode === 'current' && resumableRun && (
            <div
              className="rounded-lg px-3 py-3 space-y-2"
              style={{ border: '1px solid var(--color-warning)', backgroundColor: 'var(--sunken)' }}
              data-testid="import-resumable-run"
            >
              <div className="flex items-center gap-2 text-xs font-medium">
                <RotateCcw size={14} />
                {text('可继续的导入', 'Resumable imports', '再開できる取り込み')}
              </div>
              <div className="space-y-1" data-testid="import-resumable-runs">
                {resumableRuns.map(run => (
                  <Button
                    key={run.id}
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-pressed={run.id === resumableRun.id}
                    className="w-full"
                    data-testid={`import-resumable-choice-${run.id}`}
                    onClick={() => setSelectedResumableRunId(run.id)}
                  >
                    {run.id === resumableRun.id && <Check aria-hidden />}
                    <span className="min-w-0 flex-1 truncate text-left">{
                      (run.stage === 'parsing' ? run.unfinishedSourceDisplay?.[0]?.displayName : undefined)
                      ?? run.sourceDisplay[0]?.displayName
                      ?? run.id
                    }</span>
                    <span>{runProgress(run).completed}/{runProgress(run).total}</span>
                  </Button>
                ))}
              </div>
              <div className="text-xs" style={{ color: 'var(--ink-2)' }}>
                {text(
                  `阶段：${resumableRun.stage}；进度：${runProgress(resumableRun).completed}/${runProgress(resumableRun).total}${resumableFailure ? `；上次失败：${resumableFailure}` : ''}`,
                  `Stage: ${resumableRun.stage}; progress: ${runProgress(resumableRun).completed}/${runProgress(resumableRun).total}${resumableFailure ? ` — ${resumableFailure}` : ''}`,
                  `工程：${resumableRun.stage}、進捗：${runProgress(resumableRun).completed}/${runProgress(resumableRun).total}${resumableFailure ? `、前回のエラー：${resumableFailure}` : ''}`,
                )}
              </div>
              {resumableRun.stage === 'parsing' && (resumableRun.unfinishedSourceDisplay?.length ?? 0) > 0 && (
                <div
                  className="text-xs"
                  style={{ color: 'var(--ink-2)' }}
                  data-testid="import-unfinished-sources"
                >
                  {text(
                    `需要重新选择：${resumableRun.unfinishedSourceDisplay!.map(source => source.displayName).join('、')}`,
                    `Re-select required: ${resumableRun.unfinishedSourceDisplay!.map(source => source.displayName).join(', ')}`,
                    `選び直すファイル：${resumableRun.unfinishedSourceDisplay!.map(source => source.displayName).join('、')}`,
                  )}
                </div>
              )}
              {resumableRun.purpose === 'author-manuscript' && (
                <div
                  className="text-xs"
                  style={{ color: 'var(--ink-2)' }}
                  data-testid="author-import-continue-guidance"
                >
                  {text(
                    '权威定稿已绑定当前运行，请继续同一导入完成发布与连续性更新。',
                    'The finalized manuscript is bound to this run. Continue the same import to finish publication and continuity updates.',
                    '正式な定稿は現在の実行に紐付いています。同じ取り込みを再開して、公開と整合性情報の更新を完了してください。',
                  )}
                </div>
              )}
              <div className="flex gap-2">
                <Button variant="primary" type="button" size="sm" onClick={handleResume} disabled={importing || resumableRunIsActive}>
                  {text('继续导入', 'Continue import', '取り込みを再開')}
                </Button>
                {resumableRunCanRestart && (
                  <Button type="button" size="sm" variant="secondary" onClick={handleRestart} disabled={importing || resumableRunIsActive}>
                    <RotateCcw size={13} />
                    {text('重新开始', 'Start over', '最初からやり直す')}
                  </Button>
                )}
              </div>
            </div>
          )}

          <div>
            <Label>{purpose === 'reference'
              ? text('选择参考小说文件', 'Reference novel files', '参考小説のファイルを選択')
              : text('选择我的原稿文件', 'My manuscript files', '自分の原稿ファイルを選択')}</Label>
            <div className="flex gap-2">
              <div
                className="flex-1 flex items-center gap-2 px-3 py-2 rounded-lg text-xs truncate"
                style={{
                  backgroundColor: 'var(--color-input)',
                  border: '1px solid var(--rule-strong)',
                  color: inspection ? 'var(--ink)' : 'var(--ink-3)',
                }}
              >
                <BookOpen size={14} style={{ flexShrink: 0 }} />
                {inspection
                  ? text(`${inspection.sourceCount} 个文件已选择`, `${inspection.sourceCount} ${pluralEn(inspection.sourceCount, 'file')} selected`, `${inspection.sourceCount}件のファイルを選択済み`)
                  : text('支持 .txt / .md / .epub 文件（单个或多个）', 'Supports one or more .txt / .md / .epub files', '.txt / .md / .epub ファイルに対応（複数選択可）')}
              </div>
              <Button
                data-testid="import-source-choose"
                variant="secondary"
                size="sm"
                onClick={() => { void handleSelectFiles() }}
                disabled={splitting}
              >
                <FolderOpen size={14} />
                {text('选择', 'Choose', '選択')}
              </Button>
            </div>
          </div>

          {splitting && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs"
              style={{ backgroundColor: 'var(--sunken)', color: 'var(--ink-2)' }}>
              <div className="animate-spin w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
              {purpose === 'reference'
                ? text('正在拆章并准备结构拆解...', 'Splitting chapters and preparing analysis...', '章に分割し、構成の分析を準備しています。')
                : text('正在拆章并核对权威正文连续性...', 'Splitting chapters and checking authoritative continuity...', '章に分割し、正式な本文との連続性を確認しています。')}
            </div>
          )}

          {splitError && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs"
              style={{ backgroundColor: 'color-mix(in srgb, var(--color-error) 8%, transparent)', color: 'var(--danger)' }}>
              <AlertTriangle size={14} />
              {splitError}
            </div>
          )}

          {importNotice && (
            <div
              className="px-3 py-2 rounded-lg text-xs"
              style={{ backgroundColor: 'var(--sunken)', color: 'var(--ink-2)' }}
              data-testid="import-classification-notice"
            >
              {importNotice}
            </div>
          )}

          {splitDone && inspection && (
            <div className="rounded-lg overflow-hidden"
              style={{ border: '1px solid var(--rule-strong)' }}>
              <div className="flex items-center gap-4 px-3 py-2"
                style={{ backgroundColor: 'var(--sunken)' }}>
                <span className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                  {text(`共 ${inspection.chapterCount} 章`, `${inspection.chapterCount} ${pluralEn(inspection.chapterCount, 'chapter')}`, `全${inspection.chapterCount}章`)}
                </span>
                <span className="text-xs" style={{ color: 'var(--ink-3)' }}>
                  {draftUnits.amount(inspection.totalWords)}
                </span>
                <span className="text-xs" style={{ color: 'var(--ink-3)' }}>
                  {text(
                    `平均每章 ${draftUnits.amount(Math.round(inspection.totalWords / inspection.chapterCount))}`,
                    `Average ${draftUnits.amount(Math.round(inspection.totalWords / inspection.chapterCount))}/chapter`,
                    `平均${draftUnits.amount(Math.round(inspection.totalWords / inspection.chapterCount))}/章`,
                  )}
                </span>
              </div>
              <div className="px-3 py-2 space-y-1" style={{ maxHeight: '160px', overflowY: 'auto' }}>
                {(purpose === 'author-manuscript' && authorPreview
                  ? authorPreview.chapters
                  : inspection.preview).map((ch) => (
                  <div key={ch.number} className="flex items-center justify-between text-xs">
                    <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--ink-2)' }}>
                      {text(`第${ch.number}章 ${ch.title}`, `Chapter ${ch.number} ${ch.title}`, `第${ch.number}章 ${ch.title}`)}
                    </span>
                    <span className="flex items-center gap-2" style={{ color: 'var(--ink-3)' }}>
                      <span>{draftUnits.amount(ch.wordCount)}</span>
                      {purpose === 'author-manuscript' && 'disposition' in ch && (
                        <span data-testid={`author-preview-target-${ch.number}`}>
                          {ch.disposition === 'new'
                            ? text('目标：权威正文章节 / 定稿', 'Target: authoritative manuscript / finalized', '取り込み先：正式な本文（定稿）')
                            : ch.disposition === 'duplicate'
                              ? text('相同定稿（跳过）', 'Identical finalized text (skip)', '同じ定稿（スキップ）')
                              : text('冲突（阻止）', 'Conflict (blocked)', '競合（取り込み不可）')}
                        </span>
                      )}
                      {purpose === 'reference' && 'targetStatus' in ch && ch.targetStatus && (
                        <span
                          style={{ color: 'var(--ink-2)' }}
                          data-testid={`import-preview-status-${ch.number}`}
                        >
                          {ch.targetStatus === 'new'
                            ? text('新增', 'New', '新規')
                            : ch.targetStatus === 'duplicate'
                              ? text('重复', 'Duplicate', '重複')
                              : text('冲突', 'Conflict', '競合')}
                        </span>
                      )}
                    </span>
                  </div>
                ))}
                {purpose === 'reference'
                  && inspection.previewRemaining > 0 && (
                  <div
                    className="text-xs text-center py-1"
                    style={{ color: 'var(--ink-3)' }}
                    data-testid="import-preview-summary"
                  >
                    {text(
                      `已显示 ${inspection.preview.length}/${inspection.chapterCount}；剩余 ${inspection.previewRemaining} 章`,
                      `Showing ${inspection.preview.length} of ${inspection.chapterCount}; ${inspection.previewRemaining} remaining`,
                      `${inspection.preview.length}/${inspection.chapterCount}章を表示、残り${inspection.previewRemaining}章`,
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {purpose === 'author-manuscript' && splitDone && inspection && (
            <div className="rounded-lg px-3 py-2 text-xs" style={{ backgroundColor: 'var(--sunken)' }} data-testid="author-import-confirmation-summary">
              {authorPreviewLoading
                ? text('正在核对章节连续性与项目权威状态…', 'Checking chapter continuity and project authority…', '章の連続性とプロジェクトの定稿の状態を確認しています。')
                : authorPreview?.classification === 'ready'
                  ? text(
                    `确认后将新增 ${authorPreview.newChapterNumbers.length} 章权威定稿；下一章为第 ${authorPreview.nextChapterNumber} 章。确认前不会写入项目。`,
                    `Confirmation will add ${authorPreview.newChapterNumbers.length} authoritative finalized ${pluralEn(authorPreview.newChapterNumbers.length, 'chapter')}; the next chapter will be ${authorPreview.nextChapterNumber}. The project is not changed before confirmation.`,
                    `確定すると${authorPreview.newChapterNumbers.length}章分の正式な定稿を追加し、次は第${authorPreview.nextChapterNumber}章になります。確定するまでプロジェクトには書き込みません。`,
                  )
                  : authorPreview?.classification === 'exact-duplicate'
                    ? text('全部章节已存在且内容相同；确认后也不会重复发布。', 'All chapters already exist with identical content. Confirmation will not republish them.', 'すべての章が同じ内容で登録済みです。確定しても再公開されません。')
                    : text('当前清单不能导入，请按上方提示修正。', 'This manifest cannot be imported. Follow the guidance above to correct it.', 'この一覧のままでは取り込めません。上の案内に従って修正してください。')}
            </div>
          )}

          {targetMode === 'new' && (
            <>
              <div>
                <Label>{text('新项目名称', 'New project name', '新しいプロジェクト名')}</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={text('拆解后创建的新项目名称', 'Name for the analyzed project', '分析後に作成するプロジェクトの名前')}
                />
              </div>

              <div>
                <Label>{text('保存位置', 'Save location', '保存先')}</Label>
                <div className="flex gap-2">
                  <Input
                    value={savePath?.displayName ?? ''}
                    readOnly
                    placeholder={text('选择项目保存目录', 'Choose a project folder', 'プロジェクトの保存先フォルダーを選択')}
                    className="flex-1"
                  />
                  <Button variant="secondary" size="sm" onClick={handleSelectFolder}>
                    <FolderOpen size={14} />
                    {text('选择', 'Choose', '選択')}
                  </Button>
                </div>
              </div>
            </>
          )}

          {authorNewChapters !== null && (
            <div data-testid="author-import-workload" className="rounded-lg px-3 py-2.5 space-y-1.5" style={ESTIMATE_BOX_STYLE}>
              <div className="flex items-center gap-1.5">
                <Zap size={13} style={{ color: 'var(--accent)' }} />
                <span className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                  {text('AI 工作量', 'AI workload', 'AIの処理量')}
                </span>
              </div>
              <div className="text-xs space-y-0.5" style={{ color: 'var(--ink-3)' }}>
                <p>{text(
                  `新增 ${authorNewChapters} 章通常需 ${authorNewChapters * 2} 次 AI 请求（每章剧情要点、角色状态各一次），重试另计。`,
                  `Adding ${authorNewChapters} new ${pluralEn(authorNewChapters, 'chapter')} usually takes ${authorNewChapters * 2} AI requests (plot notes and character state for each). Retries add more.`,
                  `${authorNewChapters}章の追加には通常${authorNewChapters * 2}回のAIリクエストが必要です（各章のプロットの要点と人物の状態に各1回）。再試行は別途加算されます。`,
                )}</p>
                {authorInference && <p>{text(
                  '已开反推，还会补设定、架构、角色、文风和缺失的蓝图。',
                  'Inference is on, so settings, architecture, characters, style, and missing blueprints are filled too.',
                  '推定が有効なため、作品設定、物語の構成、登場人物、文体、不足しているブループリントも補います。',
                )}</p>}
              </div>
            </div>
          )}
          {costEstimate && (
            <div className="rounded-lg px-3 py-2.5 space-y-1.5" style={ESTIMATE_BOX_STYLE}>
              <div className="flex items-center gap-1.5">
                <Zap size={13} style={{ color: 'var(--accent)' }} />
                <span className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                  {text('预估 AI 消耗', 'Estimated AI usage', 'AIの推定使用量')}
                </span>
              </div>
              <div className="text-xs space-y-0.5" style={{ color: 'var(--ink-3)' }}>
                {[
                  text(`· 全局推演：~${kTokens(costEstimate.globalTokens)}`, `Global analysis: ~${kTokens(costEstimate.globalTokens)}`, `· 全体の推定：約${kTokens(costEstimate.globalTokens)}`),
                  text(`· 蓝图推演：~${kTokens(costEstimate.blueprintTokens)}`, `Chapter blueprints: ~${kTokens(costEstimate.blueprintTokens)}`, `· ブループリントの推定：約${kTokens(costEstimate.blueprintTokens)}`),
                  text(`· 总计：~${kTokens(costEstimate.estimatedTokens)}`, `Total: ~${kTokens(costEstimate.estimatedTokens)}`, `· 合計：約${kTokens(costEstimate.estimatedTokens)}`),
                ].map((line, i) => <div key={i}>{line}</div>)}
              </div>
              <div className="flex items-center gap-1 text-xs" style={{ color: 'var(--ink-2)' }}>
                <Clock size={11} />
                {text(
                  `预计耗时 ~${costEstimate.estimatedMinutes} 分钟（因模型速度而异）`,
                  `About ${costEstimate.estimatedMinutes} ${pluralEn(costEstimate.estimatedMinutes, 'minute')}, depending on model speed`,
                  `所要時間の目安：約${costEstimate.estimatedMinutes}分（モデルの速度によります）`,
                )}
              </div>
            </div>
          )}
        </div>

        <DialogFooter style={{ justifyContent: 'space-between' }}>
          <Button variant="text" size="sm" onClick={onClose}>{text('取消', 'Cancel', 'キャンセル')}</Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleImport}
            disabled={
              importing
              || !inspection
              || authorPreviewLoading
              || (purpose === 'author-manuscript' && (!authorPreview || authorPreview.classification === 'conflict'))
              || (purpose === 'reference' && (
                !selectionPreparation
                || currentProject?.sessionLease !== selectionProjectLeaseId
              ))
              || !currentProject
            }
          >
            <FileUp size={14} />
            {importing
              ? (purpose === 'author-manuscript' ? text('导入中...', 'Importing...', '取り込み中…') : text('拆解中...', 'Analyzing...', '分析中…'))
              : purpose === 'author-manuscript'
                ? text(`确认导入（${inspection?.chapterCount ?? 0} 章）`, `Confirm import (${inspection?.chapterCount ?? 0} ${pluralEn(inspection?.chapterCount ?? 0, 'chapter')})`, `取り込みを確定（${inspection?.chapterCount ?? 0}章）`)
              : targetMode === 'current'
                ? text(`导入当前项目（${inspection?.chapterCount ?? 0} 章）`, `Import into current project (${inspection?.chapterCount ?? 0} ${pluralEn(inspection?.chapterCount ?? 0, 'chapter')})`, `現在のプロジェクトに取り込む（${inspection?.chapterCount ?? 0}章）`)
                : text(`开始拆解仿写（${inspection?.chapterCount ?? 0} 章）`, `Start analysis (${inspection?.chapterCount ?? 0} ${pluralEn(inspection?.chapterCount ?? 0, 'chapter')})`, `分析と模倣を開始（${inspection?.chapterCount ?? 0}章）`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
