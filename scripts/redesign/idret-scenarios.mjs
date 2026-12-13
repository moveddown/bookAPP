import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const FILE = 'assistant_writing_identity.zh-CN.json'
const SAVED = { key: 'assistant_writing_identity', writingLanguage: 'zh-CN', name: 'AI 写作助手身份', description: '作者存过的助手身份',
  systemRole: '你是作者自己调过的写作助手。', taskGuidance: '作者存过的指导：保留旧港设定。', content: '{{mode_instruction}}',
  variables: { mode_instruction: '当前助手工作模式说明' } }

const row = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}\\s`) })

export const IDRET_SCENARIOS = {
  'idret-identity-hidden': { model: false, setup: async context => {
    context.pageErrors = []
    context.page.on('pageerror', error => context.pageErrors.push(String(error)))
    await seedStageSample(context, { beforeReload: async ({ path }) => {
      context.savedFiles = [join(context.roots.canonical, 'prompts', FILE), join(path, '.ai-novel', 'prompts', FILE)]
      for (const file of context.savedFiles) {
        fs.mkdirSync(join(file, '..'), { recursive: true })
        fs.writeFileSync(file, JSON.stringify(SAVED, null, 2))
      }
      context.savedBefore = context.savedFiles.map(file => fs.readFileSync(file, 'utf8'))
    } })
  }, run: async ({ page, shoot }) => {
    await stage.openSettings(page)
    await page.getByRole('button', { name: '提示词模板' }).click()
    await row(page, '故事前提').waitFor({ state: 'visible' })
    await shoot('idret-identity-hidden')
    assert.equal(await row(page, 'AI 写作助手身份').count(), 0, '提示词模板里不再列出 AI 写作助手身份')
    return { identityRows: await row(page, 'AI 写作助手身份').count(), premiseRows: await row(page, '故事前提').count() }
  }, after: async context => {
    await context.page.getByRole('button', { name: '返回作品' }).click()
    assert.deepEqual(context.pageErrors, [], '有旧的助手身份文件时打开作品和设置页不报错')
    assert.deepEqual(context.savedFiles.map(file => fs.readFileSync(file, 'utf8')), context.savedBefore, '作者存过的助手身份文件原样留在磁盘上')
  } },
}
