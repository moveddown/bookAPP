import { create, type StateCreator } from 'zustand'
import { ignoreFailureSync, parseJsonOrUndefined } from '../../shared/ignore-failure'

export const SPINE_PROMPT_IDS = ['star-ch3', 'survey-ch10', 'survey-ch30'] as const
export type SpinePromptId = typeof SPINE_PROMPT_IDS[number]
export interface SpinePromptRecord { starts: readonly string[]; done?: true }

export interface PromptLedger {
  starDismissed: boolean
  starClicked: boolean
  surveyOpened: boolean
  spine: Readonly<Record<SpinePromptId, SpinePromptRecord>>
  launchId: string
  dismissStar: () => void
  markStarClicked: () => void
  markSurveyOpened: () => void
  recordSpineShown: (id: SpinePromptId) => void
  endSpine: (id: SpinePromptId) => void
}

export interface PromptLedgerOptions {
  storage?: () => Pick<Storage, 'getItem' | 'setItem'>
  launchId?: string
}

const STAR_DISMISSED_KEY = 'pagekin:starPrompt:dismissed'
const STAR_CLICKED_KEY = 'pagekin:starPrompt:clicked'
const SURVEY_OPENED_KEY = 'pagekin:survey:opened'
const spineKey = (id: SpinePromptId) => `pagekin:spinePrompt:${id}`

function parseRecord(stored: string | null): SpinePromptRecord {
  const value = stored === null ? undefined : parseJsonOrUndefined(stored, 'spine prompt record is not JSON')
  if (typeof value !== 'object' || value === null) return { starts: [] }
  const starts = 'starts' in value && Array.isArray(value.starts) ? value.starts.filter(start => typeof start === 'string') : []
  return 'done' in value && value.done === true ? { starts, done: true } : { starts }
}

export function createPromptLedger({
  storage = () => window.localStorage, launchId = crypto.randomUUID(),
}: PromptLedgerOptions = {}): StateCreator<PromptLedger> {
  const read = (key: string) => ignoreFailureSync('prompt ledger unavailable', () => storage().getItem(key)) ?? null
  const write = (key: string, value: string) => ignoreFailureSync('prompt ledger not saved', () => storage().setItem(key, value))

  return (set, get) => {
    const saveSpine = (id: SpinePromptId, record: SpinePromptRecord) => {
      set({ spine: { ...get().spine, [id]: record } })
      write(spineKey(id), JSON.stringify(record))
    }
    return {
      starDismissed: read(STAR_DISMISSED_KEY) === '1',
      starClicked: read(STAR_CLICKED_KEY) === '1',
      surveyOpened: read(SURVEY_OPENED_KEY) === '1',
      spine: Object.fromEntries(SPINE_PROMPT_IDS.map(id => [id, parseRecord(read(spineKey(id)))])) as Record<SpinePromptId, SpinePromptRecord>,
      launchId,
      dismissStar() {
        set({ starDismissed: true })
        write(STAR_DISMISSED_KEY, '1')
      },
      markStarClicked() {
        set({ starClicked: true })
        write(STAR_CLICKED_KEY, '1')
      },
      markSurveyOpened() {
        set({ surveyOpened: true })
        write(SURVEY_OPENED_KEY, '1')
      },
      recordSpineShown(id) {
        const { spine, launchId: current } = get()
        if (!spine[id].starts.includes(current)) saveSpine(id, { ...spine[id], starts: [...spine[id].starts, current] })
      },
      endSpine: id => saveSpine(id, { ...get().spine[id], done: true }),
    }
  }
}

export const usePromptLedger = create<PromptLedger>()(createPromptLedger())
