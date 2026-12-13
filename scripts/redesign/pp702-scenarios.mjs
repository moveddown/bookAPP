import assert from 'node:assert/strict'

import { characterStateReply, finalizeChapter } from './f491-scenarios.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import { seedStageSample } from './scenarios.mjs'
import { trackOpenedSession } from './opened-session.mjs'

const STORED = {
  chapter_notes: "Error invoking remote method 'project-session:invoke': Error: GENERATION_KNOWLEDGE_BUSY",
  character_cards: 'KNOWLEDGE_BASE_NATIVE_UNAVAILABLE',
}

export const PP702_SCENARIOS = {
  'pp702-unlisted-step-error': { model: true, setup: async context => {
    await trackOpenedSession(context.app)
    await seedStageSample(context)
  }, run: async context => {
    const { app, page, invoke, shoot } = context
    context.fake.replyCharacterState(characterStateReply)
    await finalizeChapter(page, 3)
    const session = await app.evaluate(() => globalThis.__driveOpened)
    const call = (channel, ...args) => invoke(page, channel, ...args, context.samplePath, session)
    const run = await call('db:post-process-get-latest-run', 'chapter_finalize', '3')
    assert.ok(run?.id, '第 3 章有后处理记录')
    for (const [stepKey, error] of Object.entries(STORED)) {
      const marked = await call('db:post-process-mark-step-failed', run.id, stepKey, error)
      assert.equal(marked.success, true, marked.failure?.code)
    }
    await chapterView.open(page, 4)
    await chapterView.open(page, 3)
    const failed = chapterView.postProcess(page).locator('li[data-state="failed"]')
    await failed.nth(1).waitFor({ state: 'visible', timeout: 60_000 })
    const rows = await failed.evaluateAll(items => items.map(item => ({
      label: item.querySelector('b')?.textContent, detail: item.querySelector('.stage-ch-post-detail')?.textContent ?? '',
    })))
    await chapterView.postProcess(page).scrollIntoViewIfNeeded()
    await shoot('pp702-unlisted-step-error')
    assert.deepEqual(rows.map(row => [row.label, row.detail]), [
      ['章节剧情要点', '知识库正在更新，请稍后再生成。'],
      ['角色状态更新', '知识库不可用：Windows 原生组件加载失败。请重新安装或下载完整发布包。'],
    ], '两步各显示报错目录的说明')
    for (const row of rows) assert.doesNotMatch(row.detail, /[A-Z]+_[A-Z_]+|Error invoking/u, `${row.label}：失败说明不是原始错误码`)
    return { rows }
  } },
}
