import { shell } from 'electron'
import { TENCENT_SURVEY_URL } from '../../src/shared/user-survey'
import { handle } from '../ipc/handle'

export function registerUserSurveyController() {
  handle('user-survey:open', async () => {
    try {
      if (!TENCENT_SURVEY_URL) throw new Error('The user survey has no URL.')
      await shell.openExternal(TENCENT_SURVEY_URL)
      return { success: true }
    } catch (error) {
      console.warn('[AI Novel Writer] Unable to open the user survey.', error)
      return { success: false, failure: { code: 'USER_SURVEY_OPEN_FAILED' } }
    }
  })
}
