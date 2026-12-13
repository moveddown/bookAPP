import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const NAME_FIRST_JA = '先に新しい作品の名前と保存場所を入力してから、小説ファイルを選んでください。'

const japaneseSample = context => seedStageSample(context, { open: false, beforeReload: async ({ page, invoke }) => {
  assert.equal((await invoke(page, 'config:set', { locale: 'ja-JP' })).success, true)
} })

export const JACOPYA_SCENARIOS = {
  'jacopya-import-name-first-ja': { model: false, setup: japaneseSample, run: async ({ page, shoot }) => {
    await stage.openFromLibraryJa(page, STAGE_SAMPLE.name)
    await page.getByRole('navigation', { name: '執筆工程' }).waitFor({ state: 'visible', timeout: 20_000 })
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'ja-JP')

    await stage.root(page).getByRole('banner').getByRole('button', { name: `『${STAGE_SAMPLE.name}』の作品メニュー` }).click()
    await page.getByRole('menuitem', { name: '小説の分析と模倣…', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '小説の分析と模倣' })
    await dialog.getByTestId('import-target-new').click()
    await dialog.getByTestId('import-source-choose').click()
    const error = dialog.getByText(NAME_FIRST_JA, { exact: true })
    await error.waitFor({ state: 'visible' })
    await page.waitForTimeout(400)
    await shoot('jacopya-import-name-first-ja')
    return { error: await error.innerText() }
  } },
}
