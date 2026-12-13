import { describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { createPromptLedger, type PromptLedger } from '../prompt-ledger'

function memoryStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries))
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
}
const launch = (storage: ReturnType<typeof memoryStorage>, launchId: string) =>
  create<PromptLedger>()(createPromptLedger({ storage: () => storage, launchId }))

describe('提示台账', () => {
  it('关掉、点过 Star 条和打开过问卷写进本机存储，下次启动还在', () => {
    const storage = memoryStorage()
    const ledger = launch(storage, 'a').getState()
    expect(ledger).toMatchObject({ starDismissed: false, starClicked: false, surveyOpened: false })
    ledger.dismissStar()
    ledger.markStarClicked()
    ledger.markSurveyOpened()
    expect(Object.fromEntries(storage.values)).toEqual({ 'pagekin:starPrompt:dismissed': '1', 'pagekin:starPrompt:clicked': '1', 'pagekin:survey:opened': '1' })
    expect(launch(storage, 'b').getState()).toMatchObject({ starDismissed: true, starClicked: true, surveyOpened: true })
  })

  it('同一次启动里出现多次只记一次，不同启动各记一次，结束后加上 done', () => {
    const storage = memoryStorage()
    const first = launch(storage, 'a').getState()
    first.recordSpineShown('star-ch3')
    first.recordSpineShown('star-ch3')
    launch(storage, 'b').getState().recordSpineShown('star-ch3')
    expect(storage.values.get('pagekin:spinePrompt:star-ch3')).toBe('{"starts":["a","b"]}')
    const third = launch(storage, 'c').getState()
    third.recordSpineShown('star-ch3')
    third.endSpine('star-ch3')
    expect(storage.values.get('pagekin:spinePrompt:star-ch3')).toBe('{"starts":["a","b","c"],"done":true}')
  })

  it.each(['{坏', 'null', '[]', '{"starts":"a"}', '{"done":false}'])('存的内容 %s 读不懂时当作没出现过', stored => {
    expect(launch(memoryStorage({ 'pagekin:spinePrompt:star-ch3': stored }), 'a').getState().spine['star-ch3']).toEqual({ starts: [] })
  })

  it.each([
    ['拿不到 storage', () => { throw new Error('SecurityError') }],
    ['读写都报错', () => ({ getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('QuotaExceededError') } })],
  ])('%s 时不报错，只在本次运行里生效', (_, storage) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const ledger = create<PromptLedger>()(createPromptLedger({ storage, launchId: 'a' }))
    ledger.getState().dismissStar()
    ledger.getState().endSpine('star-ch3')
    expect(ledger.getState()).toMatchObject({ starDismissed: true, spine: { 'star-ch3': { starts: [], done: true } } })
    warn.mockRestore()
  })
})
