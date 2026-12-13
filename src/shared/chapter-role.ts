// Adapted from PR #309 by SIRIUS (skywolf123), GPL-3.0; see repository LICENSE.
// Stored roles are free text. Select options preserve them without rewriting.

export const CHAPTER_ROLES = [
  '建置',
  '铺垫',
  '发展',
  '冲突',
  '高潮',
  '转折',
  '收尾',
] as const

export type ChapterRole = typeof CHAPTER_ROLES[number]

export interface ChapterRoleLabels {
  zhCN: string
  enUS: string
  jaJP: string
}

export const CHAPTER_ROLE_LABELS: Readonly<Record<ChapterRole, ChapterRoleLabels>> = {
  建置: { zhCN: '建置', enUS: 'Setup', jaJP: '導入' },
  铺垫: { zhCN: '铺垫', enUS: 'Foreshadowing', jaJP: '布石' },
  发展: { zhCN: '发展', enUS: 'Development', jaJP: '展開' },
  冲突: { zhCN: '冲突', enUS: 'Conflict', jaJP: '対立' },
  高潮: { zhCN: '高潮', enUS: 'Climax', jaJP: 'クライマックス' },
  转折: { zhCN: '转折', enUS: 'Turning point', jaJP: '転機' },
  收尾: { zhCN: '收尾', enUS: 'Resolution', jaJP: '結末' },
}

const CHAPTER_ROLE_SET: ReadonlySet<string> = new Set(CHAPTER_ROLES)

const CHAPTER_ROLE_UNSET_LABELS: ChapterRoleLabels = { zhCN: '未设定', enUS: 'Not set', jaJP: '未設定' }

export interface ChapterRoleOption {
  value: string
  labels: ChapterRoleLabels | null
}

export function getChapterRoleLabels(value: unknown): ChapterRoleLabels | null {
  return typeof value === 'string' && CHAPTER_ROLE_SET.has(value)
    ? CHAPTER_ROLE_LABELS[value as ChapterRole]
    : null
}

export function chapterRoleOptions(current: unknown): ChapterRoleOption[] {
  const options: ChapterRoleOption[] = CHAPTER_ROLES.map(role => ({
    value: role,
    labels: CHAPTER_ROLE_LABELS[role],
  }))
  const raw = typeof current === 'string' ? current : ''
  if (!raw.trim()) return [{ value: '', labels: CHAPTER_ROLE_UNSET_LABELS }, ...options]
  if (!CHAPTER_ROLE_SET.has(raw)) options.push({ value: raw, labels: null })
  return options
}

export function chapterRoleSelectValue(current: unknown): string {
  return typeof current === 'string' && current.trim() ? current : ''
}
