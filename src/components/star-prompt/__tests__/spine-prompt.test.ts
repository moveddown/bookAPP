import { afterEach, describe, expect, it, vi } from 'vitest'

const survey = vi.hoisted(() => ({ url: 'https://survey.test/' }))
vi.mock('../../../shared/user-survey', () => ({ get TENCENT_SURVEY_URL() { return survey.url } }))

import { spinePrompt, type SpinePromptInput } from '../spine-prompt'

const FRESH = { 'star-ch3': { starts: [] }, 'survey-ch10': { starts: [] }, 'survey-ch30': { starts: [] } }
const DONE = { starts: ['earlier'], done: true } as const
const DONE_NOW = { starts: ['now'], done: true } as const

const ledger = (overrides: Partial<SpinePromptInput['ledger']> = {}): SpinePromptInput['ledger'] => ({
  starDismissed: false, starClicked: false, surveyOpened: false, spine: FRESH, launchId: 'now', ...overrides,
})
const pick = (finalized: number, overrides: Partial<SpinePromptInput['ledger']> = {}, rest: Partial<SpinePromptInput> = {}) =>
  spinePrompt({ finalized, running: false, locale: 'zh-CN', ledger: ledger(overrides), ...rest })

describe('左栏底部显示哪一条', () => {
  it('定稿满 3 章出 Star 条，三种语言都出', () => {
    expect([2, 3, 4].map(finalized => pick(finalized))).toEqual([null, 'star-ch3', 'star-ch3'])
    expect(pick(3, {}, { locale: 'en-US' })).toBe('star-ch3')
    expect(pick(3, {}, { locale: 'ja-JP' })).toBe('star-ch3')
  })

  it('有章节正在生成、关过、点过或已结束时不出', () => {
    expect(pick(3, {}, { running: true })).toBeNull()
    expect(pick(3, { starDismissed: true })).toBeNull()
    expect(pick(3, { starClicked: true })).toBeNull()
    expect(pick(3, { spine: { ...FRESH, 'star-ch3': DONE } })).toBeNull()
  })

  it('第 3 次启动整次都显示，第 4 次启动不再显示', () => {
    expect(pick(3, { spine: { ...FRESH, 'star-ch3': { starts: ['a', 'b'] } } })).toBe('star-ch3')
    expect(pick(3, { spine: { ...FRESH, 'star-ch3': { starts: ['a', 'b', 'now'] } } })).toBe('star-ch3')
    expect(pick(3, { spine: { ...FRESH, 'star-ch3': { starts: ['a', 'b', 'c'] } } })).toBeNull()
  })

  it('问卷两条按 Star、满 10 章、满 30 章排队', () => {
    expect(pick(30)).toBe('star-ch3')
    const starOver = { ...FRESH, 'star-ch3': DONE }
    expect([9, 10, 30].map(finalized => pick(finalized, { spine: starOver }))).toEqual([null, 'survey-ch10', 'survey-ch10'])
    const firstSurveyOver = { ...starOver, 'survey-ch10': DONE }
    expect([29, 30].map(finalized => pick(finalized, { spine: firstSurveyOver }))).toEqual([null, 'survey-ch30'])
  })

  it('本次启动出过一条之后，它结束了也不出别的', () => {
    expect(pick(10, { starDismissed: true, spine: { ...FRESH, 'star-ch3': { starts: ['now'] } } })).toBeNull()
    expect(pick(10, { starDismissed: true })).toBe('survey-ch10')
    expect(pick(30, { spine: { ...FRESH, 'star-ch3': DONE, 'survey-ch10': DONE_NOW } })).toBeNull()
  })

  it('打开过问卷的人满 30 章不再问，满 10 章那条照出', () => {
    const spine = { ...FRESH, 'star-ch3': DONE }
    expect(pick(30, { spine: { ...spine, 'survey-ch10': DONE }, surveyOpened: true })).toBeNull()
    expect(pick(10, { spine, surveyOpened: true })).toBe('survey-ch10')
  })

  describe('问卷不可用时', () => {
    afterEach(() => { survey.url = 'https://survey.test/' })
    const spine = { ...FRESH, 'star-ch3': DONE }

    it.each(['en-US', 'ja-JP'] as const)('%s 界面不出问卷', locale => {
      expect(pick(30, { spine }, { locale })).toBeNull()
    })

    it('链接为空时不出问卷，Star 条照出', () => {
      survey.url = ''
      expect(pick(30, { spine })).toBeNull()
      expect(pick(30)).toBe('star-ch3')
    })
  })
})
