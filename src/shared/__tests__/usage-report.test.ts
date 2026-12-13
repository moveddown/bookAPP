import { afterEach, describe, expect, it } from 'vitest'
import { acceptUsageReport, isoWeekOf, USAGE_REPORT_FORMATS, type UsageReport } from '../usage-report'

const id = '3f0c1f2e-8a4b-4c5d-9e6f-0123456789ab'

const weekly: UsageReport = {
  formatVersion: 1,
  kind: 'weekly',
  id,
  fields: {
    week: '2027-W03',
    appVersion: '1.5.6',
    platform: 'windows',
    statsAge: 'weeks_2_4',
    daysOpened: '2-3',
    longestWorkChapters: '50-99',
    modelEndpoint: 'cloud',
    usedSingleChapter: true,
    usedBatchWriting: false,
    usedSelectionAi: true,
    usedAnnotationRewrite: false,
    usedReview: true,
    usedRevision: true,
    usedKnowledgeSearch: false,
    usedKnowledgeImport: false,
    usedPlotTree: false,
    usedExport: true,
    usedReopenFinalized: false,
    usedCloudBackup: false,
    hasArchitecture: true,
    hasBlueprint: true,
    hasImitation: false,
    hasImportedManuscript: false,
    hasStageModels: false,
    hasCustomPrompts: false,
    hasWritingSkills: true,
  },
}
const step: UsageReport = { formatVersion: 1, kind: 'newcomer_step', id, fields: { appVersion: '1.5.6', platform: 'macos', step: 'first_draft' } }
const failure: UsageReport = { formatVersion: 1, kind: 'first_connection_failure', id, fields: { appVersion: '1.6.0-Preview', platform: 'macos', failure: 'proxy' } }

const withField = (name: string, value: unknown) => ({ ...weekly, fields: { ...weekly.fields, [name]: value } })
const withoutField = (name: string) => ({ ...weekly, fields: Object.fromEntries(Object.entries(weekly.fields).filter(([key]) => key !== name)) })

describe('acceptUsageReport', () => {
  it.each([weekly, step, failure])('收下格式 1 的 $kind', report => {
    expect(acceptUsageReport(report)).toEqual(report)
  })

  it('任何一个字段填入作品文字都拒收', () => {
    for (const report of [weekly, step, failure]) {
      for (const name of Object.keys(report.fields)) {
        for (const text of ['青铜门后的女孩', '', `${(report.fields as Record<string, unknown>)[name]} `]) {
          expect(acceptUsageReport({ ...report, fields: { ...report.fields, [name]: text } }), name).toBeNull()
        }
      }
    }
  })

  it.each([
    ['字段里多一项', withField('title', '某书')],
    ['少一个字段', withoutField('usedExport')],
    ['信封里多一项', { ...weekly, deviceId: id }],
    ['未知选项', withField('platform', 'linux')],
    ['用数字代替是否', withField('usedExport', 1)],
    ['不存在的周', withField('week', '2027-W54')],
    ['版本号带附加文字', withField('appVersion', '1.5.6-secret')],
    ['不是随机号', { ...weekly, id: 'ethan-pc' }],
    ['没见过的格式版本', { ...weekly, formatVersion: 2 }],
    ['格式版本写成字符串', { ...weekly, formatVersion: '1' }],
    ['没见过的种类', { ...weekly, kind: 'toString' }],
    ['另一种报告的字段', { ...weekly, fields: step.fields }],
    ['字段是数组', { ...weekly, fields: [] }],
    ['空值', null],
    ['文字', 'weekly'],
  ])('拒收：%s', (_name, value) => {
    expect(acceptUsageReport(value)).toBeNull()
  })

  it('按字段表的顺序重排，不留下发送方的键序', () => {
    const reversed = { ...step, fields: Object.fromEntries(Object.entries(step.fields).reverse()) }
    expect(JSON.stringify(acceptUsageReport(reversed)?.fields)).toBe(JSON.stringify(step.fields))
  })

  describe('加了新格式版本以后', () => {
    afterEach(() => { delete USAGE_REPORT_FORMATS[2] })

    it('旧版本照收，每个版本只按自己的字段校验', () => {
      USAGE_REPORT_FORMATS[2] = { newcomer_step: { ...USAGE_REPORT_FORMATS[1]!.newcomer_step, theme: ['light', 'dark'] } }
      const next = { ...step, formatVersion: 2, fields: { ...step.fields, theme: 'dark' } }

      expect(acceptUsageReport(step)).toEqual(step)
      expect(acceptUsageReport(next)).toEqual(next)
      expect(acceptUsageReport({ ...next, formatVersion: 1 })).toBeNull()
      expect(acceptUsageReport({ ...step, formatVersion: 2 })).toBeNull()
    })
  })
})

describe('isoWeekOf', () => {
  it.each([
    ['2026-12-12T00:00:00Z', '2026-W50'],
    ['2026-12-31T23:59:59Z', '2026-W53'],
    ['2027-01-03T23:59:59Z', '2026-W53'],
    ['2027-01-04T00:00:00Z', '2027-W01'],
    ['2024-12-30T00:00:00Z', '2025-W01'],
  ])('%s 属于 %s', (date, week) => {
    expect(isoWeekOf(new Date(date))).toBe(week)
  })
})
