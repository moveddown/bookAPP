interface Grammar<Text extends string> {
  readonly grammar: RegExp
  readonly text?: Text
}

type FieldRule = readonly (string | boolean)[] | Grammar<string>
type FieldValue<Rule> = Rule extends readonly (infer Option)[] ? Option : Rule extends Grammar<infer Text> ? Text : never
type ReportFormat = Readonly<Record<string, Readonly<Record<string, FieldRule>>>>

export type WeekLabel = `${number}-W${number}`
type ReleaseVersion = `${number}.${number}.${number}`
export type AppVersion = ReleaseVersion | `${ReleaseVersion}-Preview`

const week: Grammar<WeekLabel> = { grammar: /^20\d{2}-W(?:0[1-9]|[1-4]\d|5[0-3])$/ }
const appVersion: Grammar<AppVersion> = { grammar: /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-Preview)?$/ }
const reportId = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

const platform = ['windows', 'macos'] as const
const yesOrNo = [true, false] as const

const FORMAT_1 = {
  weekly: {
    week,
    appVersion,
    platform,
    statsAge: ['week_1', 'weeks_2_4', 'weeks_5_12', 'weeks_13_plus'],
    daysOpened: ['1', '2-3', '4-7'],
    longestWorkChapters: ['0', '1-9', '10-49', '50-99', '100-299', '300+'],
    modelEndpoint: ['cloud', 'local', 'both', 'none'],
    usedSingleChapter: yesOrNo,
    usedBatchWriting: yesOrNo,
    usedSelectionAi: yesOrNo,
    usedAnnotationRewrite: yesOrNo,
    usedReview: yesOrNo,
    usedRevision: yesOrNo,
    usedKnowledgeSearch: yesOrNo,
    usedKnowledgeImport: yesOrNo,
    usedPlotTree: yesOrNo,
    usedExport: yesOrNo,
    usedReopenFinalized: yesOrNo,
    usedCloudBackup: yesOrNo,
    hasArchitecture: yesOrNo,
    hasBlueprint: yesOrNo,
    hasImitation: yesOrNo,
    hasImportedManuscript: yesOrNo,
    hasStageModels: yesOrNo,
    hasCustomPrompts: yesOrNo,
    hasWritingSkills: yesOrNo,
  },
  newcomer_step: {
    appVersion,
    platform,
    step: ['stats_enabled', 'model_configured', 'first_draft', 'first_finalized'],
  },
  first_connection_failure: {
    appVersion,
    platform,
    failure: ['credential', 'timeout', 'unreachable', 'proxy', 'provider', 'other'],
  },
} as const satisfies ReportFormat

type CurrentFormat = typeof FORMAT_1
export type UsageReportKind = keyof CurrentFormat
export type UsageReportFields<Kind extends UsageReportKind> = {
  readonly [Field in keyof CurrentFormat[Kind]]: FieldValue<CurrentFormat[Kind][Field]>
}
export type UsageReport = {
  readonly [Kind in UsageReportKind]: {
    readonly formatVersion: typeof USAGE_REPORT_FORMAT_VERSION
    readonly kind: Kind
    readonly id: string
    readonly fields: UsageReportFields<Kind>
  }
}[UsageReportKind]

export const USAGE_REPORT_FORMAT_VERSION = 1
export const USAGE_REPORT_MAX_BYTES = 4096
export const USAGE_REPORT_FORMATS: Record<number, ReportFormat> = { [USAGE_REPORT_FORMAT_VERSION]: FORMAT_1 }

export interface AcceptedUsageReport {
  readonly id: string
  readonly kind: string
  readonly formatVersion: number
  readonly fields: Readonly<Record<string, string | boolean>>
}

const ENVELOPE = ['formatVersion', 'kind', 'id', 'fields']

function recordWithExactly(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Object.keys(value).length !== keys.length) return null
  return keys.every(key => Object.hasOwn(value, key)) ? value as Record<string, unknown> : null
}

function accepts(rule: FieldRule, value: unknown): value is string | boolean {
  return 'grammar' in rule
    ? typeof value === 'string' && rule.grammar.test(value)
    : (rule as readonly unknown[]).includes(value)
}

export function acceptUsageReport(value: unknown): AcceptedUsageReport | null {
  const envelope = recordWithExactly(value, ENVELOPE)
  if (!envelope) return null
  const { formatVersion, kind, id } = envelope
  if (typeof formatVersion !== 'number' || typeof kind !== 'string' || typeof id !== 'string' || !reportId.test(id)) return null
  const format = USAGE_REPORT_FORMATS[formatVersion]
  if (!format || !Object.hasOwn(format, kind)) return null
  const rules = Object.entries(format[kind])
  const received = recordWithExactly(envelope.fields, rules.map(([name]) => name))
  if (!received) return null
  const fields: Record<string, string | boolean> = {}
  for (const [name, rule] of rules) {
    const field = received[name]
    if (!accepts(rule, field)) return null
    fields[name] = field
  }
  return { id, kind, formatVersion, fields }
}

export function isoWeekOf(utcDate: Date): WeekLabel {
  const thursday = new Date(utcDate)
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7))
  const year = thursday.getUTCFullYear()
  const dayOfYear = (Date.UTC(year, thursday.getUTCMonth(), thursday.getUTCDate()) - Date.UTC(year, 0, 1)) / 86_400_000
  return `${year}-W${String(Math.floor(dayOfYear / 7) + 1).padStart(2, '0')}` as WeekLabel
}
