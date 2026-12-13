import type { LocalizedText } from '../../../i18n/core'
import type { Locale } from '../../../i18n/types'

export function clockTime(at: string | Date | undefined, locale: Locale): string {
  if (!at) return ''
  const time = new Date(at)
  return Number.isNaN(time.getTime()) ? '—' : time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function durationText(milliseconds: number, text: LocalizedText): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000))
  if (seconds < 60) return text(`${seconds} 秒`, `${seconds}s`, `${seconds}秒`)
  const minutes = Math.floor(seconds / 60)
  return text(`${minutes} 分 ${seconds % 60} 秒`, `${minutes}m ${seconds % 60}s`, `${minutes}分${seconds % 60}秒`)
}

export function stepDuration(startedAt: string | undefined, completedAt: string | undefined, text: LocalizedText): string {
  if (!startedAt || !completedAt) return ''
  return durationText(Date.parse(completedAt) - Date.parse(startedAt), text)
}

const PURPOSES: Record<string, [string, string, string]> = {
  generation: ['生成', 'Generation', '生成'],
  'chapter-draft': ['写正文', 'Chapter draft', '本文を執筆'],
  'chapter-draft-short-outline': ['写细纲', 'Chapter outline', '詳細なアウトラインを作成'],
  'chapter-draft-continuation': ['续写正文', 'Draft continuation', '本文の続きを執筆'],
  'chapter-draft-condense': ['压缩正文', 'Draft condensing', '本文を短くする'],
  'review-chapter': ['审稿', 'Review', 'レビュー'],
  'chapter-review': ['审稿', 'Review', 'レビュー'],
  'refine-draft': ['修稿', 'Revision', '改稿'],
  'refine-from-review': ['按审稿修稿', 'Revision from review', 'レビューに沿って改稿'],
  'character-state': ['角色状态', 'Character state', '人物の状態'],
  'finalized-character-state': ['角色状态', 'Character state', '人物の状態'],
  'chapter-blueprint-directory': ['生成蓝图', 'Blueprints', 'ブループリントを生成'],
  'generate-core-seed': ['填充设定', 'Setup fill', '作品設定を補完'],
  'generate-world-building': ['世界观', 'World-building', '世界観'],
  'generate-plot-outline': ['情节大纲', 'Plot outline', 'プロットアウトライン'],
  'planning-material-character-extraction': ['提取角色卡', 'Character extraction', '人物カードを抽出'],
  'plot-tree-snapshot': ['剧情树', 'Plot tree', 'プロットツリー'],
  'blueprint-continuity-check': ['检查蓝图', 'Blueprint check', 'ブループリントをチェック'],
  'blueprint-continuity-suggest': ['检查后续蓝图', 'Later blueprint check', '後続のブループリントをチェック'],
}

export function callPurpose(purpose: string, text: LocalizedText): string {
  const known = PURPOSES[purpose]
  return known ? text(...known) : purpose || '—'
}

export function compactNumber(value: number | null, locale: Locale): string {
  if (value === null) return '—'
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}
