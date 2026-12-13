import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const setup = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  for (const chapterNumber of [3, 4]) {
    for (const draft of await invoke(page, 'db:draft-list', chapterNumber, path, session)) {
      assert.equal((await invoke(page, 'db:draft-delete', draft.id, path, session)).success, true)
    }
  }
} })

const protocolSelect = page => page.locator('select:has(option[value="openai-responses"])')

async function editFixtureModel(page) {
  await stage.openSettings(page)
  await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).click()
}

const responsesChats = chats => chats.every(chat => chat.protocol === 'openai-responses' && chat.store === false
  && chat.model === FAKE_MODEL.modelName && Number.isInteger(chat.maxTokens) && chat.maxTokens >= 16)

export const R1127_SCENARIOS = {
  'r1127-responses-generation': { model: true, setup, run: async context => {
    const { fake, shoot } = context
    let page = context.page
    await editFixtureModel(page)
    await protocolSelect(page).selectOption('openai-responses')
    await protocolSelect(page).evaluate(element => element.scrollIntoView({ block: 'center' }))

    const beforeTest = fake.chats.length
    await page.getByRole('button', { name: '测试连接', exact: true }).click()
    await page.getByText('连接成功', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    await shoot('r1127-settings-responses')
    const testChats = fake.chats.slice(beforeTest)
    assert.ok(testChats.length === 1 && responsesChats(testChats), `连接测试走 /v1/responses：${JSON.stringify(testChats)}`)

    await page.getByRole('button', { name: '保存配置', exact: true }).click()
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).waitFor({ state: 'visible' })
    await stage.closeSettings(page)

    await context.restart()
    page = context.page
    await stage.openAfterRestart(page, STAGE_SAMPLE.name)
    await editFixtureModel(page)
    const persisted = await protocolSelect(page).inputValue()
    await page.getByText('正在打开作品…').waitFor({ state: 'hidden', timeout: 30_000 })
    await protocolSelect(page).evaluate(element => element.scrollIntoView({ block: 'center' }))
    await shoot('r1127-settings-after-restart')
    assert.equal(persisted, 'openai-responses', '重启后模型档案仍是 OpenAI Responses 协议')
    await page.getByRole('button', { name: '高级设置', exact: true }).click()
    await page.getByText('高级参数映射', { exact: true }).click()
    await page.getByLabel('推理参数映射 JSON', { exact: true }).fill(JSON.stringify({
      adapter: 'openai-reasoning-effort', supportedEfforts: ['low', 'medium', 'high'], providerValues: { low: 'low', medium: 'medium', high: 'high' },
    }))
    await page.getByRole('button', { name: '应用映射', exact: true }).click()
    const wire = page.locator('[data-reasoning-wire]')
    await wire.first().waitFor({ state: 'visible' })
    await wire.first().evaluate(element => element.scrollIntoView({ block: 'center' }))
    await shoot('r1127-reasoning-preview')
    const previews = await wire.allInnerTexts()
    assert.ok(previews.length === 3 && previews.every(text => /^reasoning\.effort=(low|medium|high)$/u.test(text)), `推理发送预览显示 reasoning.effort：${previews.join('、')}`)
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await stage.closeSettings(page)

    const before = fake.chats.length
    await chapterView.open(page, 3)
    await chapterView.view(page).getByRole('button', { name: '写作此章', exact: true }).click()
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page)
    await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 30_000 })
    await shoot('r1127-chapter-written')
    const chats = fake.chats.slice(before)
    assert.ok(chats.some(chat => chat.kind === 'prose'), `写出了正文：${chats.map(chat => chat.kind).join('、')}`)
    assert.ok(responsesChats(chats), `全部生成请求都走 /v1/responses：${JSON.stringify(chats.map(({ messages: _, ...rest }) => rest))}`)
    return { persisted, testChats: testChats.length, chats: chats.map(({ kind, stream, maxTokens, store, instructions }) => ({ kind, stream, maxTokens, store, hasInstructions: Boolean(instructions) })) }
  } },
}
