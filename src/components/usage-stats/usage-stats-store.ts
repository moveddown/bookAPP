import { create } from 'zustand'
import { ipc } from '../../services/ipc-client'
import type { Failure } from '../../shared/failure'
import { ignoreFailure } from '../../shared/ignore-failure'
import type { ScreenMarkedFeature, UsageStatsView } from '../../shared/usage-stats'

type ChoiceProgress = { saving: boolean; failure: Failure | null }

interface UsageStatsStore {
  view: UsageStatsView
  asking: boolean
  load: () => Promise<void>
  ask: () => Promise<void>
  answerLater: () => void
  choice: ChoiceProgress
  choose: (enabled: boolean) => Promise<void>
}

const IDLE: ChoiceProgress = { saving: false, failure: null }

export const useUsageStats = create<UsageStatsStore>()((set, get) => ({
  view: { state: 'unavailable' },
  asking: false,
  async load() {
    const view = ipc.isElectron
      ? await ignoreFailure('使用统计状态读不出', () => ipc.invoke('usage-stats:read')) : undefined
    set({ view: view?.state ? view : { state: 'unavailable' } })
  },
  async ask() {
    await get().load()
    set({ asking: get().view.state === 'unasked' })
  },
  answerLater: () => set({ asking: false }),
  choice: IDLE,
  async choose(enabled) {
    set({ choice: { saving: true, failure: null } })
    const result = await ignoreFailure('使用统计的选择没有送到主进程', () => ipc.invoke('usage-stats:choose', enabled))
    await get().load()
    if (result?.success) set({ asking: false, choice: IDLE })
    else set({ choice: { saving: false, failure: result?.failure ?? { code: 'CONFIG_WRITE_FAILED' } } })
  },
}))

export const markUsed = (feature: ScreenMarkedFeature) =>
  void ignoreFailure(`使用统计没有记下 ${feature}`, () => ipc.invoke('usage-stats:mark-used', feature))
