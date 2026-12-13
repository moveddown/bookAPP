import { BrowserWindow, Notification } from 'electron'
import { handle } from '../ipc/handle'
import { DEFAULT_GLOBAL_CONFIG, GLOBAL_CONFIG_PATH, readJsonFile } from '../utils/config-utils'
import { focusExistingInstance } from '../services/single-instance-runtime'
import type { GlobalConfig, StageNotice } from '../../src/shared/ipc-channels'

const shown = new Set<Notification>()

export function registerStageNotificationController() {
  if (process.platform === 'win32') Notification.handleActivation(() => focusExistingInstance(BrowserWindow.getAllWindows()[0]))
  handle('window:notify-stage', async (event, notice: StageNotice) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || (win.isFocused() && !win.isMinimized())) return { shown: false }
    if (readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG).backgroundStageNotifications === false) return { shown: false }
    if (!Notification.isSupported() || typeof notice?.title !== 'string' || typeof notice.body !== 'string') return { shown: false }
    const notification = new Notification({ title: notice.title, body: notice.body })
    shown.add(notification)
    notification.on('click', () => { shown.delete(notification); focusExistingInstance(win.isDestroyed() ? BrowserWindow.getAllWindows()[0] : win) })
    notification.on('close', () => shown.delete(notification))
    notification.show()
    return { shown: true }
  })
}
