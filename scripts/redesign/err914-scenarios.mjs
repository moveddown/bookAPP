import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

// 中文界面建的蓝图运行，切到英文、日文界面后，运行侧页里的步骤名跟着当前界面语言显示（#914）。

const paletteInput = page => page.getByRole('dialog', { name: /^(搜索与跳转|Search and jump|検索と移動)$/ }).getByRole('combobox')
const PALETTE_TERMS = { 'zh-CN': { settings: '设置', run: '运行侧页' }, 'en-US': { settings: 'Settings', run: 'Run sheet' }, 'ja-JP': { settings: '設定', run: '実行パネル' } }
const paletteTerm = async (page, key) => PALETTE_TERMS[await page.evaluate(() => document.documentElement.lang)][key]
const stepNames = page => runSheet.sheet(page).locator('.run-step-name').allInnerTexts()

async function switchInterface(page, locale) {
  await page.keyboard.press('ControlOrMeta+K')
  await paletteInput(page).waitFor({ state: 'visible' })
  await paletteInput(page).fill(await paletteTerm(page, 'settings'))
  await page.keyboard.press('Enter')
  const nav = stage.root(page).getByRole('navigation', { name: /^(设置分组|Settings sections|設定グループ)$/ })
  await nav.waitFor({ state: 'visible' })
  await nav.getByRole('button', { name: /^(外观|Appearance|外観)$/ }).click()
  await page.getByLabel(/^(界面语言|Interface language|表示言語)$/).selectOption(locale)
  await page.waitForFunction(expected => document.documentElement.lang === expected, locale)
  await page.keyboard.press('Escape')
}

async function showRunSheet(page) {
  if (await runSheet.sheet(page).isVisible()) return
  await page.keyboard.press('ControlOrMeta+K')
  await paletteInput(page).waitFor({ state: 'visible' })
  await paletteInput(page).fill(await paletteTerm(page, 'run'))
  await page.keyboard.press('Enter')
  await runSheet.waitUntilOpen(page)
}

async function lastRunSteps(page) {
  await showRunSheet(page)
  const historyTab = runSheet.sheet(page).getByRole('tab', { name: /^(历史|History|履歴)$/ })
  await historyTab.click()
  const row = runSheet.sheet(page).getByRole('button', { name: /蓝图|blueprint|ブループリント/i }).first()
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  await runSheet.sheet(page).locator('.run-step-name').first().waitFor({ state: 'visible' })
  return stepNames(page)
}

export const ERR914_SCENARIOS = {
  'err914-run-step-names-follow-locale': { model: true, setup: context => seedStageSample(context, { totalChapters: 16 }), run: async ({ page, shoot }) => {
    await blueprint.open(page)
    await blueprint.generateRange(page, 13, 16)
    await runSheet.waitUntilOpen(page)
    await runSheet.sheet(page).locator('.run-step[data-status="failed"]').first().waitFor({ state: 'visible', timeout: 90_000 })
    const zh = await lastRunSteps(page)
    await shoot('err914-zh')

    await switchInterface(page, 'en-US')
    const en = await lastRunSteps(page)
    await shoot('err914-en')

    await switchInterface(page, 'ja-JP')
    const ja = await lastRunSteps(page)
    await shoot('err914-ja')

    assert.deepEqual(zh, ['读取架构', '生成蓝图'])
    assert.deepEqual(en, ['Read architecture', 'Generate blueprints'])
    assert.deepEqual(ja, ['構成を読み込む', 'ブループリントを生成'])
    return { zh, en, ja }
  } },
}
