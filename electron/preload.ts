import { ipcRenderer, contextBridge, webFrame } from 'electron'
import type { AiNovelAPI } from '../src/shared/desktop-api'

contextBridge.exposeInMainWorld('aiNovelAPI', {
  invoke: (channel: string, ...args: unknown[]) => {
    return ipcRenderer.invoke(channel, ...args)
  },

  on: (channel: string, callback: (...args: unknown[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => callback(...args)
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  },

  once: (channel: string, callback: (...args: unknown[]) => void) => {
    ipcRenderer.once(channel, (_event, ...args) => callback(...args))
  },

  send: (channel: string, ...args: unknown[]) => {
    ipcRenderer.send(channel, ...args)
  },

  setZoomLevel: (level: number) => {
    webFrame.setZoomLevel(level)
  },
  setZoomFactor: (factor: number) => {
    webFrame.setZoomFactor(factor)
  },
  getZoomLevel: () => {
    return webFrame.getZoomLevel()
  }
} satisfies AiNovelAPI)
