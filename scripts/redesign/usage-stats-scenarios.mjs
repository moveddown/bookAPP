import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { reviewReviseMergeFinalize, writeChapter3 } from './chapter-scenarios.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { chromeContrastFailures, seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const ENDPOINT_VARIABLE = 'AI_NOVEL_USAGE_STATS_TEST_ENDPOINT'
const CHINESE = /\p{Script=Han}/u
const REQUEST_HEADERS = ['accept', 'accept-encoding', 'accept-language', 'connection', 'content-length', 'content-type', 'host', 'sec-fetch-mode', 'user-agent']

const notice = page => page.getByRole('dialog', { name: '书童想知道哪些功能有用' })
const statsRow = page => stage.root(page).locator('.stage-set-row').filter({ hasText: '匿名使用统计' })
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms) })

async function arrived(received, count) {
  const deadline = Date.now() + 15_000
  while (received.length < count && Date.now() < deadline) await pause(50)
  await pause(500)
}

function receive(fake) {
  const received = []
  fake.setScenarioRequestHandler((request, response) => {
    if (request.url !== '/report') return false
    let body = ''
    request.setEncoding('utf8').on('data', chunk => { body += chunk }).on('end', () => {
      received.push({ headers: request.headers, body })
      if (!received.silent) response.writeHead(204).end()
    })
    return true
  })
  return received
}

function globalFile(root, name) {
  const found = fs.readdirSync(root, { recursive: true }).map(String).find(entry => path.basename(entry) === name)
  return found && path.join(root, found)
}

async function restartCollecting({ restart, fake, onCleanup }) {
  onCleanup(() => { delete process.env[ENDPOINT_VARIABLE] })
  await restart({ beforeLaunch: () => { process.env[ENDPOINT_VARIABLE] = `http://127.0.0.1:${fake.port}/report` } })
}

async function openRow(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, '关于与更新')
  await statsRow(page).scrollIntoViewIfNeeded()
}

function assertClean(report) {
  assert.doesNotMatch(report.body, CHINESE, '发出的内容里没有一个汉字')
  for (const word of [FAKE_MODEL.modelName, FAKE_MODEL.baseUrl, FAKE_MODEL.apiKey, 'projects']) assert.ok(!report.body.includes(word), `发出的内容里没有 ${word}`)
  assert.deepEqual(Object.keys(report.headers).sort(), REQUEST_HEADERS)
  assert.equal(report.headers['user-agent'], 'Pagekin')
}

export const USAGE_STATS_SCENARIOS = {
  'usage-stats-notice': { model: true, setup: seedStageSample, run: async context => {
    const { fake, roots, restart, shoot } = context
    const received = receive(fake)
    assert.equal(await notice(context.page).count(), 0, '隔离数据目录里不弹')
    const config = globalFile(roots.canonical, 'config.json')
    assert.equal(config && 'usageStats' in JSON.parse(fs.readFileSync(config, 'utf8')), false, '配置和旧版本一样没有这一项')

    await restartCollecting(context)
    await notice(context.page).waitFor({ state: 'visible' })
    await context.page.setViewportSize({ width: 1024, height: 640 })
    const box = await notice(context.page).boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= 640, '最矮的窗口放得下弹窗')
    const [off, on] = await Promise.all(['关闭统计', '知道了'].map(name => notice(context.page).getByRole('button', { name, exact: true }).boundingBox()))
    assert.deepEqual([off.width, off.height], [on.width, on.height], '两个按钮一样大')
    const contrast = await chromeContrastFailures(context.page)
    await shoot('usage-stats-notice-shown')
    await notice(context.page).getByRole('button', { name: '查看会发送什么' }).click()
    await notice(context.page).getByText('"week":', { exact: false }).waitFor({ state: 'visible' })
    const opened = await notice(context.page).boundingBox()
    assert.ok(opened.y >= 0 && opened.y + opened.height <= 640, '展开后弹窗仍在窗口里')
    await shoot('usage-stats-notice-contents')
    await context.page.keyboard.press('Escape')
    await notice(context.page).waitFor({ state: 'detached' })

    await restart()
    await notice(context.page).waitFor({ state: 'visible' })
    await notice(context.page).getByRole('button', { name: '关闭统计', exact: true }).click()
    await notice(context.page).waitFor({ state: 'detached' })

    await restart()
    await stage.openSettings(context.page)
    await pause(1_500)
    assert.equal(await notice(context.page).count(), 0, '关闭后重启不再弹')
    assert.equal(globalFile(roots.canonical, 'usage-stats.json'), undefined, '没有留下统计文件')
    assert.deepEqual(received, [], '一个请求也没发')
    assert.deepEqual(contrast, [], '文字对比度不足')
  } },

  'usage-stats-report': { model: true, setup: context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    for (const draft of await invoke(page, 'db:draft-list', 3, projectPath, session)) {
      assert.equal((await invoke(page, 'db:draft-delete', draft.id, projectPath, session)).success, true)
    }
  } }), run: async context => {
    const { fake, roots, restart, shoot } = context
    const received = receive(fake)
    await restartCollecting(context)
    await notice(context.page).getByRole('button', { name: '知道了', exact: true }).click()
    await notice(context.page).waitFor({ state: 'detached' })
    await stage.openFromLibrary(context.page, STAGE_SAMPLE.name)
    await writeChapter3(context.page)
    await reviewReviseMergeFinalize(context.page)

    await openRow(context.page)
    assert.equal(await statsRow(context.page).getByRole('switch').isChecked(), true)
    assert.deepEqual(await chromeContrastFailures(context.page), [], '设置页文字对比度不足')
    await shoot('usage-stats-setting')
    await statsRow(context.page).getByRole('button', { name: '查看内容' }).click()
    const shown = (await statsRow(context.page).locator('.usage-stats-field code').allTextContents()).map(line => JSON.parse(`{${line}}`))
    await statsRow(context.page).locator('.usage-stats-contents').scrollIntoViewIfNeeded()
    assert.deepEqual(await chromeContrastFailures(context.page), [], '「查看内容」文字对比度不足')
    await shoot('usage-stats-contents')
    assert.deepEqual(received, [], '已有模型和作品的人不发新用户进度，这一周的也还没发')

    received.silent = true
    await restart({ beforeLaunch: () => {
      const file = globalFile(roots.canonical, 'usage-stats.json')
      const state = JSON.parse(fs.readFileSync(file, 'utf8'))
      const earlier = day => new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10)
      state.enabledMonday = earlier(state.enabledMonday)
      state.week.monday = earlier(state.week.monday)
      state.week.days = state.week.days.map(earlier)
      fs.writeFileSync(file, JSON.stringify(state))
    } })
    await arrived(received, 1)
    assert.equal(received.length, 1, '过完一周发一份')
    received.silent = false
    await restart()
    await arrived(received, 2)
    assert.equal(received.length, 2, '服务器不回复时照常写作和退出，下次启动再发')
    assert.equal(received[1].body, received[0].body, '原样重发')
    assertClean(received[0])
    const { fields, ...envelope } = JSON.parse(received[0].body)
    assert.deepEqual({ ...envelope, ...fields, week: null }, { ...Object.assign({}, ...shown), week: null }, '发出的就是「查看内容」里显示的')
    const used = Object.keys(fields).filter(name => fields[name] === true).sort()
    assert.deepEqual(used, ['hasArchitecture', 'hasBlueprint', 'hasImportedManuscript', 'usedReview', 'usedRevision', 'usedSingleChapter'])
    assert.equal(fields.longestWorkChapters, '1-9')
    return { headers: received[0].headers, fields }
  } },

  'usage-stats-newcomer': { model: true, setup: seedStageSample, run: async context => {
    const { fake, invoke } = context
    const received = receive(fake)
    assert.equal((await invoke(context.page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
    for (const book of await invoke(context.page, 'project:recent-list')) await invoke(context.page, 'project:recent-remove', book.path)
    assert.deepEqual(await invoke(context.page, 'project:recent-list'), [])
    await restartCollecting(context)
    await context.app.evaluate(({ session }) => {
      globalThis.__driveChromiumSaw = []
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => { globalThis.__driveChromiumSaw.push(details.url); callback({}) })
    })
    await notice(context.page).getByRole('button', { name: '知道了', exact: true }).click()
    await notice(context.page).waitFor({ state: 'detached' })
    const refused = await invoke(context.page, 'llm:test-connection', { ...FAKE_MODEL, baseUrl: `http://127.0.0.1:${fake.port}/v1`, apiKey: 'sk-drive-secret' })
    assert.equal(refused.success, false)
    assert.equal((await invoke(context.page, 'llm:save-model', FAKE_MODEL)).success, true)
    await arrived(received, 3)
    const reports = received.map(entry => JSON.parse(entry.body))
    assert.deepEqual(reports.map(({ kind, fields }) => fields.step ?? `${kind}:${fields.failure}`), ['stats_enabled', 'first_connection_failure:credential', 'model_configured'])
    assert.equal(new Set(reports.map(report => report.id)).size, 3, '每份的随机号都不同')
    for (const entry of received) {
      assertClean(entry)
      assert.ok(!entry.body.includes('sk-drive-secret'))
    }
    const chromium = await context.app.evaluate(() => globalThis.__driveChromiumSaw)
    assert.deepEqual(chromium.filter(url => url.includes('/report')), [], '发送不经过 Chromium 的网络栈')
    await openRow(context.page)
    await statsRow(context.page).getByRole('button', { name: '查看内容' }).click()
    await statsRow(context.page).getByText('已经发过的新用户进度').scrollIntoViewIfNeeded()
    return { headers: received[0].headers, reports }
  } },
}
