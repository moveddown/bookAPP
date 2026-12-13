import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

export const AC981_SCENARIOS = {
  'ac981-proxy-save-unexplained-en': { model: false, setup: seedStageSample, run: async context => {
    const { app, page, shoot } = context
    assert.equal((await context.invoke(page, 'config:set', { locale: 'en-US' })).success, true)
    await app.evaluate(({ ipcMain }) => {
      const handlers = ipcMain._invokeHandlers
      const original = handlers.get('config:set')
      handlers.set('config:set', async (event, patch, ...rest) => patch && 'proxy' in patch
        ? { success: false, failure: { code: 'IPC_HANDLER_FAILED' } }
        : original(event, patch, ...rest))
    })
    await context.reload()
    const banner = stage.root(page).getByRole('banner')
    await banner.getByRole('button', { name: 'Settings', exact: true }).click()
    const nav = stage.root(page).getByRole('navigation', { name: 'Settings sections' })
    await nav.getByRole('button', { name: 'Network proxy', exact: true }).click()
    await stage.root(page).getByRole('heading', { level: 1, name: 'Network proxy', exact: true }).waitFor({ state: 'visible' })
    await stage.settingsBody(page).locator('.pi-switch').click()
    await stage.settingsBody(page).getByLabel('Host').fill('127.0.0.1')
    await stage.settingsBody(page).getByRole('button', { name: 'Save proxy settings' }).click()
    const alert = stage.settingsBody(page).getByRole('alert')
    await alert.waitFor({ state: 'visible' })
    const shown = (await alert.innerText()).trim()
    await page.waitForTimeout(300)
    await shoot('ac981-proxy-save-unexplained-en')
    assert.equal(shown, 'Could not save proxy settings: Something unexpected went wrong. Try again.')
    return { shown }
  } },
}
