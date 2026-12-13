import * as arch from './pages/architecture.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedArch } from './arch-scenarios.mjs'
import { reopenRunSheet, rereviewChapter3 } from './chapter-scenarios.mjs'
import { generate } from './prop-rel-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const settle = page => page.waitForTimeout(400)

async function shootDialog(page, shoot, name, shot) {
  const dialog = page.getByRole('dialog', { name })
  await dialog.waitFor({ state: 'visible' })
  await settle(page)
  await shoot(shot)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
}

export const UI_COLOR_SCENARIOS = {
  'ui-color-pages': { model: true, setup: seedArch({ characters: ['守塔人', '沈砚', '何婆婆'] }), run: async ({ page, shoot }) => {
    const root = stage.root(page)
    await stage.openSettings(page)
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」` }).click()
    await shoot('ui-color-model-form')
    await root.getByRole('button', { name: '取消', exact: true }).click()
    for (const [name, slug] of [['提示词模板', 'prompts'], ['写作 Skills', 'skills'], ['项目备份', 'backups']]) {
      await stage.showSettingsPage(page, name)
      await shoot(`ui-color-${slug}`)
    }
    await stage.showSettingsPage(page, '检索模型')
    const rerank = root.locator('[data-rerank-section]')
    await rerank.locator('.stage-set-rerank-head').click()
    await rerank.getByRole('button', { name: '添加重排模型' }).click()
    await rerank.locator('select').first().waitFor({ state: 'visible' })
    await rerank.scrollIntoViewIfNeeded()
    await shoot('ui-color-rerank-form')
    await stage.closeSettings(page)

    await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '小说拆解与仿写…')
    await page.getByRole('dialog', { name: '小说拆解与仿写' }).getByTestId('import-purpose-reference').waitFor({ state: 'visible' })
    await shootDialog(page, shoot, '小说拆解与仿写', 'ui-color-import-dialog')
    await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '导出…')
    await shootDialog(page, shoot, '导出项目', 'ui-color-export-dialog')

    await arch.open(page)
    await arch.section(page, 'worldbuilding').getByRole('button', { name: '编辑', exact: true }).click()
    await root.locator('.stage-content .cm-content').waitFor({ state: 'visible' })
    await settle(page)
    await shoot('ui-color-arch-viewer')
    await root.locator('.stage-content .cm-content').click()
    await page.keyboard.press('ControlOrMeta+F')
    await root.locator('.cm-search input[name="search"]').fill('雾')
    await page.keyboard.press('Enter')
    await settle(page)
    await shoot('ui-color-find-panel')
    await page.keyboard.press('ControlOrMeta+F')
    await root.locator('.cm-search').waitFor({ state: 'detached' })
    await root.locator('.stage-content').getByTitle(/^AI (重新)?生成「世界观」$/).click()
    await shootDialog(page, shoot, /^AI (重新)?生成/, 'ui-color-arch-confirm')

    await arch.open(page)
    await arch.openCast(page)
    await root.getByRole('button', { name: '关系图谱', exact: true }).click()
    await root.locator('.cast-graph canvas').waitFor({ state: 'visible' })
    await settle(page)
    await shoot('ui-color-cast-graph')
  } },
  'ui-color-budget': { model: true, setup: seedStageSample, run: async context => {
    const { page, shoot } = context
    await rereviewChapter3(context, { unsaved: true })
    await reopenRunSheet(context)
    const card = runSheet.recovery(page).getByRole('article').filter({ hasText: '第3章审稿候选' })
    await card.locator('details', { hasText: '预算诊断' }).locator('summary').click()
    await card.getByText('请求 1').waitFor({ state: 'visible' })
    await card.scrollIntoViewIfNeeded()
    await settle(page)
    await shoot('ui-color-budget')
  } },
  'ui-color-proposal': { model: true, setup: context => seedStageSample(context, { totalChapters: 16 }), run: async ({ page, fake, shoot }) => {
    await blueprint.open(page)
    fake.replyDirectoryBlueprints(13)
    await generate(page, fake, 13, 14)
    await arch.open(page)
    await arch.openCast(page)
    const card = stage.root(page).getByRole('region', { name: '待处理的角色建议' }).locator('[data-kind="decision"]')
    await card.getByRole('button', { name: '检查蓝图角色决策' }).click()
    await card.getByRole('checkbox', { name: /雾灯人 → 林岚：暗中守护/u }).waitFor({ state: 'visible' })
    await settle(page)
    await shoot('ui-color-proposal')
  } },
}

const PROPS = ['display', 'color', 'lineHeight', 'fontWeight', 'backgroundColor', 'borderTopColor', 'borderTopWidth', 'borderTopLeftRadius', 'fontSize', 'width', 'height', 'minWidth', 'maxWidth', 'maxHeight',
  'overflowX', 'overflowY', 'flexDirection', 'justifyContent', 'rowGap', 'columnGap', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'outlineStyle', 'boxShadow']
const CONTROL = "input:not([type='checkbox'], [type='radio'], [type='range']), select, textarea"

function snapshot(scope, props) {
  const flat = node => [...node.children].flatMap(child => child.classList.contains('stage-set-legacy') ? flat(child) : [child])
  const out = {}
  const walk = (node, key) => {
    const style = getComputedStyle(node)
    out[key] = Object.fromEntries(props.map(prop => [prop, style[prop]]))
    flat(node).forEach((child, index) => walk(child, `${key}/${child.tagName.toLowerCase()}${index}`))
  }
  walk(scope, 'root')
  return out
}

async function measure(page, selector) {
  const scope = page.locator(selector).first()
  await scope.waitFor({ state: 'visible' })
  await settle(page)
  const table = { static: await scope.evaluate(snapshot, PROPS) }
  const controls = scope.locator(CONTROL)
  for (let index = 0; index < await controls.count(); index++) {
    const control = controls.nth(index)
    if (!await control.isVisible()) continue
    await control.scrollIntoViewIfNeeded()
    await control.hover()
    await page.waitForTimeout(250)
    table[`hover${index}`] = await control.evaluate((node, props) => Object.fromEntries(props.map(prop => [prop, getComputedStyle(node)[prop]])), PROPS)
    await control.focus()
    await page.waitForTimeout(250)
    table[`focus${index}`] = await control.evaluate((node, props) => Object.fromEntries(props.map(prop => [prop, getComputedStyle(node)[prop]])), PROPS)
    await control.evaluate(node => node.blur())
    await page.mouse.move(0, 0)
  }
  return table
}

UI_COLOR_SCENARIOS['ui-color-measure'] = { model: true, requires: { env: { UI_COLOR_MEASURE: '设为测量结果 JSON 的输出路径' } }, setup: seedArch({ characters: ['守塔人', '沈砚', '何婆婆'] }), run: async ({ page }) => {
  const root = stage.root(page)
  const tables = {}
  await stage.openSettings(page)
  await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」` }).click()
  tables.modelForm = await measure(page, '.stage-set-inner')
  await root.getByRole('button', { name: '取消', exact: true }).click()
  for (const [name, slug] of [['提示词模板', 'prompts'], ['写作 Skills', 'skills'], ['项目备份', 'backups']]) {
    await stage.showSettingsPage(page, name)
    tables[slug] = await measure(page, '.stage-set-inner')
  }
  await stage.showSettingsPage(page, '检索模型')
  const rerank = root.locator('[data-rerank-section]')
  await rerank.locator('.stage-set-rerank-head').click()
  await rerank.getByRole('button', { name: '添加重排模型' }).click()
  tables.rerankForm = await measure(page, '.stage-set-rerank-body')
  await stage.closeSettings(page)

  await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '小说拆解与仿写…')
  await page.getByRole('dialog', { name: '小说拆解与仿写' }).getByTestId('import-purpose-reference').waitFor({ state: 'visible' })
  tables.importDialog = await measure(page, '[role="dialog"]')
  await page.keyboard.press('Escape')
  await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '导出…')
  tables.exportDialog = await measure(page, '[role="dialog"]')
  await page.keyboard.press('Escape')
  await arch.open(page)
  await arch.section(page, 'worldbuilding').getByRole('button', { name: '编辑', exact: true }).click()
  await root.locator('.stage-content .cm-content').waitFor({ state: 'visible' })
  await root.locator('.stage-content').getByTitle(/^AI (重新)?生成「世界观」$/).click()
  tables.archConfirm = await measure(page, '[role="dialog"]')
  await page.keyboard.press('Escape')
  const fs = await import('node:fs')
  fs.writeFileSync(process.env.UI_COLOR_MEASURE, JSON.stringify(tables, null, 1))
  return { tables: Object.keys(tables) }
} }
