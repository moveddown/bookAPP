import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { FIXTURE_PROSE } from './fake-model.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const CHAPTER = 5
const PLAN = { title: '父亲的旧信', type: '伏笔', targetStartChapter: 3, targetEndChapter: CHAPTER, authorIntent: '第五章林岚读到父亲的旧信。' }
const COMPLETE = '本章目标已逐项检查；覆盖完整不代表全部完成。'
const INCOMPLETE = '本章目标检查不完整，尚有待核实项。'

const seed = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  const imported = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [3, 4].map(number => {
    const content = STAGE_SAMPLE.drafts[number].text
    return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
  }) }, path, session)
  assert.equal(imported.success, true, imported.failure?.code)
  const current = await invoke(page, 'db:blueprint-get', CHAPTER, path, session)
  assert.ok(current, `示例作品有第 ${CHAPTER} 章蓝图`)
  assert.equal((await invoke(page, 'db:blueprint-upsert', { ...current, keyEvents: '' }, path, session)).success, true)
  const created = await invoke(page, 'db:narrative-thread-plan-create', PLAN, path, session)
  assert.equal(created.success, true, JSON.stringify(created.failure))
} })

const threadGoalId = prompt => {
  const ids = [...new Set(prompt.match(/ch5:thread:\d+/gu) ?? [])]
  assert.equal(ids.length, 1, `审稿提示词里只有一条线索目标（实际 ${ids.join('、')}）`)
  return ids[0]
}

const reviewThreadOnly = (name, judge, expected) => async ({ page, fake, shoot }) => {
  const goalIds = []
  fake.replyReview(prompt => {
    if (!prompt.includes('goalReviews') || prompt.includes('【已确认纳入本次修稿的审稿项】')) return null
    const id = threadGoalId(prompt)
    goalIds.push(id)
    return JSON.stringify({ summary: '本章只核对线索。', items: [{ category: '文风', severity: 'pass', description: '语气统一。' }], goalReviews: [judge(id)] })
  })
  await chapterView.open(page, CHAPTER)
  await chapterView.view(page).getByRole('button', { name: '写作此章', exact: true }).click()
  await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 90_000 })
  await chapterView.review(page)
  const sheet = chapterView.reviewSheet(page)
  await sheet.locator('.stage-ch-sheet-note').first().waitFor({ state: 'visible', timeout: 60_000 })
  const passed = sheet.locator('summary').filter({ hasText: /^检查通过/u })
  if (await passed.count()) await passed.click()
  const thread = sheet.locator('.stage-ch-issue-body').filter({ hasText: `线索「${PLAN.title}」` })
  await thread.first().waitFor({ state: 'visible', timeout: 10_000 })
  const notes = (await sheet.locator('.stage-ch-sheet-note').allInnerTexts()).map(note => note.trim())
  const sheetText = await sheet.innerText()
  assert.equal(goalIds.length, 1, '审稿请求带上了冻结的线索目标')
  assert.ok(notes.includes(expected), `覆盖提示应为「${expected}」（实际 ${notes.join(' | ')}）`)
  assert.ok(!sheetText.includes('未配置'), '只配线索的章不再提示未配置目标')
  await thread.first().scrollIntoViewIfNeeded()
  await shoot(`${name}-sheet`)
  return { notes, threadCards: await thread.count() }
}

export const THREAD_COVERAGE_SCENARIOS = {
  'thread-coverage-judged': { model: true, setup: seed, run: reviewThreadOnly('thread-coverage-judged', id => ({
    id, status: 'advanced', description: '林岚对照父亲的地图，推进了旧信这条线。', evidence: [{ quote: '她把父亲留下的地图摊在膝头' }],
  }), COMPLETE) },
  'thread-coverage-invalid': { model: true, setup: seed, run: reviewThreadOnly('thread-coverage-invalid', id => ({
    id, status: 'resolved', description: '说回收了却没有引文。', evidence: [],
  }), INCOMPLETE) },
}
