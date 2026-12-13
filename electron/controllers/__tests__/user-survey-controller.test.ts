import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  openExternal: vi.fn(),
  surveyUrl: '',
}))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
  shell: { openExternal: mocks.openExternal },
}))
vi.mock('../../../src/shared/user-survey', () => ({ get TENCENT_SURVEY_URL() { return mocks.surveyUrl } }))

import { registerUserSurveyController } from '../user-survey-controller'

const SURVEY_URL = 'https://wj.qq.com/s2/29043482/56dj'
const open = (...args: unknown[]) => mocks.handlers.get('user-survey:open')!({}, ...args)

describe('user survey controller', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.openExternal.mockReset().mockResolvedValue(undefined)
    mocks.surveyUrl = SURVEY_URL
    registerUserSurveyController()
  })

  it('填的是维护者给的问卷地址', async () => {
    const actual = await vi.importActual<typeof import('../../../src/shared/user-survey')>('../../../src/shared/user-survey')
    expect(actual.TENCENT_SURVEY_URL).toBe(SURVEY_URL)
  })

  it('渲染端另传地址时也只打开固定的问卷地址', async () => {
    await expect(open('https://example.com/')).resolves.toEqual({ success: true })
    expect(mocks.openExternal.mock.calls).toEqual([[SURVEY_URL]])
  })

  it('地址为空时不打开任何网址', async () => {
    mocks.surveyUrl = ''
    await expect(open()).resolves.toMatchObject({ success: false, failure: { code: 'USER_SURVEY_OPEN_FAILED' } })
    expect(mocks.openExternal).not.toHaveBeenCalled()
  })

  it('系统浏览器打不开时返回受控失败', async () => {
    mocks.openExternal.mockRejectedValue(new Error('browser unavailable'))
    await expect(open()).resolves.toMatchObject({ success: false, failure: { code: 'USER_SURVEY_OPEN_FAILED' } })
  })
})
