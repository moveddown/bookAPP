import assert from 'node:assert/strict'

import { runsStarted, waitRunDone } from './i686-scenarios.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as shell from './pages/shell.mjs'
import { seedStageSample } from './scenarios.mjs'

const seed = context => seedStageSample(context, {
  landOnChapter3: true,
  beforeReload: async ({ page, invoke, path, session }) => {
    const blueprint = await invoke(page, 'db:blueprint-get', 4, path, session)
    assert.equal((await invoke(page, 'db:blueprint-upsert', { ...blueprint, keyEvents: '' }, path, session)).success, true)
  },
})

export const I1072_SCENARIOS = {
  'i1072-review-short': { model: true, setup: seed, run: async ({ page }) => {
    await chapterView.open(page, 4)
    const started = await runsStarted(page)
    await chapterView.review(page)
    await waitRunDone(page, started)
    await shell.waitForCompletionToast(page)
    await shell.dismissCompletionToasts(page)
    const sheet = chapterView.reviewSheet(page)
    await page.waitForTimeout(500)
    const stats = await sheet.locator('.pi-sheet-body').evaluate(body => ({
      gridHeight: Math.round(body.querySelector('.pi-stats').getBoundingClientRect().height),
      overflowing: body.scrollHeight > body.clientHeight,
      items: body.querySelectorAll('[role="checkbox"], input[type="checkbox"]').length,
    }))
    assert.equal(stats.overflowing, false, `内容少的审稿报告不出滚动：${JSON.stringify(stats)}`)
    assert.ok(stats.gridHeight > 0, `统计格有高度：${JSON.stringify(stats)}`)
    return stats
  } },
}
