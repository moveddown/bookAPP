import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const GOALS = [
  { text: '林岚在灯塔里找到新的线索', quote: '守塔人的屋子在灯塔背风的一侧' },
  { text: '林岚问出守塔人见过父亲', quote: '你父亲也问过钟的事' },
]

const seed = context => seedStageSample(context, { beforeReload: async ({ page, invoke, path, session }) => {
  const saved = await invoke(page, 'db:blueprint-upsert', { chapterNumber: 4, title: stageChapterTitle(4), role: '发展',
    purpose: '推进灯塔与沉船的线索', keyEvents: GOALS.map(goal => goal.text).join('\n'), characters: [] }, path, session)
  assert.equal(saved.success, true, saved.failure?.code)
} })

const idle = page => stage.root(page).locator('.stage-capsule:not([data-tone="ok"])').waitFor({ state: 'detached', timeout: 90_000 })

function replyReviewAndRecheck(fake, { unmet, resolved, items }) {
  const review = JSON.stringify({ summary: '本章目标还没落地。', items, goalReviews: GOALS.map(({ text, quote }, index) => ({
    id: `ch4:keyEvents:${index + 1}`, status: index < unmet ? 'unmet' : 'completed', description: text, evidence: [{ quote }] })) })
  fake.replyReview(prompt => {
    const anchors = prompt.split('【需复核的原始证据锚点】')[1]
    if (!anchors) return prompt.includes('goalReviews') && !prompt.includes('【已确认纳入本次修稿的审稿项】') ? review : null
    const findings = JSON.parse(anchors.slice(anchors.indexOf('['), anchors.indexOf(']\n\n') + 1))
    return JSON.stringify({ summary: '复验已核对。', items: findings.map(({ findingId, targetId }) => ({ findingId, targetId,
      resolved: resolved.includes(targetId), evidenceQuote: '又核对了一遍潮位表', reason: '已对照合并后的正文。' })) })
  })
}

async function reviseMergeAndRecheck(page) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await chapterView.open(page, 4)
  await chapterView.review(page)
  await idle(page)
  for (const note of await chapterView.reviewSheet(page).getByRole('checkbox').all()) await note.setChecked(true)
  await chapterView.reviseButton(page).click()
  await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
  await idle(page)
  await chapterView.merge(page).getByRole('button', { name: '全部用修稿' }).click()
  await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
  await chapterView.hint(page).filter({ hasText: /^复验完成/ }).waitFor({ state: 'visible', timeout: 90_000 })
  await idle(page)
}

const readHint = page => chapterView.hint(page).evaluate(hint => {
  const line = hint.getBoundingClientRect()
  const button = hint.parentElement.querySelector('.pi-btn--primary').getBoundingClientRect()
  return { text: hint.textContent, sameRow: line.top > button.top && line.bottom < button.bottom }
})

export const RECHECK_HINT_SCENARIOS = {
  'recheck-hint-unknown': { model: true, setup: seed, run: async context => {
    const { page, invoke, reload, fake, shoot } = context
    replyReviewAndRecheck(fake, { unmet: 1, resolved: ['ch4:keyEvents:1'], items: [
      { category: '措辞', severity: 'pass', description: '语言自然。' },
    ] })
    await reviseMergeAndRecheck(page)
    const zh = await readHint(page)
    await shoot('recheck-hint-unknown-zh')
    await chapterView.more(page, '审稿报告')
    const statuses = await chapterView.reviewSheet(page).getByText(/^复验：/).allInnerTexts()

    assert.equal((await invoke(page, 'config:set', { locale: 'en-US' })).success, true)
    await reload()
    await stage.openFromLibraryEn(page, STAGE_SAMPLE.name)
    await page.getByRole('navigation', { name: 'Writing flow' }).getByRole('button', { name: /^4\D/ }).click()
    await chapterView.hint(page).filter({ hasText: /^Recheck: / }).waitFor({ state: 'visible', timeout: 30_000 })
    const en = await readHint(page)
    await shoot('recheck-hint-unknown-en')
    const measured = { zh, statuses, en }
    assert.deepEqual(measured, {
      zh: { text: '复验完成：1 项待核实', sameRow: true },
      statuses: ['复验：待核实'],
      en: { text: 'Recheck: 1 unknown', sameRow: true },
    }, JSON.stringify(measured))
    return measured
  } },

  'recheck-hint-mixed': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    replyReviewAndRecheck(fake, { unmet: 2, resolved: ['ch4:keyEvents:1'], items: [
      { category: '连续性', severity: 'warning', description: '核对钟声提前一刻与潮位的关系。', quote: '他给林岚倒了一杯很淡的茶' },
    ] })
    await reviseMergeAndRecheck(page)
    const zh = await readHint(page)
    await shoot('recheck-hint-mixed')
    await chapterView.more(page, '审稿报告')
    const statuses = (await chapterView.reviewSheet(page).getByText(/^复验：/).allInnerTexts()).sort()
    await shoot('recheck-hint-mixed-sheet')
    const measured = { zh, statuses }
    assert.deepEqual(measured, {
      zh: { text: '复验完成：1 项未解决，1 项待核实，1 项未验证', sameRow: true },
      statuses: ['复验：待核实', '复验：未解决', '复验：未验证'].sort(),
    }, JSON.stringify(measured))
    return measured
  } },
}
