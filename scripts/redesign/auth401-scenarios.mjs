import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import { seedBook } from './real-scenarios.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'

const deleteChapter3Drafts = async ({ page, invoke, path: projectPath, session }) => {
  for (const draft of await invoke(page, 'db:draft-list', 3, projectPath, session)) {
    assert.equal((await invoke(page, 'db:draft-delete', draft.id, projectPath, session)).success, true)
  }
}
const setup = context => seedStageSample(context, { landOnChapter3: false, beforeReload: deleteChapter3Drafts })

const chatKinds = (fake, before) => fake.requests.slice(before).filter(kind => kind !== 'embedding' && kind !== 'models')

async function writeAndReadFailure(page) {
  await blueprint.open(page)
  await blueprint.writeNext(page)
  await runSheet.waitUntilOpen(page)
  const notice = runSheet.lastRun(page).locator('.pi-notice[data-tone="danger"]')
  await notice.waitFor({ state: 'visible', timeout: 90_000 })
  return (await notice.innerText()).trim()
}

function assertKeyCopy(shown) {
  assert.match(shown, /拒绝了 API Key/u, '说明是密钥问题')
  assert.match(shown, /账户余额不足/u, '余额不足也在可能原因里')
  assert.match(shown, /「设置」的「AI 模型」/u, '指向设置里改密钥')
  assert.doesNotMatch(shown, /没有返回完整结果|模型未返回可见内容|AI 未正常完成生成|Invalid token|balance|20015|30001/u, '不再显示笼统原因，也不露响应正文')
}

const INVALID_REAL_KEY = 'sk-pagekin-drive-invalid-key'

async function seedWithInvalidKey(context) {
  const installRealModels = context.installRealModels
  context.installRealModels = () => installRealModels(INVALID_REAL_KEY)
  try { await seedBook(context) } finally { context.installRealModels = installRealModels }
}

const chatStatuses = async app => (await app.evaluate(() => globalThis.__driveModelRequests))
  .filter(entry => entry.path.endsWith('/chat/completions')).map(entry => entry.status)

async function saveKey(page, invoke, apiKey) {
  const model = (await invoke(page, 'llm:list-models')).find(item => item.id === FAKE_MODEL.id)
  assert.ok(model, '夹具模型在')
  assert.equal((await invoke(page, 'llm:save-model', { ...model, apiKey })).success, true)
}

export const AUTH401_SCENARIOS = {
  'real-auth401-invalid-key': { real: true, setup: seedWithInvalidKey, run: async ({ app, page, shoot }) => {
    const before = (await chatStatuses(app)).length
    const shown = await writeAndReadFailure(page)
    await shoot('real-auth401-invalid-key')
    assertKeyCopy(shown)
    const statuses = (await chatStatuses(app)).slice(before)
    assert.deepEqual(statuses, [401], `硅基流动只回一次 401，不自动重发：${statuses.join('、')}`)
    return { shown, statuses }
  } },
  'auth401-draft': { model: true, setup, run: async ({ page, fake, shoot }) => {
    fake.setScenarioRequestHandler((request, response) => {
      if (request.url !== '/v1/chat/completions') return false
      fake.requests.push('chat-401')
      response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 20015, message: 'Invalid token', data: null }))
      return true
    })
    const before = fake.requests.length
    const shown = await writeAndReadFailure(page)
    await shoot('auth401-draft')
    assertKeyCopy(shown)
    const chats = chatKinds(fake, before)
    assert.deepEqual(chats, ['chat-401'], `密钥被拒后不自动重发：${chats.join('、')}`)
    return { shown, chats }
  } },
  'auth403-fix-key': { model: true, setup, run: async ({ page, fake, invoke, shoot }) => {
    fake.setScenarioRequestHandler((request, response) => {
      if (request.url !== '/v1/chat/completions' || request.headers.authorization === `Bearer ${FAKE_MODEL.apiKey}`) return false
      fake.requests.push('chat-403')
      response.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 30001, message: 'Sorry, your account balance is insufficient', data: null }))
      return true
    })
    await saveKey(page, invoke, 'drive-wrong-key')
    const before = fake.requests.length
    const shown = await writeAndReadFailure(page)
    await shoot('auth403-fix-key-rejected')
    assertKeyCopy(shown)
    const rejected = chatKinds(fake, before)
    assert.deepEqual(rejected, ['chat-403'], `密钥被拒后不自动重发：${rejected.join('、')}`)
    await saveKey(page, invoke, FAKE_MODEL.apiKey)
    const retried = fake.requests.length
    await blueprint.open(page)
    await blueprint.writeNext(page)
    await runSheet.waitForRunDone(page)
    await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 30_000 })
    const chats = chatKinds(fake, retried)
    assert.deepEqual(chats, ['outline', 'prose'], `改回正确 Key 后重写一次成功：${chats.join('、')}`)
    await shoot('auth403-fix-key-written')
    return { shown, rejected, chats }
  } },
}
