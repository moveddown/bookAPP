import { useState } from 'react'
import { displayedErrorMessage, failureText } from '../../i18n/app-errors'
import { launchCreativeWorkflow } from '../../services/workflows/creative-workflow-launcher'
import { projectSessionContextFromProject, sameProjectPathKey, sameProjectSessionContext } from '../../shared/project-session-context'
import { navigate } from '../../stores/navigation/navigation-intents'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { copyLocale, errorLocaleForRun } from '../../i18n/core'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { codeOf, type Failure } from '../../shared/failure'
import { useProjectStore } from '../../stores/project-store'
import type { WorkflowRun } from '../../stores/workflow-store'
import { toast } from '../ui/Toast'
import { presentWorkflowFailure, type WorkflowFailurePresentation } from '../panels/ai-output-failure-presentation'
import { formatPromptBudgetFailure, PROMPT_BUDGET_FAILURE_CODE } from '../../services/generation/prompt-budget-failure'

export interface RunFailure {
  title: string
  presentation: WorkflowFailurePresentation
  canResumeOutline: boolean
  canRestartOutline: boolean
}

const hasNote = (failure: Failure | undefined): boolean =>
  failure !== undefined && (failure.note !== undefined || hasNote(failure.because))

export function runFailure(run: WorkflowRun, interfaceLocale: ErrorDisplayLocale): RunFailure {
  const failedStep = run.steps.find(step => step.status === 'failed')
  const currentStep = run.steps[run.currentStepIndex] ?? run.steps[0]
  const failure = run.failure ?? failedStep?.failure
  const locale = errorLocaleForRun(run.uiLocale, interfaceLocale)
  const failureCode = run.failureCode ?? currentStep?.failureCode
  const promptBudgetReport = run.promptBudgetReport ?? currentStep?.promptBudgetReport
  return {
    title: run.title,
    presentation: presentWorkflowFailure(
      failureCode,
      failureCode === PROMPT_BUDGET_FAILURE_CODE && promptBudgetReport
        ? formatPromptBudgetFailure(promptBudgetReport, copyLocale(locale))
        : failure && failureText(locale, failure),
      locale,
      run.type === 'chapter_creation' && run.chapterWordsTarget !== undefined && !(currentStep?.result || '').trim(),
      promptBudgetReport,
      failedStep?.generationActivity ?? currentStep?.generationActivity,
      failure && hasNote(failure) ? failureText(locale, failure) : undefined,
      failure && codeOf(failure),
    ),
    canResumeOutline: failure?.recovery === 'resume-plot-outline',
    canRestartOutline: failure?.recovery === 'restart-plot-outline',
  }
}

export function isCurrentSessionRun(run: Pick<WorkflowRun, 'projectPath' | 'projectSession'>): boolean {
  const project = useProjectStore.getState().currentProject
  return sameProjectPathKey(run.projectPath, project?.path)
    && sameProjectSessionContext(run.projectSession, projectSessionContextFromProject(project))
}

export function openNovelConfigurationFor(run: WorkflowRun): void {
  if (isCurrentSessionRun(run)) navigate({ kind: 'stage', stage: 'setup' })
}

export function openArchitectureFor(run: WorkflowRun): void {
  if (isCurrentSessionRun(run)) navigate({ kind: 'stage', stage: 'architecture' })
}

export function useResumePlotOutline(run: WorkflowRun) {
  const [resuming, setResuming] = useState(false)
  const resume = async () => {
    if (resuming || !run.projectSession || !isCurrentSessionRun(run)) return
    setResuming(true)
    try {
      await launchCreativeWorkflow({ workflow: 'generate_architecture', selectedSteps: ['synopsis'], resumeSynopsis: true }, run.projectSession)
    } catch (error) {
      const detail = displayedErrorMessage(errorLocaleForRun(run.uiLocale, currentInterfaceLocale()), error)
      toast.error(run.uiLocale === 'en-US' ? `Failed to start the continuation: ${detail}` : `续写启动失败：${detail}`)
    } finally {
      setResuming(false)
    }
  }
  return { resuming, resume }
}
