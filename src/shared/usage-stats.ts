import type { Failure } from './failure'
import type { UsageReport, UsageReportFields } from './usage-report'

export type UsedFeature = Extract<keyof UsageReportFields<'weekly'>, `used${string}`>
export type ScreenMarkedFeature = Extract<UsedFeature, 'usedKnowledgeSearch' | 'usedExport'>

export interface SentUsageReport {
  readonly fields: UsageReport['fields']
  readonly sentAt: string
}

export type UsageStatsView =
  | { readonly state: 'unavailable' }
  | {
    readonly state: 'unasked' | 'on' | 'off' | 'stopped'
    readonly upcoming: readonly UsageReport[]
    readonly sentNewcomerReports: readonly SentUsageReport[]
    readonly lastSentAt: string | null
  }

export interface UsageStatsChannels {
  'usage-stats:read': { args: []; return: UsageStatsView }
  'usage-stats:choose': { args: [enabled: boolean]; return: { success: boolean; failure?: Failure } }
  'usage-stats:mark-used': { args: [feature: ScreenMarkedFeature]; return: void }
}
