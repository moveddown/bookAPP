import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { openChapter } from './f491-scenarios.mjs'

const KB_IMPORT_JA = 'ナレッジベースに取り込む'

async function failKnowledgeImport(app) {
  await app.evaluate(() => {
    const fs = globalThis.process.getBuiltinModule('node:fs')
    const linkSync = fs.linkSync
    fs.linkSync = (existing, target) => {
      if (!String(target).includes('.link-probe-')) return linkSync(existing, target)
      throw Object.assign(new Error('EISDIR: illegal operation on a directory, link'), { code: 'EISDIR' })
    }
  })
}

const postSettled = (page, label) => page.waitForFunction(label => {
  const rows = [...document.querySelectorAll(`[aria-label="${label}"] li`)]
  return rows.length > 0 && rows.every(row => ['success', 'failed', 'retired'].includes(row.dataset.state))
    && !document.querySelector('.stage-capsule:not([data-tone="ok"])')
}, label, { timeout: 90_000 })

async function toJapanese(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, '外观')
  await page.getByLabel('界面语言').selectOption('ja-JP')
  await page.waitForFunction(() => document.documentElement.lang === 'ja-JP')
  await stage.root(page).getByRole('button', { name: /^(作品|本棚)に戻る$/u }).click()
}

export const F2LOC_SCENARIOS = {
  'f2loc-repair-failed-ja': { model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    await failKnowledgeImport(app)
    await openChapter(page, 4)
    await chapterView.finalize(page, 4)
    await postSettled(page, '定稿后处理')
    await toJapanese(page)
    const panel = page.getByRole('region', { name: '定稿後処理' })
    await panel.waitFor({ state: 'visible' })
    const failedRow = await panel.locator('li[data-state="failed"] b').allInnerTexts()
    await panel.getByRole('button', { name: '失敗したステップを再試行' }).click()
    const shown = page.getByText(/^後処理の修復に失敗しました/u).first()
    await shown.waitFor({ state: 'visible', timeout: 90_000 })
    const sentence = (await shown.innerText()).trim()
    await shoot('f2loc-repair-failed-ja')
    assert.deepEqual(failedRow, [KB_IMPORT_JA], '日文界面的后处理面板里失败的一行是导入知识库的日文名')
    assert.ok(sentence.startsWith(`後処理の修復に失敗しました（${KB_IMPORT_JA}）。`), `修复失败说明整句日文、步骤名与面板一致：${sentence}`)
    return { failedRow, sentence }
  } },
}
