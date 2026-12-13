import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { chromeContrastFailures, seedStageSample } from './scenarios.mjs'
import { contrastRatios, recordOpenedUrls, starMotion, starStrip } from './star-prompt-scenarios.mjs'

const rowTitles = page => page.locator('.stage-set-row-title').allTextContents()

async function openAbout(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, '关于与更新')
  await starStrip(stage.root(page)).waitFor({ state: 'visible' })
}

export const ABOUT_STAR_SCENARIOS = {
  'about-star-row': { model: false, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    const opened = await recordOpenedUrls(app)
    const root = stage.root(page)
    await openAbout(page)
    assert.deepEqual(await rowTitles(page), ['说说你怎么用书童', '检查更新'], 'Star 条开着时没有 GitHub 行，问卷行在检查更新之前')
    assert.equal(await root.getByRole('button', { name: '官方主页' }).count(), 0, '官方主页按钮已删除')
    assert.deepEqual(await chromeContrastFailures(page), [], '关于页文字对比度不足')
    const contrast = await contrastRatios(page, ['.star-strip-text', '.star-strip-go', '.stage-set-row-title', '.stage-set-row-desc'])
    await shoot('about-star-shown')
    assert.deepEqual(await starMotion(page), { normal: 'star-strip-spin', reduced: 'none' }, '减少动态效果时星不转')
    await starStrip(root).getByRole('button', { name: '去点 Star' }).click()
    await root.getByRole('button', { name: '去填问卷' }).click()
    await page.waitForFunction(() => localStorage.getItem('pagekin:survey:opened') === '1')
    assert.deepEqual(await opened(), ['https://github.com/EthanYoQ/Pagekin', 'https://wj.qq.com/s2/29043482/56dj'])
    assert.equal(await starStrip(root).count(), 1, '点过之后关于页的 Star 条还在')
    await starStrip(root).getByRole('button', { name: '关闭' }).click()
    assert.deepEqual(await rowTitles(page), ['在 GitHub 上支持书童', '说说你怎么用书童', '检查更新'], '关掉后换回普通行')
    assert.deepEqual(await chromeContrastFailures(page), [], '关掉后文字对比度不足')
    await shoot('about-star-dismissed')
    return { contrast, opened: await opened() }
  }, after: async ({ page }) => {
    await page.keyboard.press('Escape')
    await stage.settingsNav(page).waitFor({ state: 'detached' })
  } },
  'about-star-en': { model: false, setup: seedStageSample, run: async ({ page }) => {
    await openAbout(page)
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption('en-US')
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'About & updates', exact: true }).click()
    const root = stage.root(page)
    assert.equal(await starStrip(root).locator('.star-strip-text').textContent(), 'If Pagekin has helped you, please star us on GitHub — it means a lot to us')
    assert.deepEqual(await rowTitles(page), ['Check for updates'], '英文界面没有问卷入口')
    const contrast = await contrastRatios(page, ['.star-strip-text', '.star-strip-go'])
    return { contrast }
  } },
}
