import { create } from 'zustand'
import { ipc } from '../services/ipc-client'

interface DailyGoalState {
  saved: number
  pending: number | null
  failed: boolean
  loaded: Promise<void> | null
  init: () => Promise<void>
  commit: (goal: number) => void
  dismissFailure: () => void
}

export const shownDailyGoal = (state: DailyGoalState) => state.pending ?? state.saved

export const useDailyGoalStore = create<DailyGoalState>((set, get) => {
  const send = async (goal: number) => {
    await get().loaded
    const saved = await ipc.invoke('config:set', { dailyWordGoal: goal }).then(result => result.success, () => false)
    const latest = get().pending
    if (latest === null || latest === goal) {
      set(current => ({ saved: saved ? goal : current.saved, pending: null, failed: !saved }))
      return
    }
    if (saved) set({ saved: goal })
    void send(latest)
  }

  return {
    saved: 0,
    pending: null,
    failed: false,
    loaded: null,
    init() {
      const loaded = get().loaded ?? ipc.invoke('config:get').then(config => set({ saved: config.dailyWordGoal ?? 0 })).catch(() => undefined)
      set({ loaded })
      return loaded
    },
    commit(goal) {
      const { pending, saved } = get()
      if (goal === (pending ?? saved)) return
      set({ pending: goal, failed: false })
      if (pending === null) void send(goal)
    },
    dismissFailure() {
      if (get().failed) set({ failed: false })
    },
  }
})
