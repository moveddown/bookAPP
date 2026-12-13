import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const LEGACY_OVERRIDE = {
  key: 'consistency_check',
  name: '一致性审稿（作者改过）',
  description: '升级前存下的旧覆盖',
  content: '【旧覆盖标记 F2PW】请逐条核对本章与设定、前文是否矛盾，列出问题与改法。',
  variables: {},
}

export const F2PW_SCENARIOS = {
  'f2pw-legacy-prompt-immediate-review': { model: true, run: async context => {
    let dir
    await seedStageSample(context, { open: false, beforeReload: async ({ path }) => {
      dir = join(path, '.ai-novel', 'prompts')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'consistency_check.json'), JSON.stringify(LEGACY_OVERRIDE))
    } })
    const { page, fake } = context
    const before = fake.requests.length
    const chatsBefore = fake.chats.length
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await stage.chapterButton(page, 4).click()
    await chapterView.view(page).getByRole('button', { name: 'AI 审稿', exact: true }).click()
    const damaged = page.getByText(/读不出来或格式不对/u).first()
    await chapterView.reviewSheet(page).or(damaged).first().waitFor({ state: 'visible', timeout: 90_000 })
    const rejected = await damaged.isVisible() ? await damaged.innerText() : null
    await context.shoot('f2pw-legacy-prompt-immediate-review')
    assert.equal(rejected, null, '打开后立刻审稿，合法的旧覆盖不被当成坏文件')
    await chapterView.reviewSheet(page).waitFor({ state: 'visible' })
    const files = await readdir(dir)
    const legacyBackups = await readdir(join(dir, '.legacy'))
    const localized = JSON.parse(await readFile(join(dir, 'consistency_check.zh-CN.json'), 'utf8'))
    assert.deepEqual(localized, { ...LEGACY_OVERRIDE, writingLanguage: 'zh-CN' }, '旧覆盖规整成带语言后缀的文件，内容不变')
    assert.ok(legacyBackups.includes('consistency_check.json.bak'), '旧文件备份进 .legacy')
    assert.ok(!files.includes('consistency_check.json'), '旧文件改名进 .legacy，原位不留空文件')
    assert.deepEqual(JSON.parse(await readFile(join(dir, '.legacy', 'consistency_check.json.bak'), 'utf8')), LEGACY_OVERRIDE, '备份是旧文件原文')
    assert.ok(fake.requests.length > before, '审稿请求发到了模型')
    const sent = fake.chats.slice(chatsBefore).some(chat => JSON.stringify(chat.messages).includes('【旧覆盖标记 F2PW】'))
    assert.ok(sent, '审稿请求用的是作者的旧覆盖内容')
    return { files, legacyBackups, modelRequests: fake.requests.length - before }
  } },
}
