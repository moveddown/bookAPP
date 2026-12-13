import type { LocalizedText } from '../../i18n/core'
import type { EditorTab } from '../../stores/editor-store'
import type { ResourcePage, WorkStage } from '../../stores/navigation/navigation-intents'
import type { ChapterPhase } from '../../stores/navigation/stage-progress'

export const STAGE_NAMES: Record<WorkStage, [string, string, string]> = {
  setup: ['设定', 'Setup', '作品設定'],
  architecture: ['架构', 'Architecture', '物語の構成'],
  blueprint: ['蓝图', 'Blueprint', 'ブループリント'],
  manuscript: ['正文', 'Manuscript', '本文'],
}

export const CHAPTER_PHASE_TEXT: Record<ChapterPhase, [string, string, string]> = {
  todo: ['待写', 'To write', '執筆待ち'],
  draft: ['待审稿', 'To review', 'レビュー待ち'],
  reviewed: ['待修稿', 'To revise', '改稿待ち'],
  merge: ['待合并', 'To merge', 'マージ待ち'],
  revised: ['待定稿', 'To finalize', '定稿待ち'],
  final: ['定稿', 'Final', '定稿'],
}

export const CHAPTER_RUNNING_TEXT: [string, string, string] = ['生成中', 'Writing', '生成中']

export const RESOURCE_NAMES: Record<ResourcePage, [string, string, string]> = {
  plot: ['剧情与伏笔', 'Plot & threads', 'プロットと伏線'],
  knowledge: ['知识库', 'Knowledge base', 'ナレッジベース'],
  history: ['版本历史', 'Version history', 'バージョン履歴'],
}

const PAGE_TAB_NAMES: Partial<Record<EditorTab['type'], [string, string, string]>> = {
  config: STAGE_NAMES.setup,
  'world-building': STAGE_NAMES.architecture,
  character: ['角色名单', 'Cast', '登場人物一覧'],
  'chapter-card': STAGE_NAMES.blueprint,
  'narrative-thread': RESOURCE_NAMES.plot,
  knowledge: RESOURCE_NAMES.knowledge,
  'version-history': RESOURCE_NAMES.history,
}

export function stageTabName(tab: Pick<EditorTab, 'type' | 'name' | 'planningRecovery'>, text: LocalizedText): string {
  const name = tab.planningRecovery ? undefined : PAGE_TAB_NAMES[tab.type]
  return name ? text(...name) : tab.name
}
