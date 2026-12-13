import type { LocalizedText } from '../i18n/core'
import type { ModelProfile, ProjectSessionContext } from '../shared/ipc-channels'
import type { Locale } from '../i18n/types'
import { isProjectSessionCurrent } from '../components/project-session-gate'
import { useLLMStore } from '../stores/llm-store'
import { currentInterfaceLocale, useLocaleStore } from '../stores/locale-store'
import { note } from '../shared/failure'
import { failureOr, failureText, reasonOf } from '../i18n/app-errors'
import { useWorkflowStore, workflowResourceConflictMessage } from '../stores/workflow-store'
import { readWritableChapters, type WritableChapters } from './authoritative-chapter-sequence'
import { readConsistencyPreflight, type ConsistencyPreflightResult } from './consistency-preflight'
import { ipc } from './ipc-client'
import { guardChapterWriting } from './workflow-guards'
import type { ChapterWritePrefill } from '../stores/layout-store'
import { filledBlueprintBridge, type BlueprintBridge } from '../shared/blueprint-bridge-fields'
import { createChapterWorkflow } from './workflows/chapter-workflow'
import type { ChapterBlueprint } from './workflows/directory-workflow'
import {
  createChapterInfoFromDialogInput,
  DEFAULT_CHAPTER_WORDS_TARGET,
  normalizeChapterWordsTarget,
} from './workflows/chapter-creation-parameters'

const READ_FAILED = note(
  '没能读取已定稿章节，这次没有开始写作。请再试一次。',
  "Couldn't read the finalized chapters, so writing didn't start. Try again.",
  '確定済みの章を読み込めなかったため、執筆を開始していません。もう一度お試しください。',
)

export interface ChapterWriteForm extends BlueprintBridge {
  chapterNumber: number | ''
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string
  suspenseHook: string
  userGuidance: string
  knowledgeHint: string
  wordsTarget: number | ''
}

export function isGenerationModel(model: ModelProfile): boolean {
  return model.purposes.includes('generation')
}

export function availableGenerationModelId(
  models: ModelProfile[],
  modelId: string | null | undefined,
): string | null {
  return modelId && models.some(model => model.id === modelId && isGenerationModel(model))
    ? modelId
    : null
}

export function preferredGenerationModelId(models: ModelProfile[], defaultModelId: string | null): string | null {
  return availableGenerationModelId(models, defaultModelId)
    ?? models.find(isGenerationModel)?.id
    ?? null
}

export function chapterDefaultWordsTarget(wordsPerChapter: number | undefined): number {
  return normalizeChapterWordsTarget(wordsPerChapter, DEFAULT_CHAPTER_WORDS_TARGET)
}

export function blueprintWritePrefill(blueprint: ChapterBlueprint): ChapterWritePrefill {
  return {
    title: blueprint.title,
    role: blueprint.role,
    purpose: blueprint.purpose,
    keyEvents: blueprint.keyEvents,
    characters: blueprint.characters.join('、'),
    suspenseHook: blueprint.suspenseHook || '',
    userGuidance: blueprint.userGuidance || '',
    ...filledBlueprintBridge(blueprint),
  }
}

export function chapterWriteFormFromPrefill(prefill: Partial<ChapterWritePrefill> & { chapterNumber?: number }, defaultWordsTarget: number): ChapterWriteForm {
  return {
    chapterNumber: Number(prefill.chapterNumber) || 1,
    title: String(prefill.title || ''),
    role: String(prefill.role ?? '发展'),
    purpose: String(prefill.purpose || ''),
    keyEvents: String(prefill.keyEvents || ''),
    characters: String(prefill.characters || ''),
    suspenseHook: String(prefill.suspenseHook || ''),
    userGuidance: String(prefill.userGuidance || ''),
    knowledgeHint: '',
    wordsTarget: defaultWordsTarget,
    ...filledBlueprintBridge(prefill),
  }
}

export function generationModelError(models: ModelProfile[], selectedModelId: string | null, text: LocalizedText): string | null {
  if (!models.some(isGenerationModel)) {
    return text(
      '没有已配置且可用于文本生成的模型。请在设置中添加或启用一项生成模型。',
      'No configured model can generate text. Add or enable a generation model in Settings.',
      '文章を生成できるモデルがありません。設定で生成モデルを追加するか、有効にしてください。',
    )
  }
  return availableGenerationModelId(models, selectedModelId)
    ? null
    : text(
      '所选创作模型已不可用。请选择一项可用于文本生成的模型后再试。',
      'The selected writing model is no longer available. Select a compatible generation model and try again.',
      '選択した執筆モデルは使えません。文章を生成できるモデルを選び直してください。',
    )
}

export interface ChapterWriteLaunch {
  session: ProjectSessionContext
  form: ChapterWriteForm
  generationModelId: string | null
  wordsPerChapter: number | undefined
  ignoreFindingsOnce: boolean
  locale: Locale
}

export type ChapterWriteOutcome =
  | { kind: 'stale' }
  | { kind: 'authority-error'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'pending'; message: string }
  | { kind: 'preflight'; preflight: ConsistencyPreflightResult }
  | { kind: 'started' }

export async function launchChapterWrite({
  session, form, generationModelId, wordsPerChapter, ignoreFindingsOnce, locale,
}: ChapterWriteLaunch): Promise<ChapterWriteOutcome> {
  const text = useLocaleStore.getState().text
  const addLog = useWorkflowStore.getState().addLog
  const projectPath = session.projectPath
  const modelError = generationModelError(useLLMStore.getState().models, generationModelId, text)
  if (modelError) {
    addLog('error', modelError)
    return { kind: 'blocked', message: modelError }
  }
  const unavailableModel = text(
    '所选创作模型已不可用。请选择一项可用于文本生成的模型后再试。',
    'The selected writing model is no longer available. Select a compatible generation model and try again.',
    '選択した執筆モデルは使えません。文章を生成できるモデルを選び直してください。',
  )

  const targetChapter = Number(form.chapterNumber) || 1
  let chapters: WritableChapters
  try {
    chapters = await readWritableChapters(session, locale)
  } catch (error) {
    if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
    return { kind: 'authority-error', message: failureText(currentInterfaceLocale(), failureOr(READ_FAILED, reasonOf(error))) }
  }
  if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
  if (!chapters.writable.includes(targetChapter)) {
    return { kind: 'blocked', message: text(
      `第 ${targetChapter} 章现在还不能写。现在可以写第 ${chapters.writable.join('、')} 章，从蓝图进入。`,
      `Chapter ${targetChapter} cannot be written yet. You can write ${chapters.writable.length === 1 ? 'Chapter' : 'Chapters'} ${chapters.writable.join(', ')} now; ${chapters.writable.length === 1 ? 'open its blueprint' : 'open a blueprint for one of them'}.`,
      `第${targetChapter}章はまだ執筆できません。「章のブループリント」から${chapters.writable.map(n => `第${n}章`).join('、')}を開いて執筆できます。`,
    ) }
  }

  const guard = await guardChapterWriting(targetChapter, projectPath, session)
  if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
  if (!availableGenerationModelId(useLLMStore.getState().models, generationModelId)) {
    return { kind: 'blocked', message: unavailableModel }
  }
  if (!guard.ok) {
    return { kind: guard.pending ? 'pending' : 'blocked', message: failureText(currentInterfaceLocale(), { note: guard.note ?? note('前置条件未满足', 'Prerequisites are not met.', '執筆を開始する条件が揃っていません。') }) }
  }

  if (!ignoreFindingsOnce) {
    try {
      const persisted = await ipc.invokeWithProjectSession(session, 'db:blueprint-get', targetChapter, projectPath)
      const preflight = await readConsistencyPreflight(session, [{
        chapterNumber: targetChapter,
        title: form.title,
        role: form.role,
        purpose: form.purpose,
        keyEvents: form.keyEvents,
        characters: form.characters.split(/[、,，]/u).map(value => value.trim()).filter(Boolean),
        suspenseHook: persisted?.suspenseHook ?? '',
        userGuidance: form.userGuidance,
        notes: persisted?.notes ?? '',
        ...filledBlueprintBridge(persisted ?? {}),
      }])
      if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
      if (preflight.findings.length > 0) return { kind: 'preflight', preflight }
    } catch {
      if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
      addLog('info', text(
        '一致性证据暂时不可用；本次创作仍会继续。',
        'Continuity evidence is temporarily unavailable; writing will continue.',
        '整合性の確認に必要な情報を取得できませんでした。執筆を続けます。',
      ))
    }
  }

  const wordsTarget = normalizeChapterWordsTarget(form.wordsTarget, wordsPerChapter)
  const frozenGenerationModelId = availableGenerationModelId(useLLMStore.getState().models, generationModelId)
  if (!frozenGenerationModelId) return { kind: 'blocked', message: unavailableModel }

  const workflow = createChapterWorkflow(createChapterInfoFromDialogInput({
    ...form,
    projectPath,
    knowledgeQueryHint: form.knowledgeHint,
    wordsTarget,
    defaultWordsTarget: wordsPerChapter ?? DEFAULT_CHAPTER_WORDS_TARGET,
  }), session, { generationModelId: frozenGenerationModelId })

  if (!isProjectSessionCurrent(session)) return { kind: 'stale' }
  const resourceConflict = useWorkflowStore.getState().getResourceConflict(workflow)
  if (resourceConflict) {
    return { kind: 'blocked', message: workflowResourceConflictMessage(locale, resourceConflict.title) }
  }
  void useWorkflowStore.getState().startWorkflow(workflow, false)
  return { kind: 'started' }
}
