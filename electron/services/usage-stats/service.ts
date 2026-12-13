import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { ignoreFailure, ignoreFailureSync, parseJsonOrUndefined } from '../../../src/shared/ignore-failure'
import type { Failure } from '../../../src/shared/failure'
import type { UsageReport } from '../../../src/shared/usage-report'
import type { UsageStatsView, UsedFeature } from '../../../src/shared/usage-stats'
import { writeJsonFile } from '../../utils/config-utils'
import { retryWhileWindowsFileBusy } from '../../utils/windows-file-busy-retry'
import {
  answered,
  connectionFailed,
  enabledState,
  openedAt,
  parseUsageState,
  reachedStep,
  sawWork,
  used,
  weeklyReport,
  type ConnectionFailure,
  type NewcomerStep,
  type Possession,
  type UsageProfile,
  type UsageState,
} from './state'

export type UsageStatsChoice = 'on' | 'off' | 'stopped' | 'unasked' | 'unavailable'

export interface UsageStatsDependencies {
  readonly statePath: string
  readonly endpoint: string
  readonly startDelayMs: number
  readonly stopsAt: number
  readonly choice: () => UsageStatsChoice
  readonly saveChoice: (choice: 'on' | 'off' | 'stopped') => boolean
  readonly profile: () => UsageProfile
  readonly isNewcomer: () => boolean
  readonly now?: () => Date
}

const REQUEST_TIMEOUT_MS = 10_000

export class UsageStatsService {
  private readonly attempted = new Set<string>()
  private sending = new AbortController()
  private draining = false
  private startDelayOver = false
  private stopped = false
  private readonly now: () => Date

  constructor(private readonly deps: UsageStatsDependencies) {
    this.now = deps.now ?? (() => new Date())
  }

  collecting(): boolean {
    return this.choice() === 'on'
  }

  start(): void {
    setTimeout(() => {
      this.startDelayOver = true
      this.sendQueued()
    }, this.deps.startDelayMs)
    this.opened()
  }

  opened(): void {
    const choice = this.choice()
    if (choice === 'off' || choice === 'stopped') this.forget()
    else this.update(state => state)
  }

  used(feature: UsedFeature): void {
    this.update(state => used(state, feature))
  }

  sawWork(has: readonly Possession[], finalizedChapters: number): void {
    this.update(state => sawWork(state, has, finalizedChapters))
  }

  reached(step: NewcomerStep): void {
    this.update(state => reachedStep(state, step, randomUUID))
    this.sendQueued()
  }

  connectionFailed(failure: ConnectionFailure): void {
    this.update(state => connectionFailed(state, failure, randomUUID))
    this.sendQueued()
  }

  choose(enabled: boolean): Failure | null {
    const previous = this.choice()
    if (previous === 'stopped') return null
    if (previous === 'unavailable') return { code: 'CONFIG_FILE_DAMAGED' }
    if (!enabled) {
      if (!this.deps.saveChoice('off')) return { code: 'CONFIG_FILE_DAMAGED' }
      this.sending.abort()
      this.sending = new AbortController()
      return this.erase()
    }
    if (previous === 'on') return null
    const notErased = this.erase()
    if (notErased) return notErased
    const state = this.firstState(previous)
    if (!this.deps.saveChoice('on')) return { code: 'CONFIG_FILE_DAMAGED' }
    ignoreFailureSync('使用统计文件没写进去', () => this.save(state))
    this.sendQueued()
    return null
  }

  view(): UsageStatsView {
    const choice = this.choice()
    if (choice === 'unavailable') return { state: 'unavailable' }
    if (choice === 'stopped') return { state: 'stopped', upcoming: [], sentNewcomerReports: [], lastSentAt: null }
    const state = ignoreFailureSync('使用统计内容读不出', () => choice === 'on' ? this.current(this.load()) : this.firstState(choice))
    return {
      state: choice,
      upcoming: state ? [...state.outbox, weeklyReport(state)] : [],
      sentNewcomerReports: state?.sentNewcomerReports ?? [],
      lastSentAt: state?.lastSentAt ?? null,
    }
  }

  private choice(): UsageStatsChoice {
    const choice = this.deps.choice()
    const collects = !this.stopped && this.now().getTime() < this.deps.stopsAt
    return collects || choice === 'unavailable' ? choice : 'stopped'
  }

  private firstState(previous: 'unasked' | 'off'): UsageState {
    const newcomer = previous === 'unasked' && this.deps.isNewcomer()
    return reachedStep(enabledState(this.now(), newcomer, this.deps.profile(), randomUUID), 'stats_enabled', randomUUID)
  }

  private load(): UsageState | null {
    let text: string
    try {
      text = fs.readFileSync(this.deps.statePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    return parseUsageState(parseJsonOrUndefined(text, '使用统计文件不是 JSON，从头记'))
  }

  private save(state: UsageState): void {
    writeJsonFile(this.deps.statePath, state)
  }

  private forget(): void {
    retryWhileWindowsFileBusy(() => fs.rmSync(this.deps.statePath, { force: true }))
  }

  private erase(): Failure | null {
    try {
      this.forget()
      return null
    } catch (error) {
      console.error('[Usage Stats] 使用统计文件没删掉:', error)
      return { code: 'USAGE_STATS_NOT_ERASED' }
    }
  }

  private current(saved: UsageState | null): UsageState {
    const profile = this.deps.profile()
    return openedAt(saved ?? enabledState(this.now(), false, profile, randomUUID), this.now(), profile, randomUUID)
  }

  private update(change: (state: UsageState) => UsageState): void {
    if (!this.collecting()) return
    const before = this.load()
    const after = change(this.current(before))
    if (JSON.stringify(after) !== JSON.stringify(before)) this.save(after)
    if (this.startDelayOver) this.sendQueued()
  }

  private sendQueued(): void {
    void ignoreFailure('使用统计没有发出', async () => {
      if (this.draining) return
      this.draining = true
      try {
        for (let report = this.nextUntried(); report; report = this.nextUntried()) await this.send(report)
      } finally {
        this.draining = false
      }
    })
  }

  private nextUntried(): UsageReport | undefined {
    return this.collecting() ? this.load()?.outbox.find(report => !this.attempted.has(report.id)) : undefined
  }

  private async send(report: UsageReport): Promise<void> {
    this.attempted.add(report.id)
    let status: number
    try {
      const response = await fetch(this.deps.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Pagekin' },
        body: JSON.stringify(report),
        redirect: 'manual',
        signal: AbortSignal.any([this.sending.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      })
      status = response.status
      await response.body?.cancel()
    } catch {
      return
    }
    if (!this.collecting()) return
    if (status === 410) {
      this.stopped = true
      this.erase()
      this.deps.saveChoice('stopped')
      return
    }
    const state = this.load()
    if (state) this.save(answered(state, report, status, this.now()))
  }
}
