import assert from 'node:assert/strict'

import * as materials from './pages/materials.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample, untilGateHolds } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const MAX_ZOOM = 1.5
const LONG_NAME = '灯塔：雾钟每晚提前一刻响起的那些年里，北堤外沉船名录上缺失的第十三个名字'
const WINDOWS = [[1024, 768], [960, 720]]

const topbarLayout = page => stage.root(page).getByRole('banner').evaluate((banner, selector) => {
  const close = banner.querySelector(selector).getBoundingClientRect()
  const hit = document.elementFromPoint(Math.min(close.left + close.width / 2, innerWidth - 1), close.top + close.height / 2)
  const items = [...banner.children].filter(child => child.getBoundingClientRect().width > 1)
  const overlaps = items.slice(1).flatMap((item, index) => {
    const before = items[index].getBoundingClientRect().right, start = item.getBoundingClientRect().left
    return before > start + 0.5 ? [`${items[index].className} > ${item.className}`] : []
  })
  const spilled = [...banner.querySelectorAll('button, nav, [role="status"]')]
    .filter(node => node.getClientRects().length > 0 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflow === 'visible')
    .map(node => node.className)
  const capsule = banner.querySelector('.stage-capsule')
  const capsuleCut = capsule ? capsule.scrollWidth > capsule.clientWidth + 1 : false
  const unsaved = banner.querySelector('.stage-saved[data-dirty] .stage-saved-text')
  const unsavedHidden = unsaved ? unsaved.getBoundingClientRect().width <= 1 : false
  return { closeRight: Math.round(close.right * 10) / 10, viewport: Math.round(innerWidth * 100) / 100,
    clickable: banner.querySelector(selector).contains(hit), overlaps, spilled, capsuleCut, unsavedHidden }
}, stage.WINDOW_CLOSE)

const zoomTo = (page, factor) => page.evaluate(value => window.aiNovelAPI.setZoomFactor(value), factor)

async function measureZoomed(page, shoot, label, failures, measured) {
  await zoomTo(page, MAX_ZOOM)
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(expected => Math.abs(innerWidth - expected) < 1, width / MAX_ZOOM)
    await page.waitForTimeout(300)
    const layout = await topbarLayout(page)
    const key = `${label}-${Math.round(width / MAX_ZOOM)}`
    measured[key] = layout
    if (layout.closeRight > layout.viewport + 0.5 || !layout.clickable || layout.overlaps.length > 0 || layout.spilled.length > 0 || layout.capsuleCut || layout.unsavedHidden) failures.push(`${key}：${JSON.stringify(layout)}`)
    await shoot(`topbar-zoom-${key}`)
  }
  await zoomTo(page, 1)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => innerWidth === 1440)
}

export const TOPBAR_ZOOM_SCENARIOS = {
  'topbar-zoom': { model: true, setup: async context => {
    await seedStageSample(context, { open: false, beforeReload: async ({ page, invoke }) => {
      assert.equal((await invoke(page, 'config:set', { dailyWordGoal: 200000 })).success, true)
    } })
    await context.app.evaluate(({ ipcMain }, name) => {
      const handlers = ipcMain._invokeHandlers
      const open = handlers.get('project:open')
      handlers.set('project:open', async (...args) => {
        const result = await open(...args)
        if (result?.project) result.project.name = name
        return result
      })
    }, LONG_NAME)
  }, run: async ({ page, invoke, reload, fake, shoot }) => {
    const failures = [], measured = {}
    await measureZoomed(page, shoot, 'library-zh', failures, measured)

    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    const prose = await stage.openChapter(page, 4)
    await prose.click()
    await page.keyboard.press('End')
    await page.keyboard.type('潮')
    await stage.saveStatus(page).filter({ hasText: /^未保存$/ }).waitFor({ state: 'visible' })
    fake.replyCharacterCards()
    await page.keyboard.press('ControlOrMeta+K')
    await stage.paletteInput(page).fill('角色')
    await stage.palette(page).getByRole('option', { name: /^角色/ }).first().click()
    await materials.importCharacterCards(page, '姓名：守塔人\n身份：灯塔看守，记得每一次钟声。')
    await runSheet.waitUntilOpen(page)
    await runSheet.anyCard(page).filter({ hasText: '等你确认' }).getByRole('button', { name: '按当前选择确认', disabled: false }).waitFor({ state: 'visible', timeout: 60_000 })
    await measureZoomed(page, shoot, 'waiting-unsaved-zh', failures, measured)
    await stage.stageButton(page, '蓝图').click()
    fake.gate.hold()
    await page.getByRole('button', { name: /^写第 \d+ 章$/ }).click()
    await untilGateHolds(fake.gate, 60_000)
    await stage.root(page).locator('.stage-capsule').filter({ hasText: '项运行中' }).waitFor({ state: 'visible', timeout: 30_000 })
    await measureZoomed(page, shoot, 'two-runs-unsaved-zh', failures, measured)
    fake.gate.release()
    await runSheet.openFromPalette(page)
    await runSheet.anyCard(page).filter({ hasText: '等你确认' }).getByRole('button', { name: '按当前选择确认' }).click()
    await page.waitForFunction(() => !document.querySelector('.stage-capsule:not([data-tone="ok"])'), null, { timeout: 120_000 })
    await page.keyboard.press('Escape')
    await stage.openChapter(page, 4)
    await stage.saveProse(page)

    assert.equal((await invoke(page, 'config:set', { locale: 'en-US' })).success, true)
    await reload()
    await measureZoomed(page, shoot, 'library-en', failures, measured)
    await stage.openFromLibraryEn(page, STAGE_SAMPLE.name)
    await page.getByRole('button', { name: /^Today [\d,]+ \/ 200,000 / }).waitFor({ state: 'visible', timeout: 15_000 })
    await page.getByRole('navigation', { name: 'Writing flow' }).getByRole('button', { name: /^Blueprint/ }).click()
    fake.gate.hold()
    await page.getByRole('button', { name: /^Write chapter \d+$/ }).click()
    await untilGateHolds(fake.gate, 60_000)
    await page.locator('.stage-capsule-wait').waitFor({ state: 'visible', timeout: 30_000 })
    await measureZoomed(page, shoot, 'running-en', failures, measured)
    await page.getByRole('button', { name: 'Enter focus mode', exact: true }).click()
    await stage.root(page).getByRole('banner').getByRole('button', { name: 'Exit focus mode' }).waitFor({ state: 'visible' })
    await measureZoomed(page, shoot, 'focus-en', failures, measured)
    fake.gate.release()
    assert.deepEqual(failures, [], `最大界面缩放下关闭按钮都在窗口内、可点，顶栏各项不重叠：${JSON.stringify(measured)}`)
    return measured
  } },
}
