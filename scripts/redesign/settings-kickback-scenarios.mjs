import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'
import { seedStageSample } from './scenarios.mjs'

const settingsNav = page => stage.root(page).getByRole('navigation', { name: '设置分组' })
const heading = page => stage.root(page).getByRole('heading', { level: 1 })
const firstTemplate = page => stage.root(page).locator('.stage-settings button.w-full').first()
const guidance = page => stage.root(page).getByRole('textbox', { name: '补充创作指导' })
const openingNotice = page => stage.root(page).locator('.stage-settings').getByRole('status').filter({ hasText: '正在打开作品…' })
const discardDialog = page => page.getByRole('dialog').filter({ hasText: '放弃未保存的修改？' })
const disabled = locator => locator.evaluate(element => element.matches(':disabled'))
const DRAFT = '全局默认的写作指导'

async function holdOpen(app) {
  assert.ok(await app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const original = handlers.get('project:open')
    if (!original) return false
    let release
    const gate = new Promise(resolve => { release = resolve })
    const held = { entered: false, release, done: null }
    globalThis.__settingsKickbackOpen = held
    handlers.set('project:open', (...args) => {
      held.entered = true
      held.done = gate.then(() => original(...args))
      return held.done
    })
    return true
  }), '能让打开作品停在闸门处')
}

async function waitOpenHeld(app, page) {
  for (let tries = 0; !(await app.evaluate(() => globalThis.__settingsKickbackOpen.entered)); tries++) {
    assert.ok(tries < 200, '打开作品已进到主进程')
    await page.waitForTimeout(50)
  }
}

const releaseOpen = app => app.evaluate(async () => {
  const held = globalThis.__settingsKickbackOpen
  held.release()
  await held.done
})

const landed = page => page.locator('.stage-content h1').filter({ hasText: /\S/u, hasNotText: '从流程脊选一步开始' }).first()
  .waitFor({ state: 'attached', timeout: 10_000 })

async function clickOpen(page) {
  await stage.cover(page, STAGE_SAMPLE.name).click()
  await stage.overview(page, STAGE_SAMPLE.name).getByRole('button', { name: `打开《${STAGE_SAMPLE.name}》` }).click()
}

export const SETTINGS_KICKBACK_SCENARIOS = {
  'settings-kickback-slow-open': { model: false, setup: seedStageSample, run: async context => {
    await context.reload()
    const { app, page } = context
    await holdOpen(app)
    await clickOpen(page)
    await waitOpenHeld(app, page)
    await stage.root(page).getByRole('banner').getByRole('button', { name: '设置', exact: true }).click()
    await settingsNav(page).getByRole('button', { name: '网络代理', exact: true }).click()
    await stage.root(page).getByRole('switch', { name: '启用代理' }).click({ force: true })
    await stage.root(page).getByLabel('主机地址').fill('10.0.0.8')
    await context.shoot('settings-kickback-slow-open-typed')
    await releaseOpen(app)
    await stage.spine(page).waitFor({ state: 'visible', timeout: 10_000 })
    await landed(page)
    await context.shoot('settings-kickback-slow-open-after')
    const measured = {
      settingsOpen: await settingsNav(page).isVisible(),
      heading: await heading(page).textContent(),
      proxyOn: await stage.root(page).getByRole('switch', { name: '启用代理' }).isChecked(),
      host: await stage.root(page).getByLabel('主机地址').inputValue(),
      back: await settingsNav(page).getByRole('button', { name: /^返回(作品|书房)$/u }).textContent(),
    }
    assert.deepEqual(measured, { settingsOpen: true, heading: '网络代理', proxyOn: true, host: '10.0.0.8', back: '返回作品' })
    await settingsNav(page).getByRole('button', { name: '返回作品', exact: true }).click()
    await page.getByRole('dialog').filter({ hasText: '放弃未保存的修改？' }).getByRole('button', { name: '放弃修改' }).click()
    await settingsNav(page).waitFor({ state: 'detached' })
    await heading(page).filter({ hasText: /\S/u }).first().waitFor({ state: 'visible' })
    measured.underneath = await heading(page).first().textContent()
    await context.shoot('settings-kickback-slow-open-left')
    return measured
  } },

  'settings-kickback-spine-instant': { model: false, setup: seedStageSample, run: async context => {
    await context.reload()
    const page = context.page
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const button = [...document.querySelectorAll('nav[aria-label="创作流程"] button')].find(candidate => candidate.textContent.trim() === '设置')
        if (!button) return
        observer.disconnect()
        button.click()
      })
      observer.observe(document.body, { subtree: true, childList: true })
    })
    await clickOpen(page)
    await settingsNav(page).waitFor({ state: 'visible' })
    await landed(page)
    await context.shoot('settings-kickback-spine-instant')
    const measured = { settingsOpen: await settingsNav(page).isVisible(), heading: await heading(page).textContent() }
    assert.deepEqual(measured, { settingsOpen: true, heading: 'AI 模型' })
    return measured
  } },

  'settings-kickback-opening-locked': { model: false, setup: seedStageSample, run: async context => {
    await context.reload()
    const { app, page } = context
    await holdOpen(app)
    await clickOpen(page)
    await waitOpenHeld(app, page)
    await stage.root(page).getByRole('banner').getByRole('button', { name: '设置', exact: true }).click()
    await settingsNav(page).getByRole('button', { name: '网络代理', exact: true }).click()
    const proxySwitchDisabled = await disabled(stage.root(page).getByRole('switch', { name: '启用代理' }))
    await settingsNav(page).getByRole('button', { name: '提示词模板', exact: true }).click()
    await openingNotice(page).waitFor({ state: 'visible' })
    await context.shoot('settings-opening-locked')
    const during = { proxySwitchDisabled, templateDisabled: await disabled(firstTemplate(page)) }
    await releaseOpen(app)
    await openingNotice(page).waitFor({ state: 'detached', timeout: 10_000 })
    await firstTemplate(page).click()
    await guidance(page).waitFor({ state: 'visible' })
    await context.shoot('settings-opening-unlocked')
    const measured = { during, after: {
      settingsOpen: await settingsNav(page).isVisible(),
      heading: await heading(page).textContent(),
      guidanceDisabled: await disabled(guidance(page)),
      spine: await stage.spine(page).isVisible(),
    } }
    assert.deepEqual(measured, {
      during: { proxySwitchDisabled: false, templateDisabled: true },
      after: { settingsOpen: true, heading: '提示词模板', guidanceDisabled: false, spine: true },
    })
    return measured
  } },

  'settings-open-confirm-unsaved': { model: false, setup: seedStageSample, run: async context => {
    await context.reload()
    const page = context.page
    await stage.root(page).getByRole('banner').getByRole('button', { name: '设置', exact: true }).click()
    await settingsNav(page).getByRole('button', { name: '提示词模板', exact: true }).click()
    await firstTemplate(page).click()
    await guidance(page).fill(DRAFT)
    const openFromPalette = async () => {
      await page.keyboard.press('ControlOrMeta+K')
      await stage.paletteInput(page).fill(STAGE_SAMPLE.name)
      await stage.palette(page).getByRole('option', { name: `打开《${STAGE_SAMPLE.name}》` }).click()
      await discardDialog(page).waitFor({ state: 'visible' })
    }
    await openFromPalette()
    await context.shoot('settings-open-confirm')
    await discardDialog(page).getByRole('button', { name: '继续编辑' }).click()
    await discardDialog(page).waitFor({ state: 'detached' })
    const stayed = {
      settingsOpen: await settingsNav(page).isVisible(),
      draft: await guidance(page).inputValue(),
      spine: await stage.spine(page).isVisible(),
    }
    await openFromPalette()
    await discardDialog(page).getByRole('button', { name: '放弃修改' }).click()
    await stage.spine(page).waitFor({ state: 'visible', timeout: 10_000 })
    await landed(page)
    await context.shoot('settings-open-confirm-discarded')
    const measured = { stayed, discarded: { settingsOpen: await settingsNav(page).isVisible(), spine: await stage.spine(page).isVisible() } }
    assert.deepEqual(measured, {
      stayed: { settingsOpen: true, draft: DRAFT, spine: false },
      discarded: { settingsOpen: false, spine: true },
    })
    return measured
  } },
}
