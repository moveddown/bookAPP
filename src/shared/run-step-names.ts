import { selectCopy } from '../i18n/core'
import type { InterfaceLocale } from '../i18n/types'
import { FINALIZE_POST_PROCESS_STEP_NAMES, type FinalizePostProcessStepKey } from './finalization-step-error'

export type StepCopy = readonly [zhCN: string, enUS: string, jaJP: string]

/** 运行步骤名的唯一来源：运行只存键和参数，显示时按当前界面语言取文案。 */
const RUN_STEP_NAMES = {
  'architecture.premise': ['故事前提', 'Story premise', '物語の前提'],
  'architecture.characters': ['角色名单', 'Cast', '登場人物'],
  'architecture.worldbuilding': ['世界观', 'World building', '世界観'],
  'architecture.synopsis': ['情节大纲', 'Plot outline', 'プロットアウトライン'],
  'architecture.adopt-characters': ['确认采用角色提议', 'Confirm character adoption', '登場人物の提案の採用を確認'],
  'config.fill': ['智能分析并填充配置', 'Analyze and fill the configuration', '分析して設定を入力'],
  'cast.repair-legacy': ['安全修复旧版角色名单', 'Safely repair the legacy cast', '旧形式の登場人物を安全に修復'],
  'cast.confirm-proposals': ['确认采用角色提议', 'Confirm character proposals', '登場人物の提案を確認'],
  'chapter.draft': ['写稿', 'Draft chapter', '草稿を書く'],
  'chapter.revise': ['修稿', 'Revise draft', '草稿を改稿'],
  'chapter.revise-from-review': ['审稿驱动修稿', 'Revise from review', 'レビューに基づいて改稿'],
  'chapter.review': ['审稿', 'Review chapter', '章をレビュー'],
  'chapter.finalize': ['定稿', 'Finalize chapter', '章を定稿'],
  'chapter.rebuild-post-process': ['重建后处理', 'Rebuild post-processing', '後処理をやり直す'],
  'chapter.continue-selected-draft': ['继续已选正文', 'Continue the selected draft', '選んだ本文の続きを書く'],
  'chapter.review-again': ['第 {chapter} 章 · 重新审稿', 'Chapter {chapter} · Review again', '第 {chapter} 章・もう一度レビュー'],
  'chapter.recover-review-or-revision': ['第 {chapter} 章 · 恢复审稿或修稿', 'Chapter {chapter} · Recover review or revision', '第 {chapter} 章・レビューまたは改稿を再開'],
  'batch.review-draft': ['第 {chapter} 章 · 生成草稿待审', 'Chapter {chapter} · Generate review draft', '第 {chapter} 章・レビュー用の草稿を生成'],
  'batch.auto-finalize': ['第 {chapter} 章 · 自动定稿与后处理', 'Chapter {chapter} · Auto-finalize and post-process', '第 {chapter} 章・自動で定稿と後処理'],
  'blueprints.read-architecture': ['读取架构', 'Read architecture', '構成を読み込む'],
  'blueprints.generate': ['生成蓝图', 'Generate blueprints', 'ブループリントを生成'],
  'import.knowledge': ['导入参照文本与构建知识库', 'Import reference text and build the knowledge base', '参照テキストを取り込んでナレッジベースを作成'],
  'import.global': ['反推设定、架构与角色', 'Infer settings, architecture, and characters', '設定・構成・登場人物を推定'],
  'import.style': ['反推文风', 'Infer writing style', '文体を推定'],
  'import.blueprints': ['为没有蓝图的章反推蓝图', 'Infer blueprints for chapters without one', 'ブループリントのない章のブループリントを推定'],
  'import.author-commit': ['提交权威定稿快照', 'Commit authoritative finalized snapshots', '定稿のスナップショットを確定'],
  'import.author-publish': ['发布实体正文', 'Publish manuscript files', '原稿ファイルを書き出す'],
  'import.author-postprocess': ['更新连续性事实', 'Update continuity facts', '連続性の情報を更新'],
  'import.refresh': ['刷新项目状态', 'Refresh project state', 'プロジェクトの状態を更新'],
  'planning.add-to-knowledge': ['写入项目知识库', 'Add to project knowledge', 'プロジェクトのナレッジベースに追加'],
  'planning.generate-character-candidates': ['生成待确认角色卡', 'Generate character-card candidates', '確認待ちのキャラクターカードを生成'],
  'planning.confirm-character-cards': ['确认并导入角色卡', 'Confirm and import character cards', 'キャラクターカードを確認して取り込む'],
} as const satisfies Record<string, StepCopy>

export type RunStepKey = keyof typeof RUN_STEP_NAMES

export const RUN_STEP_KEYS = Object.keys(RUN_STEP_NAMES) as readonly RunStepKey[]

type Placeholders<T extends string> = T extends `${string}{${infer P}}${infer Rest}` ? P | Placeholders<Rest> : never

/** 文案带占位符的键必须给齐同名参数，不带的键不收参数，漏传或写错名在编译期报错。 */
export type RunStepName = { readonly [K in RunStepKey]: [Placeholders<(typeof RUN_STEP_NAMES)[K][0]>] extends [never]
  ? { readonly key: K; readonly params?: undefined }
  : { readonly key: K; readonly params: Readonly<Record<Placeholders<(typeof RUN_STEP_NAMES)[K][0]>, number>> } }[RunStepKey]

export function runStepCopy(key: RunStepKey): StepCopy {
  return RUN_STEP_NAMES[key]
}

export function runStepName(locale: InterfaceLocale, name: RunStepName): string {
  const [zhCN, enUS, jaJP] = RUN_STEP_NAMES[name.key]
  return selectCopy(locale, zhCN, enUS, jaJP, name.params)
}

/** 落库后处理步骤的唯一显示入口；旧版本落库、现已不存在的键，显示存下的原文。 */
export function postProcessStepName(locale: InterfaceLocale, key: string, step: { readonly storedLabel: string }): string {
  return Object.hasOwn(FINALIZE_POST_PROCESS_STEP_NAMES, key) ? selectCopy(locale, ...FINALIZE_POST_PROCESS_STEP_NAMES[key as FinalizePostProcessStepKey]) : step.storedLabel
}
