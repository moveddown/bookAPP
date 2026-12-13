import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { contrastFailures, seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, countUnits } from './stage-sample.mjs'

const GITHUB = 'https://github.com/EthanYoQ/Pagekin'
const SURVEY = 'https://wj.qq.com/s2/29043482/56dj'
const STAR_TEXT = '如果书童帮到了你，请在 GitHub 点个 Star，这对我们意义重大'

const foot = page => stage.spine(page).locator('.stage-spine-foot')
export const starStrip = scope => scope.locator('.star-strip')
const spineLines = page => foot(page).locator('.star-strip-text, .survey-prompt-text').allTextContents()

export async function recordOpenedUrls(app) {
  await app.evaluate(({ shell }) => {
    globalThis.__driveOpened = []
    shell.openExternal = async url => { globalThis.__driveOpened.push(url) }
  })
  return () => app.evaluate(() => globalThis.__driveOpened)
}

export async function starMotion(page) {
  const name = () => page.locator('.star-strip-star').evaluate(star => getComputedStyle(star).animationName)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const normal = await name()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return { normal, reduced: await name() }
}

export async function contrastRatios(page, selectors) {
  const ratios = await contrastFailures(page, selectors.map(selector => [selector, 22]), '[data-shell-presentation="stage"] ')
  for (const selector of selectors) assert.ok(ratios.some(entry => entry.selector === selector), `量到 ${selector}`)
  for (const entry of ratios) assert.ok(entry.ratio >= 4.5, `${entry.selector} 对比度 ${entry.ratio} 不到 4.5`)
  return ratios.map(({ selector, text, ratio }) => ({ selector, text, ratio }))
}

const seedFinalized = (finalized, done = []) => context => seedStageSample(context, { totalChapters: 40, landOnChapter3: false,
  beforeReload: async ({ page, invoke, path, session }) => {
    const content = STAGE_SAMPLE.finalized[2]
    const numbers = Array.from({ length: finalized - 2 }, (_, index) => index + 3)
    for (const number of numbers.filter(number => number > STAGE_SAMPLE.titles.length)) {
      assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: number, title: `潮汐 ${number}`, role: '发展', purpose: '推进线索',
        keyEvents: '林岚继续追查', characters: [] }, path, session)).success, true)
    }
    const imported = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: numbers.map(number => ({
      chapterNumber: number, title: STAGE_SAMPLE.titles[number - 1] ?? `潮汐 ${number}`, content, wordCount: countUnits(content) })) }, path, session)
    assert.equal(imported.success, true, imported.failure?.code)
    await page.evaluate(ids => { for (const id of ids) localStorage.setItem(`pagekin:spinePrompt:${id}`, '{"done":true}') }, done)
  } })

async function assertFinalized(page, finalized) {
  assert.match(await stage.stageButton(page, '正文').innerText(), new RegExp(`${finalized} / 40 定稿`))
}

async function assertFootFits(page) {
  const [spine, slot, settings] = await Promise.all([stage.spine(page), foot(page).locator(':scope > :first-child'),
    foot(page).getByRole('button', { name: '设置', exact: true })].map(locator => locator.boundingBox()))
  assert.ok(slot.x >= spine.x && slot.x + slot.width <= spine.x + spine.width, '提示不超出左栏')
  assert.ok(slot.y + slot.height <= settings.y, '提示在「设置」上面，不遮住它')
}

const surveyScenario = (name, finalized, done) => ({ model: false, setup: seedFinalized(finalized, done), run: async ({ app, page, shoot }) => {
  const opened = await recordOpenedUrls(app)
  await assertFinalized(page, finalized)
  assert.deepEqual(await spineLines(page), [`写到第 ${finalized} 章了。想听听你是怎么用书童的：2 分钟问卷`])
  await assertFootFits(page)
  const contrast = await contrastRatios(page, ['.survey-prompt-text', '.survey-prompt-link'])
  await shoot(`${name}-shown`)
  await foot(page).getByRole('button', { name: '2 分钟问卷' }).click()
  await foot(page).locator('.survey-prompt').waitFor({ state: 'detached' })
  assert.deepEqual(await opened(), [SURVEY])
  assert.equal(await page.evaluate(() => localStorage.getItem('pagekin:survey:opened')), '1')
  return { contrast, opened: [SURVEY] }
} })

export const STAR_PROMPT_SCENARIOS = {
  'star-model-test': { model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    const opened = await recordOpenedUrls(app)
    await stage.openSettings(page)
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).click()
    await page.locator('select:has(option[value="openai-responses"])').selectOption('openai-responses')
    const root = stage.root(page)
    assert.equal(await starStrip(root).count(), 0, '还没测试时没有 Star 条')
    const test = page.getByRole('button', { name: '测试连接', exact: true })
    await test.click()
    await page.getByText('连接成功', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    await starStrip(root).scrollIntoViewIfNeeded()
    assert.equal(await starStrip(root).locator('.star-strip-text').textContent(), STAR_TEXT)
    const contrast = await contrastRatios(page, ['.star-strip-text', '.star-strip-go'])
    await shoot('star-model-test-shown')
    assert.deepEqual(await starMotion(page), { normal: 'star-strip-spin', reduced: 'none' })
    await page.getByText('连接成功', { exact: true }).waitFor({ state: 'detached' })
    await starStrip(root).getByRole('button', { name: '去点 Star' }).click()
    await starStrip(root).waitFor({ state: 'detached' })
    assert.deepEqual(await opened(), [GITHUB])
    await test.click()
    await page.getByText('连接成功', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(await starStrip(root).count(), 0, '点过之后再测试成功也不出现')
    return { contrast, opened: [GITHUB] }
  } },
  'star-spine': { model: false, setup: seedFinalized(3), run: async context => {
    const { page, shoot } = context
    await assertFinalized(page, 3)
    assert.deepEqual(await spineLines(page), [STAR_TEXT])
    await assertFootFits(page)
    assert.deepEqual(await starMotion(page), { normal: 'none', reduced: 'none' }, '左栏的星不转')
    const contrast = await contrastRatios(page, ['.star-strip-text', '.star-strip-go'])
    await shoot('star-spine-shown')
    const { width, height } = page.viewportSize()
    for (const [low, shown] of [[640, 0], [660, 1], [672, 1], [900, 1]]) {
      await page.setViewportSize({ width: 1024, height: low })
      await page.waitForFunction(count => document.querySelectorAll('.stage-spine-foot .star-strip').length === count, shown)
      const settings = await foot(page).getByRole('button', { name: '设置', exact: true }).boundingBox()
      assert.ok(settings.y + settings.height <= low, `窗口高 ${low} 时「设置」完整可见`)
      await shoot(`star-spine-height-${low}`)
    }
    await page.setViewportSize({ width, height })
    const starts = () => context.page.evaluate(() => JSON.parse(localStorage.getItem('pagekin:spinePrompt:star-ch3')).starts)
    const firstLaunch = await starts()
    assert.equal(firstLaunch.length, 1)
    await context.reload()
    await stage.openAfterRestart(page, STAGE_SAMPLE.name)
    await starStrip(foot(page)).waitFor({ state: 'visible' })
    assert.deepEqual(await starts(), firstLaunch, '应用没退出时重建界面，不多算一次启动')
    const launches = []
    for (let launch = 2; launch <= 4; launch++) {
      await context.restart()
      if (launch === 2) await context.page.setViewportSize({ width: 1024, height: 640 })
      await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
      await assertFinalized(context.page, 3)
      if (launch === 2) {
        assert.deepEqual(await spineLines(context.page), [], '窗口高 640 时不显示')
        assert.deepEqual(await starts(), firstLaunch, '没显示就不算出现过')
        await context.page.setViewportSize({ width, height })
        await starStrip(foot(context.page)).waitFor({ state: 'visible' })
      }
      launches.push(await spineLines(context.page))
    }
    assert.deepEqual(launches, [[STAR_TEXT], [STAR_TEXT], []], '前 3 次启动出现，第 4 次不再出现')
    return { contrast, launches: launches.map(lines => lines.length) }
  } },
  'star-spine-open-failed': { model: false, setup: seedFinalized(3), run: async ({ app, page, shoot }) => {
    await app.evaluate(({ shell }) => { shell.openExternal = async () => { throw new Error('no browser') } })
    await page.setViewportSize({ width: 1024, height: 660 })
    const strip = starStrip(foot(page))
    await strip.waitFor({ state: 'visible' })
    const before = (await strip.boundingBox()).height
    await strip.getByRole('button', { name: '去点 Star' }).click()
    await strip.getByRole('alert').waitFor({ state: 'visible' })
    assert.equal(await strip.getByRole('alert').textContent(), '无法打开书童的 GitHub 页面，请稍后重试。')
    assert.equal(await strip.locator('.star-strip-text').count(), 0, '原因占用那句话的位置')
    assert.ok((await strip.boundingBox()).height <= before, '打不开时提示不变高')
    await strip.getByRole('button', { name: '关闭' }).click({ trial: true })
    await assertFootFits(page)
    const contrast = await contrastRatios(page, ['.star-strip-error'])
    await shoot('star-spine-open-failed-shown')
    const opened = await recordOpenedUrls(app)
    await strip.getByRole('button', { name: '去点 Star' }).click()
    await strip.waitFor({ state: 'detached' })
    assert.deepEqual(await opened(), [GITHUB])
    assert.equal(await page.evaluate(() => localStorage.getItem('pagekin:starPrompt:clicked')), '1')
    return { contrast, opened: [GITHUB] }
  } },
  'star-survey-ch10': surveyScenario('star-survey-ch10', 10, ['star-ch3']),
  'star-survey-ch30': surveyScenario('star-survey-ch30', 30, ['star-ch3', 'survey-ch10']),
}
