import { localDay } from '../../../src/shared/writing-stats'
import {
  acceptUsageReport,
  isoWeekOf,
  USAGE_REPORT_FORMAT_VERSION,
  USAGE_REPORT_FORMATS,
  type AppVersion,
  type UsageReport,
  type UsageReportFields,
} from '../../../src/shared/usage-report'
import type { SentUsageReport, UsedFeature } from '../../../src/shared/usage-stats'

type WeeklyFields = UsageReportFields<'weekly'>
export type Possession = Extract<keyof WeeklyFields, `has${string}`>
export type NewcomerStep = UsageReportFields<'newcomer_step'>['step']
export type ConnectionFailure = UsageReportFields<'first_connection_failure'>['failure']
type Milestone = NewcomerStep | 'first_connection_failure'

export interface UsageProfile {
  readonly appVersion: AppVersion
  readonly platform: WeeklyFields['platform']
  readonly modelEndpoint: WeeklyFields['modelEndpoint']
  readonly has: readonly Possession[]
}

export interface UsageState {
  readonly enabledMonday: string
  readonly newcomer: boolean
  readonly reached: readonly Milestone[]
  readonly longestWorkChapters: number
  readonly week: {
    readonly monday: string
    readonly id: string
    readonly days: readonly string[]
    readonly used: readonly UsedFeature[]
    readonly has: readonly Possession[]
    readonly profile: UsageProfile
  }
  readonly outbox: readonly UsageReport[]
  readonly sentNewcomerReports: readonly SentUsageReport[]
  readonly lastSentAt: string | null
}

type NewId = () => string

const WEEK_MS = 7 * 86_400_000
const weeklyFieldNames = Object.keys(USAGE_REPORT_FORMATS[USAGE_REPORT_FORMAT_VERSION]!.weekly!)
const USED_FEATURES = weeklyFieldNames.filter(name => name.startsWith('used')) as UsedFeature[]
const POSSESSIONS = weeklyFieldNames.filter(name => name.startsWith('has')) as Possession[]

function mondayOf(now: Date): string {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  return localDay(monday)
}

const utcDay = (day: string) => new Date(`${day}T00:00:00Z`)
const including = <T>(list: readonly T[], item: T): readonly T[] => list.includes(item) ? list : [...list, item]
const flags = <Name extends string>(names: readonly Name[], on: readonly Name[]) =>
  Object.fromEntries(names.map(name => [name, on.includes(name)])) as Record<Name, boolean>

const newWeek = (now: Date, profile: UsageProfile, newId: NewId): UsageState['week'] =>
  ({ monday: mondayOf(now), id: newId(), days: [localDay(now)], used: [], has: [], profile })

export function enabledState(now: Date, newcomer: boolean, profile: UsageProfile, newId: NewId): UsageState {
  return {
    enabledMonday: mondayOf(now), newcomer, reached: [], longestWorkChapters: 0, week: newWeek(now, profile, newId),
    outbox: [], sentNewcomerReports: [], lastSentAt: null,
  }
}

function statsAge({ enabledMonday, week }: UsageState): WeeklyFields['statsAge'] {
  const weeks = Math.round((utcDay(week.monday).getTime() - utcDay(enabledMonday).getTime()) / WEEK_MS) + 1
  if (weeks <= 1) return 'week_1'
  if (weeks <= 4) return 'weeks_2_4'
  return weeks <= 12 ? 'weeks_5_12' : 'weeks_13_plus'
}

function daysOpened(days: number): WeeklyFields['daysOpened'] {
  if (days <= 1) return '1'
  return days <= 3 ? '2-3' : '4-7'
}

function chapterBand(chapters: number): WeeklyFields['longestWorkChapters'] {
  if (chapters === 0) return '0'
  if (chapters < 10) return '1-9'
  if (chapters < 50) return '10-49'
  if (chapters < 100) return '50-99'
  return chapters < 300 ? '100-299' : '300+'
}

export function weeklyReport(state: UsageState): UsageReport {
  const { profile } = state.week
  return {
    formatVersion: USAGE_REPORT_FORMAT_VERSION,
    kind: 'weekly',
    id: state.week.id,
    fields: {
      week: isoWeekOf(utcDay(state.week.monday)),
      appVersion: profile.appVersion,
      platform: profile.platform,
      statsAge: statsAge(state),
      daysOpened: daysOpened(state.week.days.length),
      longestWorkChapters: chapterBand(state.longestWorkChapters),
      modelEndpoint: profile.modelEndpoint,
      ...flags(USED_FEATURES, state.week.used),
      ...flags(POSSESSIONS, [...state.week.has, ...profile.has]),
    },
  }
}

export function openedAt(state: UsageState, now: Date, profile: UsageProfile, newId: NewId): UsageState {
  if (mondayOf(now) <= state.week.monday) return { ...state, week: { ...state.week, days: including(state.week.days, localDay(now)), profile } }
  return {
    ...state,
    outbox: [...state.outbox.filter(report => report.kind !== 'weekly'), weeklyReport(state)],
    week: newWeek(now, profile, newId),
  }
}

export const used = (state: UsageState, feature: UsedFeature): UsageState =>
  ({ ...state, week: { ...state.week, used: including(state.week.used, feature) } })

export const sawWork = (state: UsageState, has: readonly Possession[], finalizedChapters: number): UsageState => ({
  ...state,
  longestWorkChapters: Math.max(state.longestWorkChapters, finalizedChapters),
  week: { ...state.week, has: has.reduce(including, state.week.has) },
})

function reach(state: UsageState, milestone: Milestone, report: UsageReport): UsageState {
  if (!state.newcomer || state.reached.includes(milestone)) return state
  return { ...state, reached: [...state.reached, milestone], outbox: [...state.outbox, report] }
}

export function reachedStep(state: UsageState, step: NewcomerStep, newId: NewId): UsageState {
  const { appVersion, platform } = state.week.profile
  return reach(state, step, { formatVersion: USAGE_REPORT_FORMAT_VERSION, kind: 'newcomer_step', id: newId(), fields: { appVersion, platform, step } })
}

export function connectionFailed(state: UsageState, failure: ConnectionFailure, newId: NewId): UsageState {
  const { appVersion, platform } = state.week.profile
  return reach(state, 'first_connection_failure', {
    formatVersion: USAGE_REPORT_FORMAT_VERSION, kind: 'first_connection_failure', id: newId(), fields: { appVersion, platform, failure },
  })
}

export function answered(state: UsageState, report: UsageReport, status: number, now: Date): UsageState {
  const outbox = state.outbox.filter(queued => queued.id !== report.id)
  if (outbox.length === state.outbox.length) return state
  if (status === 204) {
    const sentAt = now.toISOString()
    return {
      ...state, outbox, lastSentAt: sentAt,
      sentNewcomerReports: report.kind === 'weekly' ? state.sentNewcomerReports : [...state.sentNewcomerReports, { fields: report.fields, sentAt }],
    }
  }
  return status >= 400 && status < 500 && status !== 429 ? { ...state, outbox } : state
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
const isDay = (value: unknown) => typeof value === 'string' && DAY.test(value) && !Number.isNaN(utcDay(value).getTime())
const listOf = (value: unknown, accepts: (item: unknown) => boolean) => Array.isArray(value) && value.every(accepts)

export function parseUsageState(value: unknown): UsageState | null {
  if (!isRecord(value) || !isRecord(value.week) || !isRecord(value.week.profile)) return null
  const { week } = value
  const valid = isDay(value.enabledMonday) && typeof value.newcomer === 'boolean'
    && Number.isSafeInteger(value.longestWorkChapters) && (value.lastSentAt === null || typeof value.lastSentAt === 'string')
    && listOf(value.reached, item => typeof item === 'string')
    && listOf(value.outbox, item => acceptUsageReport(item) !== null)
    && listOf(value.sentNewcomerReports, item => isRecord(item) && isRecord(item.fields) && typeof item.sentAt === 'string')
    && isDay(week.monday) && listOf(week.days, isDay)
    && listOf(week.used, item => USED_FEATURES.includes(item as UsedFeature))
    && listOf(week.has, item => POSSESSIONS.includes(item as Possession))
    && listOf((week.profile as unknown as UsageProfile).has, item => POSSESSIONS.includes(item as Possession))
    && acceptUsageReport(weeklyReport(value as unknown as UsageState)) !== null
  return valid ? value as unknown as UsageState : null
}
