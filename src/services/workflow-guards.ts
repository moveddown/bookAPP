import { useProjectStore } from '../stores/project-store'
import { ipc } from './ipc-client'
import type { ProjectData, ProjectSessionContext } from '../shared/ipc-channels'
import {
  projectSessionContextFromProject,
  sameProjectPathKey,
  sameProjectSessionContext,
} from '../shared/project-session-context'
import { ARCH_STEP_NAMES } from './architecture-step-selection'
import type { ErrorDisplayLocale, InterfaceLocale } from '../i18n/types'
import { authorError, catalogNote } from '../i18n/app-errors'
import { authorOwned, note, type AuthorError, type AuthorNote } from '../shared/failure'

import { readPostProcessStatus, getChapterFinalizeScope, getFailedStepLabels } from './workflows/workflow-utils'

export interface GuardResult {
  ok: boolean
  note?: AuthorNote
  action?: 'open-config' | 'open-world-building' | 'open-blueprint'
  pending?: true
}

export function guardStop(locale: ErrorDisplayLocale, guard: GuardResult, fallback: AuthorNote): AuthorError {
  return authorError(locale, { note: guard.note ?? fallback })
}

function captureGuardProject(
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): { project: ProjectData; projectPath: string; projectSession: ProjectSessionContext } | null {
  const project = useProjectStore.getState().currentProject
  const projectSession = projectSessionContextFromProject(project)
  if (
    !project
    || !projectSession
    || (expectedProjectPath && !sameProjectPathKey(project.path, expectedProjectPath))
    || (expectedProjectSession && !sameProjectSessionContext(expectedProjectSession, projectSession))
  ) return null
  return { project, projectPath: expectedProjectPath ?? project.path, projectSession }
}

export function guardArchitectureGeneration(
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): GuardResult {
  const captured = captureGuardProject(expectedProjectPath, expectedProjectSession)
  if (!captured) {
    return {
      ok: false,
      note: catalogNote('error.openOrCreateProjectFirst'),
    }
  }

  const { project } = captured
  const { coreOutline, protagonistProfile, worldSetting, genre } = project.novelConfig

  const hasConfig = !!(
    coreOutline?.trim() ||
    protagonistProfile?.trim() ||
    worldSetting?.trim()
  )

  if (!hasConfig) {
    return {
      ok: false,
      note: genre
        ? catalogNote('error.architectureConfigMissing', { genre: authorOwned(genre) })
        : catalogNote('error.architectureConfigMissingNoGenre'),
      action: 'open-config',
    }
  }

  return { ok: true }
}

export async function guardDirectoryGeneration(
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): Promise<GuardResult> {
  const captured = captureGuardProject(expectedProjectPath, expectedProjectSession)
  if (!captured) {
    return {
      ok: false,
      note: catalogNote('error.openOrCreateProjectFirst'),
    }
  }

  const { projectPath, projectSession } = captured
  const core = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-get', projectPath)
  const missing: (readonly [string, string, string])[] = []

  const checkHasContent = (text: string | null | undefined) => text && text.length > 50 && !text.includes('> 待生成')

  const premiseMissing = !core || !checkHasContent(core.premise)
  if (!core || !checkHasContent(core.charactersArch)) missing.push(ARCH_STEP_NAMES.characters)
  if (!core || !checkHasContent(core.worldbuilding)) missing.push(['世界观', 'Worldbuilding', '世界観'])
  if (!core || !checkHasContent(core.synopsis)) missing.push(['情节大纲', 'Plot outline', 'プロットアウトライン'])

  if (premiseMissing) {
    return {
      ok: false,
      note: note(
        '还没有「故事前提」，章节蓝图要靠它。\n\n请先在「故事架构」点「AI 生成架构」生成故事前提。',
        'There is no story premise yet, and chapter blueprints depend on it.\n\nGenerate it in Story Architecture first.',
        '章のブループリントには物語の前提が必要です。\n\n「物語の構成」で「AIで物語の構成を生成」を選び、前提を生成してください。',
      ),
      action: 'open-world-building',
    }
  }

  const chars = await ipc.invokeWithProjectSession(projectSession, 'db:character-get-all', projectPath)
  if (chars.length === 0) {
    return {
      ok: false,
      note: note(
        '角色卡不存在。\n\n请先在架构里生成角色名单，或手动添加角色。',
        'No character cards exist.\n\nGenerate the cast in the architecture, or add characters manually.',
        '人物カードがありません。\n\n「物語の構成」で登場人物一覧を生成するか、人物を手動で追加してください。',
      ),
    }
  }

  if (missing.length > 0) {
    const labels = (index: 0 | 1 | 2) => authorOwned(missing.map(label => `• ${label[index]}`).join('\n'))
    return {
      ok: true,
      note: note(
        `注意：以下架构信息尚未生成，蓝图质量可能受影响：\n{zhLabels}\n\n建议先生成完整架构，或继续使用现有内容。`,
        `The following architecture sections have not been generated, which may affect blueprint quality:\n{enLabels}\n\nGenerate the complete architecture first, or continue with the available content.`,
        '次の構成項目が未生成のため、ブループリントの品質に影響する可能性があります。\n{jaLabels}\n\n先に構成全体を生成するか、今ある内容で続けてください。',
        { zhLabels: labels(0), enLabels: labels(1), jaLabels: labels(2) },
      ),
    }
  }

  return { ok: true }
}

export async function guardChapterWriting(
  targetChapterNumber?: number,
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): Promise<GuardResult> {
  const captured = captureGuardProject(expectedProjectPath, expectedProjectSession)
  if (!captured) {
    return {
      ok: false,
      note: catalogNote('error.openOrCreateProjectFirst'),
    }
  }

  const { projectPath, projectSession } = captured
  const blueprints = await ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get-all', projectPath)
  if (blueprints.length === 0) {
    return {
      ok: false,
      note: note(
        '还没有章节蓝图。\n\n请先在「章节蓝图」点「AI 生成蓝图」，再回来写稿。',
        'No chapter blueprints have been generated.\n\nGenerate chapter blueprints first, then return to draft the chapter.',
        '章のブループリントがまだありません。\n\n「章のブループリント」で「AIでブループリントを生成」を選んでから、執筆に戻ってください。',
      ),
      action: 'open-blueprint',
    }
  }

  const chars = await ipc.invokeWithProjectSession(projectSession, 'db:character-get-all', projectPath)
  if (chars.length === 0) {
    return {
      ok: false,
      note: note(
        '角色卡不存在，AI 写稿要用角色状态。\n\n请先在架构里生成角色名单，或手动添加角色。',
        'No character cards exist, and AI drafting needs character state.\n\nGenerate the cast in the architecture, or add characters manually.',
        'AIの執筆に必要な人物カードがありません。\n\n「物語の構成」で登場人物一覧を生成するか、人物を手動で追加してください。',
      ),
    }
  }

  if (targetChapterNumber && targetChapterNumber > 1) {
    const prevChapter = targetChapterNumber - 1
    const prevDraftMeta = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-finalized', prevChapter, projectPath)
    if (!prevDraftMeta) {
      return {
        ok: false,
        note: note(
          `第 {prevChapter} 章尚未定稿，AI 读不到它的结尾和要点。\n\n请在「正文」打开第 {prevChapter} 章定稿，再写这一章。`,
          `Chapter {prevChapter} isn't finalized, so AI can't read its ending and notes.\n\nOpen Chapter {prevChapter} in Manuscript and finalize it, then write this chapter.`,
          '第{prevChapter}章が未定稿のため、AIは結末と要点を参照できません。\n\n「本文」で第{prevChapter}章を開いて定稿してから、この章を執筆してください。',
          { prevChapter },
        ),
      }
    }

    const prevScope = getChapterFinalizeScope(prevChapter)
    const prevStatus = await readPostProcessStatus(projectPath, prevScope, projectSession)
    if (prevStatus && !prevStatus.allCriticalPassed) {
      const { useWorkflowStore, workflowResourceKey } = await import('../stores/workflow-store')
      const criticalFailed = Object.values(prevStatus.steps).some(step => step.critical && !step.ok && step.error)
      const stillRunning = !criticalFailed && useWorkflowStore.getState().activeRuns.some(run => sameProjectPathKey(run.projectPath, projectPath)
        && run.resourceKeys?.includes(workflowResourceKey('chapter', prevChapter)))
      if (stillRunning) {
        return {
          ok: false,
          pending: true,
          note: note(
            `第 {prevChapter} 章已定稿，后台还在整理这一章，很快就好，请稍后再试。`,
            `Chapter {prevChapter} is finalized and is still being processed in the background. This won't take long; try again in a moment.`,
            `第{prevChapter}章は定稿済みで、バックグラウンドでまだ整理しています。まもなく終わるので、少し待ってからもう一度お試しください。`,
            { prevChapter },
          ),
        }
      }
      const labels = (locale: InterfaceLocale) => authorOwned(getFailedStepLabels(prevStatus, locale).map(label => `• ${label}`).join('\n'))
      return {
        ok: false,
        note: note(
          `第 {prevChapter} 章定稿后处理未完成：\n{zhLabels}\n\n请在「正文」打开第 {prevChapter} 章，处理「定稿后处理」里失败的步骤。`,
          `Chapter {prevChapter} is finalized, but some steps after finalization failed:\n{enLabels}\n\nOpen Chapter {prevChapter} in Manuscript and fix the failed steps under After finalization.`,
          '第{prevChapter}章は定稿済みですが、次の処理が完了していません。\n{jaLabels}\n\n「本文」で第{prevChapter}章を開き、「定稿後処理」で失敗したステップを確認してください。',
          { prevChapter, zhLabels: labels('zh-CN'), enLabels: labels('en-US'), jaLabels: labels('ja-JP') },
        ),
      }
    }
  }

  return { ok: true }
}

export async function guardCharacterRegeneration(
  expectedProjectSession?: ProjectSessionContext,
): Promise<GuardResult> {
  const captured = captureGuardProject(undefined, expectedProjectSession)
  if (!captured) {
    return {
      ok: false,
      note: catalogNote('error.openOrCreateProjectFirst'),
    }
  }

  const blueprints = await ipc.invokeWithProjectSession(
    captured.projectSession,
    'db:blueprint-get-all',
    captured.projectPath,
  )
  if (blueprints.length > 0) {
    return {
      ok: false,
      note: catalogNote('error.characterRegenerationBlocked'),
    }
  }

  return { ok: true }
}

export async function guardRepairPostProcess(
  chapterNumber: number,
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): Promise<GuardResult> {
  const captured = captureGuardProject(expectedProjectPath, expectedProjectSession)
  if (!captured) {
    return { ok: false, note: catalogNote('error.openOrCreateProjectFirst') }
  }

  const maxFinalized = await ipc.invokeWithProjectSession(
    captured.projectSession,
    'db:draft-get-max-finalized-chapter',
    captured.projectPath,
  )
  if (maxFinalized === 0) {
    return { ok: false, note: note('尚无已定稿章节，无法执行修复操作。', 'No chapter has been finalized yet, so there is nothing to repair.', '定稿済みの章がないため、修復するものはありません。') }
  }
  if (chapterNumber === maxFinalized) return { ok: true }

  const status = await readPostProcessStatus(captured.projectPath, getChapterFinalizeScope(chapterNumber), captured.projectSession)
  if (!status || Object.values(status.steps).some(step => !step.ok)) return { ok: true }
  return {
    ok: false,
    note: note(
      `第 {chapterNumber} 章的定稿后处理已经全部完成，没有需要修复的步骤。`,
      `Post-processing for Chapter {chapterNumber} has already finished, so there is no step to repair.`,
      '第{chapterNumber}章の定稿後処理はすべて完了しています。修復するステップはありません。',
      { chapterNumber },
    ),
  }
}
