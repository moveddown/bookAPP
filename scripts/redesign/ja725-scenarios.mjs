import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import * as bookshelf from './pages/bookshelf.mjs'
import * as stage from './pages/stage.mjs'

const settle = page => page.waitForTimeout(400)
const BOOK = '雾岛'

export const JA725_SCENARIOS = {
  'ja725-interface-language': { model: false, run: async context => {
    const { app, roots, invoke, shoot } = context
    let { page } = context
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, roots.projects)
    await bookshelf.createProject(page, BOOK)
    await stage.spine(page).waitFor({ state: 'visible' })
    await stage.backToLibrary(page, BOOK)

    await stage.openSettings(page)
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption('ja-JP')
    const select = page.getByLabel('表示言語')
    await select.waitFor({ state: 'visible' })
    await stage.root(page).getByRole('heading', { level: 1, name: '外観', exact: true }).waitFor({ state: 'visible' })
    const observed = {
      lang: await page.evaluate(() => document.documentElement.lang),
      selected: await select.evaluate(element => element.selectedOptions[0]?.textContent),
      saved: (await invoke(page, 'config:get')).locale,
    }
    await settle(page)
    await shoot('settings-ja')
    await page.keyboard.press('Escape')
    await page.getByRole('navigation', { name: '設定グループ' }).waitFor({ state: 'detached' })

    assert.equal((await invoke(page, 'config:set', { locale: 'zh-CN' })).success, true)
    await context.restart()
    page = context.page
    fs.rmSync(path.join(roots.projects, BOOK), { recursive: true, force: true })
    assert.equal((await invoke(page, 'config:set', { locale: 'ja-JP' })).success, true)
    await context.reload()
    await page.getByRole('list', { name: '最近の作品' }).waitFor({ state: 'visible' })
    observed.langAfterReload = await page.evaluate(() => document.documentElement.lang)
    await stage.openFromLibraryJa(page, BOOK)
    const alert = page.getByRole('alertdialog')
    await alert.waitFor({ state: 'visible' })
    observed.missing = await alert.innerText()
    await settle(page)
    await shoot('project-missing-ja')
    await alert.getByRole('button', { name: 'OK', exact: true }).click()
    await alert.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')

    await stage.root(page).getByRole('banner').getByRole('button', { name: '設定', exact: true }).click()
    await page.getByRole('navigation', { name: '設定グループ' }).getByRole('button', { name: '外観', exact: true }).click()
    await page.getByLabel('表示言語').selectOption('zh-CN')
    await stage.root(page).getByRole('heading', { level: 1, name: '外观', exact: true }).waitFor({ state: 'visible' })
    observed.back = {
      lang: await page.evaluate(() => document.documentElement.lang),
      saved: (await invoke(page, 'config:get')).locale,
    }
    await settle(page)
    await shoot('settings-zh')

    assert.deepEqual(
      { lang: observed.lang, selected: observed.selected, saved: observed.saved, langAfterReload: observed.langAfterReload },
      { lang: 'ja-JP', selected: '日本語', saved: 'ja-JP', langAfterReload: 'ja-JP' },
    )
    assert.match(observed.missing, /プロジェクトフォルダーが見つかりません/u, '已登记错误码按日文目录说明')
    assert.doesNotMatch(observed.missing, /[A-Z]{3,}_[A-Z]/u, '报错不露错误码')
    assert.deepEqual(observed.back, { lang: 'zh-CN', saved: 'zh-CN' })
    return observed
  } },
}
