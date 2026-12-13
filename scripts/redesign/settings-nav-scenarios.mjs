import assert from 'node:assert/strict'

import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { crushedText, resize } from './visual-scenarios.mjs'

const PAGE_IDS = ['llm', 'embedding', 'appearance', 'stage-models', 'proxy', 'prompts', 'skills', 'backup', 'about']
const WIDE_VIEWPORTS = [[1440, 900], [1280, 800], [1024, 768]]
const NARROW_VIEWPORTS = [[820, 640], [683, 512]]
const COLLAPSE_BELOW = 680
const NAV_WIDTH = 232

const settle = page => page.waitForTimeout(400)

const layout = page => page.evaluate(() => {
  const nav = document.querySelector('.stage-set-nav')
  const body = document.querySelector('.stage-set-body')
  const width = element => Math.round(element.getBoundingClientRect().width)
  return {
    settings: width(document.querySelector('.stage-settings')),
    nav: width(nav),
    navHeight: Math.round(nav.getBoundingClientRect().height),
    body: width(body),
    inner: document.querySelector('.stage-set-inner').clientWidth,
    bodyOverflow: body.scrollWidth - body.clientWidth,
    navOverflow: nav.scrollWidth - nav.clientWidth,
  }
})

export const SETTINGS_NAV_SCENARIOS = {
  'settings-nav-narrow': { model: false, setup: seedStageSample, run: async ({ page, shoot }) => {
    await stage.openSettings(page)
    const groups = await stage.settingsGroups(page)
    const names = groups.flatMap(group => group.pages)
    assert.equal(names.length, PAGE_IDS.length, '设置页共九页')
    const measured = {}
    const failures = []

    for (const [width, height] of WIDE_VIEWPORTS) {
      await resize(page, width, height)
      for (const [index, name] of names.entries()) {
        await stage.showSettingsPage(page, name)
        await settle(page)
        const box = await layout(page)
        measured[`${PAGE_IDS[index]}-${width}`] = box
        if (box.settings < COLLAPSE_BELOW || box.nav !== NAV_WIDTH) failures.push(`${name} @${width}：设置区 ${box.settings}，侧栏宽 ${box.nav}，期望设置区不小于 ${COLLAPSE_BELOW}、侧栏 ${NAV_WIDTH}`)
        await shoot(`settings-nav-${PAGE_IDS[index]}-${width}`)
      }
      assert.equal(await stage.settingsPageSelect(page).isVisible(), false, `${width} 宽时不显示分组下拉`)
    }

    for (const [width, height] of NARROW_VIEWPORTS) {
      await resize(page, width, height)
      const select = stage.settingsPageSelect(page)
      await select.waitFor({ state: 'visible' })
      assert.equal(await stage.settingsLink(page, names[0]).isVisible(), false, `${width} 宽时侧栏链接收起`)
      assert.deepEqual(await select.evaluate(element => [...element.querySelectorAll('optgroup')].map(group => ({
        group: group.label,
        pages: [...group.querySelectorAll('option')].map(option => option.textContent.split(' · ')[0]),
      }))), groups, '下拉的分组和页与侧栏一致')
      const check = async (key, label) => {
        await settle(page)
        const box = { ...await layout(page), crushed: await crushedText(page) }
        measured[`${key}-${width}`] = box
        if (box.settings >= COLLAPSE_BELOW || box.nav !== box.settings || box.body !== box.settings) failures.push(`${label} @${width}：导航或内容没有占满设置区 ${JSON.stringify(box)}`)
        if (box.bodyOverflow > 0 || box.navOverflow > 0) failures.push(`${label} @${width}：横向溢出 ${JSON.stringify(box)}`)
        if (box.crushed.length) failures.push(`${label} @${width}：${box.crushed.join('、')}`)
        await shoot(`settings-nav-${key}-${width}`)
      }
      const show = async index => {
        await select.selectOption(PAGE_IDS[index])
        await stage.root(page).getByRole('heading', { level: 1, name: names[index], exact: true }).waitFor({ state: 'visible' })
        assert.equal(await select.inputValue(), PAGE_IDS[index], `${width} 宽时下拉停在刚选的页`)
      }
      for (const [index, name] of names.entries()) {
        await show(index)
        await check(PAGE_IDS[index], name)
      }
      await show(PAGE_IDS.indexOf('proxy'))
      const proxy = stage.settingsBody(page).locator('.pi-switch')
      await proxy.click()
      await check('proxy-form', '网络代理表单')
      await proxy.click()
      await show(PAGE_IDS.indexOf('llm'))
      await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」` }).click()
      await check('model-form', '模型编辑表单')
      await stage.root(page).getByRole('button', { name: '取消', exact: true }).click()
    }

    await stage.settingsPageSelect(page).selectOption('appearance')
    await page.getByLabel('界面语言').selectOption('en-US')
    await page.waitForFunction(() => document.documentElement.lang === 'en-US')
    const english = stage.root(page).getByRole('navigation', { name: 'Settings sections' }).getByRole('combobox', { name: 'Switch settings page' })
    await english.selectOption('embedding')
    await stage.root(page).getByRole('heading', { level: 1, name: 'Retrieval model', exact: true }).waitFor({ state: 'visible' })
    await settle(page)
    measured['embedding-683-en'] = { ...await layout(page), crushed: await crushedText(page), label: await english.evaluate(element => element.selectedOptions[0].textContent) }
    if (measured['embedding-683-en'].bodyOverflow > 0 || measured['embedding-683-en'].navOverflow > 0) failures.push(`英文界面 @683：横向溢出 ${JSON.stringify(measured['embedding-683-en'])}`)
    await shoot('settings-nav-embedding-683-en')
    await english.selectOption('appearance')
    await page.getByLabel('Interface language').selectOption('zh-CN')
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
    await stage.settingsPageSelect(page).selectOption('llm')

    await resize(page, 1440, 900)
    assert.equal(await stage.currentSettingsPage(page), names[0], '回到宽视口后侧栏标出下拉最后选的那一页')
    assert.deepEqual(failures, [], '设置区不小于 680px 时侧栏 232px；小于 680px 时导航在内容上方，九页都没有横向溢出和一字一行的文字')
    return measured
  } },
}
