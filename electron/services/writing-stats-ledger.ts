import fs from 'node:fs'
import { countDraftUnits } from '../../src/shared/draft-units'
import {
  addWords,
  emptyWritingStats,
  localDay,
  parseWritingStats,
  recentWritingDays,
  type WritingStatsFile,
  type WritingStatsSnapshot,
} from '../../src/shared/writing-stats'
import { writeJsonFile } from '../utils/config-utils'
import { retryWhileWindowsFileBusy } from '../utils/windows-file-busy-retry'

export type WritingChange =
  | { kind: 'author-edit'; before: string; after: string }
  | { kind: 'ai-merge'; before: string; after: string }
  | { kind: 'ai-draft'; key: string; content: string }

type LedgerRead = { stats: WritingStatsFile; damaged: boolean }

export class WritingStatsLedger {
  constructor(
    private readonly filePath: string,
    private readonly onChange: (snapshot: WritingStatsSnapshot) => void = () => {},
  ) {}

  snapshot(now = new Date()): WritingStatsSnapshot {
    return recentWritingDays(this.read().stats, now)
  }

  record(change: WritingChange, now = new Date()): void {
    const { stats, damaged } = this.read()
    const day = localDay(now)
    const next = change.kind === 'ai-draft'
      ? addWords(stats, day, 'ai', countDraftUnits(change.content), change.key)
      : addWords(stats, day, change.kind === 'author-edit' ? 'author' : 'ai', countDraftUnits(change.after) - countDraftUnits(change.before))
    if (!next) return
    if (damaged) retryWhileWindowsFileBusy(() => fs.renameSync(this.filePath, `${this.filePath}.corrupt`))
    writeJsonFile(this.filePath, next)
    this.onChange(recentWritingDays(next, now))
  }

  private read(): LedgerRead {
    let text: string
    try {
      text = fs.readFileSync(this.filePath, 'utf-8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { stats: emptyWritingStats(), damaged: false }
      throw error
    }
    const parsed = parseStatsText(text)
    return parsed ? { stats: parsed, damaged: false } : { stats: emptyWritingStats(), damaged: true }
  }
}

function parseStatsText(text: string): WritingStatsFile | null {
  try {
    return parseWritingStats(JSON.parse(text))
  } catch {
    return null
  }
}

let activeLedger: WritingStatsLedger | null = null

export function installWritingStatsLedger(ledger: WritingStatsLedger | null): void {
  activeLedger = ledger
}

export function readWritingStats(): WritingStatsSnapshot {
  return activeLedger ? activeLedger.snapshot() : recentWritingDays(emptyWritingStats(), new Date())
}

export function recordWriting(change: WritingChange): void {
  if (!activeLedger) return
  try {
    activeLedger.record(change)
  } catch (error) {
    console.warn('[Writing Stats] 写作统计记账失败，正文保存不受影响:', error)
  }
}
