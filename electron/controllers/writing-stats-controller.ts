import path from 'node:path'
import { BrowserWindow } from 'electron'
import { handle } from '../ipc/handle'
import { getGlobalDataRoot } from '../services/app-data-locator'
import { WritingStatsLedger, installWritingStatsLedger, readWritingStats } from '../services/writing-stats-ledger'

export function registerWritingStatsController(): void {
  installWritingStatsLedger(new WritingStatsLedger(path.join(getGlobalDataRoot(), 'writing-stats.json'), snapshot => {
    for (const target of BrowserWindow.getAllWindows()) {
      if (!target.isDestroyed() && !target.webContents.isDestroyed()) target.webContents.send('writing-stats:changed', snapshot)
    }
  }))
  handle('writing-stats:read', async () => readWritingStats())
}
