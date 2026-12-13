export type DraftStatus = 'draft' | 'revised' | 'reviewed' | 'finalized' | 'superseded' | 'archived'

export interface DraftStatusInfo {
  readOnly: boolean
  label: readonly [zh: string, en: string, ja: string]
}

export const DRAFT_STATUS_INFO: Readonly<Record<DraftStatus, DraftStatusInfo>> = {
  draft: { readOnly: false, label: ['草稿', 'Draft', '草稿'] },
  reviewed: { readOnly: false, label: ['草稿', 'Draft', '草稿'] },
  revised: { readOnly: false, label: ['修稿已合并', 'Revised', '改稿をマージ済み'] },
  finalized: { readOnly: true, label: ['定稿', 'Final', '定稿'] },
  superseded: { readOnly: true, label: ['已被替换的定稿', 'Replaced final', '差し替え前の定稿'] },
  archived: { readOnly: true, label: ['已归档', 'Archived', 'アーカイブ済み'] },
}

export const WORKING_DRAFT_STATUSES = ['draft', 'revised', 'reviewed'] as const satisfies readonly DraftStatus[]

export const WORKING_DRAFT_STATUS_SQL = WORKING_DRAFT_STATUSES.map(status => `'${status}'`).join(',')

export const CURRENT_DRAFT_STATUSES = [...WORKING_DRAFT_STATUSES, 'finalized'] as const satisfies readonly DraftStatus[]

export const CURRENT_DRAFT_STATUS_SQL = CURRENT_DRAFT_STATUSES.map(status => `'${status}'`).join(',')

export const RECEIPTED_DRAFT_STATUSES = ['finalized', 'superseded'] as const satisfies readonly DraftStatus[]

export const RECEIPTED_DRAFT_STATUS_SQL = RECEIPTED_DRAFT_STATUSES.map(status => `'${status}'`).join(',')

export function isReceiptedDraftStatus(status: string): boolean {
  return (RECEIPTED_DRAFT_STATUSES as readonly string[]).includes(status)
}
