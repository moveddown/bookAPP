import { STORAGE_ENVIRONMENT } from '../../../src/shared/project-storage'
import type { UsageProfile } from './state'

export const USAGE_STATS_ENDPOINT = 'https://stats.orz.md/report'
export const USAGE_STATS_TEST_ENDPOINT_VARIABLE = 'AI_NOVEL_USAGE_STATS_TEST_ENDPOINT'

const START_DELAY_MS = 2 * 60_000
const TEST_START_DELAY_MS = 500
const PLATFORMS: Readonly<Record<string, UsageProfile['platform']>> = { win32: 'windows', darwin: 'macos' }

export interface UsageStatsSetup {
  readonly endpoint: string
  readonly startDelayMs: number
  readonly platform: UsageProfile['platform']
}

function loopbackEndpoint(value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null
  return url?.protocol === 'http:' && url.hostname === '127.0.0.1' ? url.href : null
}

export function usageStatsSetup({ packaged, userDataOverridden, env, platform }: {
  packaged: boolean
  userDataOverridden: boolean
  env: Readonly<Record<string, string | undefined>>
  platform: string
}): UsageStatsSetup | null {
  const reported = PLATFORMS[platform]
  if (!reported) return null
  const testEndpoint = env[USAGE_STATS_TEST_ENDPOINT_VARIABLE]
  if (testEndpoint !== undefined) {
    const endpoint = loopbackEndpoint(testEndpoint)
    return endpoint ? { endpoint, startDelayMs: TEST_START_DELAY_MS, platform: reported } : null
  }
  const isolated = userDataOverridden || Boolean(env[STORAGE_ENVIRONMENT.canonicalTarget]?.trim())
  return packaged && !isolated ? { endpoint: USAGE_STATS_ENDPOINT, startDelayMs: START_DELAY_MS, platform: reported } : null
}
