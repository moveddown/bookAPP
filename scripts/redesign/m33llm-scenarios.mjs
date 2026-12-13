import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'

const REMOTE_HOST = 'model-401.test'
const SERVICE_BODY = '{"error":{"message":"Invalid API key"}}'

async function echoedKeyConnection({ app, page, shoot }, shot, padding) {
  await app.evaluate((_, { host, padding }) => {
    const guarded = globalThis.fetch
    globalThis.fetch = async (input, options) => {
      if (new URL(String(input instanceof Request ? input.url : input)).hostname !== host) return guarded(input, options)
      const sent = new Headers(options?.headers).get('authorization')?.replace(/^Bearer /u, '') ?? ''
      const body = JSON.stringify({ message: `Incorrect API key provided: ${sent}`, error: true, padding: 'p'.repeat(padding) })
      return new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
    }
  }, { host: REMOTE_HOST, padding })
  await stage.openSettings(page)
  await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).click()
  await page.getByText('base_url', { exact: true }).locator('xpath=..').getByRole('textbox').fill(`https://${REMOTE_HOST}/v1`)
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  const result = page.getByText(/^连接失败/u)
  await result.waitFor({ state: 'visible', timeout: 60_000 })
  const shown = (await result.innerText()).trim()
  await shoot(shot)
  return shown
}

export const M33LLM_SCENARIOS = {
  'm33llm-connection-http-en': { model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    await app.evaluate((_, { host, body }) => {
      const guarded = globalThis.fetch
      globalThis.fetch = async (input, options) => {
        if (new URL(String(input instanceof Request ? input.url : input)).hostname !== host) return guarded(input, options)
        return new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
      }
    }, { host: REMOTE_HOST, body: SERVICE_BODY })
    await stage.openSettings(page)
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption('en-US')
    const nav = page.getByRole('navigation', { name: 'Settings sections' })
    await nav.getByRole('button', { name: 'AI models', exact: true }).click()
    await page.getByRole('button', { name: `Edit “${FAKE_MODEL.name}”`, exact: true }).click()
    await page.getByText('base_url', { exact: true }).locator('xpath=..').getByRole('textbox').fill(`https://${REMOTE_HOST}/v1`)
    await page.getByRole('button', { name: 'Test connection', exact: true }).click()
    const result = page.getByText(/^Connection failed/u)
    await result.waitFor({ state: 'visible', timeout: 60_000 })
    const shown = (await result.innerText()).trim()
    await shoot('m33llm-connection-http-en')
    assert.equal(shown, `Connection failed: Model request failed (HTTP 401). Check the Base URL, API key, and model name. The service returned: ${SERVICE_BODY}`)
    assert.doesNotMatch(shown, /\p{Script=Han}|LLM_|IPC_HANDLER_FAILED/u)
    return { shown }
  } },
  'm33llm-connection-echoed-key': { model: true, setup: seedStageSample, run: async context => {
    const shown = await echoedKeyConnection(context, 'm33llm-connection-echoed-key', 0)
    assert.match(shown, /HTTP 401/u)
    assert.match(shown, /Incorrect API key provided: \*\*\*/u)
    assert.ok(!shown.includes(FAKE_MODEL.apiKey), '连接测试结果不含档案 key 原文')
    return { shown }
  } },
  'm33llm-connection-flag-error-long': { model: true, setup: seedStageSample, run: async context => {
    const shown = await echoedKeyConnection(context, 'm33llm-connection-flag-error-long', 3_000)
    assert.match(shown, /HTTP 401/u)
    assert.match(shown, /Incorrect API key provided: \*\*\*/u)
    assert.ok(!shown.includes(FAKE_MODEL.apiKey), '连接测试结果不含档案 key 原文')
    return { shown }
  } },
}
