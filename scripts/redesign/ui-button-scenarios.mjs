import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

export const UI_BUTTON_SCENARIOS = {
  'ui-button-pages': { model: false, setup: seedStageSample, run: async ({ page, shoot }) => {
    await stage.openSettings(page)
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」` }).click()
    await shoot('ui-button-model-form')
    await stage.root(page).getByRole('button', { name: '取消', exact: true }).click()
    for (const [name, slug] of [['提示词模板', 'prompts'], ['写作 Skills', 'skills'], ['项目备份', 'backups']]) {
      await stage.showSettingsPage(page, name)
      await shoot(`ui-button-${slug}`)
    }
    await stage.settingsNav(page).getByRole('button', { name: '返回作品' }).click()
    await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '小说拆解与仿写…')
    await page.getByRole('dialog', { name: '小说拆解与仿写' }).getByTestId('import-purpose-reference').waitFor({ state: 'visible' })
    await shoot('ui-button-import-dialog')
  } },
}
