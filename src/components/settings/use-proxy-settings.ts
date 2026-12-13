import { ignoreFailure } from '../../shared/ignore-failure'
import { useEffect, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { displayedErrorMessage, resultFailure, authorErrorOr, catalogNote } from '../../i18n/app-errors'

export interface ProxyDraft {
  enabled: boolean
  type: 'http' | 'socks5'
  host: string
  port: number | ''
}

const DEFAULT_PROXY: ProxyDraft = { enabled: false, type: 'http', host: '', port: 7890 }

export function useProxySettings() {
  const text = useLocaleStore(s => s.text)
  const [proxy, setProxy] = useState<ProxyDraft>(DEFAULT_PROXY)
  const [stored, setStored] = useState<ProxyDraft>(DEFAULT_PROXY)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    ignoreFailure('proxy settings unavailable', () =>
      ipc.invoke('config:get').then((cfg) => {
        if (cfg?.proxy) {
          const loaded: ProxyDraft = {
            enabled: cfg.proxy.enabled ?? false,
            type: cfg.proxy.type ?? 'http',
            host: cfg.proxy.host ?? '',
            port: cfg.proxy.port ?? 7890,
          }
          setProxy(loaded)
          setStored(loaded)
        }
      }))
  }, [])

  const save = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      const result = await ipc.invoke('config:set', { proxy: { ...proxy, port: Number(proxy.port) || 7890 } })
      if (!result.success) throw authorErrorOr(currentInterfaceLocale(), resultFailure(result), catalogNote('error.unregisteredCode'))
      setStored(proxy)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (error) {
      setSaved(false)
      const reason = displayedErrorMessage(currentInterfaceLocale(), error)
      setSaveError(text(`代理配置保存失败：${reason}`, `Could not save proxy settings: ${reason}`, `プロキシ設定を保存できませんでした：${reason}`))
    } finally {
      setSaving(false)
    }
  }

  return {
    proxy,
    dirty: JSON.stringify(proxy) !== JSON.stringify(stored),
    update: (patch: Partial<ProxyDraft>) => setProxy(previous => ({ ...previous, ...patch })),
    restorePortOnBlur: () => setProxy(previous => (Number(previous.port) ? previous : { ...previous, port: 7890 })),
    saving,
    saved,
    saveError,
    save,
  }
}
