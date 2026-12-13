import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { contrastFailures, seedStageSample } from './scenarios.mjs'

const CHAPTER = 5
const PEOPLE = ['林岚', '守塔人']
const BRIDGE = {
  startState: '林岚刚从北堤回来，口袋里揣着半张潮汐表',
  endState: '林岚在灯塔下和守塔人对上暗号，决定夜里上塔',
  mustAvoid: '不要揭示守塔人的真实身份；雾钟本章不响',
  povCharacter: '林岚',
}
const PREVIOUS_END = '守塔人终于开口，答应带林岚去看三十年前的值班日志'
const CONTRAST = [
  ['.stage-bp-bridge > summary', 4.5], ['.stage-bp-bridge > summary em', 3], ['.stage-bp-bridge > summary small', 3],
  ['.stage-bp-bridge .stage-bp-field > label', 4.5], ['.stage-bp-bridge .stage-bp-field > label em', 3], ['.stage-bp-pov', 4.5],
]

const card = page => page.getByRole('region', { name: `第 ${CHAPTER} 章蓝图` })
const group = page => card(page).locator('.stage-bp-bridge')
const mark = (page, chapterNumber) => blueprint.planItem(page, chapterNumber).getByRole('img', { name: '已写前后衔接' })
const carry = page => card(page).getByRole('button', { name: `沿用第 ${CHAPTER - 1} 章的终点` })

const seed = chapters => context => seedStageSample(context, { beforeReload: async ({ page, invoke, path, session }) => {
  for (const [chapterNumber, fields] of chapters) {
    const current = await invoke(page, 'db:blueprint-get', chapterNumber, path, session)
    assert.ok(current, `示例作品有第 ${chapterNumber} 章蓝图`)
    assert.equal((await invoke(page, 'db:blueprint-upsert', { ...current, characters: PEOPLE, ...fields }, path, session)).success, true)
  }
} })

async function showGroup(page) {
  await blueprint.open(page)
  await blueprint.planItem(page, CHAPTER).click()
  await card(page).waitFor({ state: 'visible' })
  await group(page).evaluate(node => node.scrollIntoView({ block: 'start' }))
}

const isOpen = page => group(page).evaluate(node => node.open)
const values = page => group(page).evaluate(node => [...node.querySelectorAll('textarea, select')].map(control => control.value))

export const E05_SCENARIOS = {
  'e05-bridge-empty': { model: false, setup: seed([[CHAPTER, {}]]), run: async ({ page }) => {
    await showGroup(page)
    assert.equal(await isOpen(page), false, '四项都没填时折叠组收起')
    assert.equal(await mark(page, CHAPTER).count(), 0, '没填的章在列表里没有衔接图标')
    assert.match(await group(page).locator('summary').innerText(), /^前后衔接与视角\s*可选\s*写清从哪接、写到哪、哪些别写，AI 写这一章时会照做$/u)
    assert.deepEqual(await contrastFailures(page, CONTRAST.slice(0, 3)), [], '折叠组标题对比度不足')
  } },

  'e05-bridge-filled': { model: false, setup: seed([[CHAPTER, BRIDGE]]), run: async ({ page }) => {
    await showGroup(page)
    assert.equal(await isOpen(page), true, '填过的章打开时折叠组展开')
    assert.deepEqual(await values(page), [BRIDGE.startState, BRIDGE.endState, BRIDGE.mustAvoid, BRIDGE.povCharacter])
    assert.deepEqual(await group(page).locator('select option').allTextContents(), ['不指定（沿用全书视角）', ...PEOPLE])
    assert.equal(await mark(page, CHAPTER).count(), 1, '填过的章在列表里有衔接图标')
    assert.equal(await carry(page).count(), 0, '本章起点已写时不出现沿用按钮')
    assert.deepEqual(await contrastFailures(page, CONTRAST), [], '折叠组文字对比度不足')
  } },

  'e05-bridge-carry': { model: false, setup: seed([[CHAPTER - 1, { endState: PREVIOUS_END }], [CHAPTER, {}]]), run: async ({ page }) => {
    await showGroup(page)
    await group(page).locator('summary').click()
    await carry(page).waitFor({ state: 'visible' })
    assert.equal(await mark(page, CHAPTER - 1).count(), 1, '上一章写了终点，列表有衔接图标')
    assert.deepEqual(await contrastFailures(page, [...CONTRAST, ['.stage-bp-carry', 4.5]]), [], '沿用按钮对比度不足')
  } },

  'e05-bridge-carry-saves': { model: false, setup: seed([[CHAPTER - 1, { endState: PREVIOUS_END }], [CHAPTER, {}]]), run: async ({ page }) => {
    await showGroup(page)
    await group(page).locator('summary').click()
    await carry(page).click()
    assert.equal(await card(page).getByRole('textbox', { name: /^本章起点/ }).inputValue(), PREVIOUS_END)
    await card(page).getByRole('combobox', { name: /^视角人物/ }).selectOption('守塔人')
    await page.keyboard.press('ControlOrMeta+s')
    await stage.saveStatus(page).getByText('已保存').waitFor({ state: 'visible' })
    await blueprint.pageMenu(page, '重新加载蓝图')
    await blueprint.planItem(page, CHAPTER - 1).click()
    await blueprint.planItem(page, CHAPTER).click()
    await group(page).evaluate(node => node.scrollIntoView({ block: 'start' }))
    assert.equal(await isOpen(page), true, '重新加载后已填的章仍展开')
    assert.deepEqual(await values(page), [PREVIOUS_END, '', '', '守塔人'], '保存并重新加载后值还在')
  } },

  'e05-review-avoid': { model: true, setup: seed([[4, { mustAvoid: '守塔人本章不请林岚喝茶\n雾钟本章不响' }]]), run: async ({ page, fake, shoot }) => {
    fake.replyReview(prompt => prompt.includes('goalReviews') && !prompt.includes('【已确认纳入本次修稿的审稿项】') ? JSON.stringify({ summary: '有一条不要写的内容写进了正文。', items: [
      { category: '文风', severity: 'pass', description: '语气统一。' },
    ], goalReviews: [
      { id: 'ch4:keyEvents:1', status: 'unmet', description: '林岚还没有在灯塔里找到新的线索。', evidence: [{ quote: '守塔人的屋子在灯塔背风的一侧' }] },
      { id: 'ch4:avoid:1', status: 'unmet', description: '守塔人给林岚倒了茶。', evidence: [{ quote: '他给林岚倒了一杯很淡的茶' }] },
      { id: 'ch4:avoid:2', status: 'completed', description: '雾钟没有响。', evidence: [] },
    ] }) : null)
    await chapterView.open(page, 4)
    await chapterView.review(page)
    const sheet = chapterView.reviewSheet(page)
    const written = sheet.getByRole('checkbox', { name: /写了不该写的：守塔人本章不请林岚喝茶/u })
    await written.waitFor({ state: 'visible', timeout: 60_000 })
    const tags = await sheet.locator('.stage-ch-issue-tag').allTextContents()
    assert.deepEqual(tags.filter(tag => tag.endsWith('本章不要写')), ['严重问题 · 本章不要写', '检查通过 · 本章不要写'], `写了的一条判严重问题，没写的一条判通过（实际 ${tags.join('、')}）`)
    assert.equal(await written.isChecked(), false, '目标项和其他目标项一样默认不勾')
    await written.scrollIntoViewIfNeeded()
    await shoot('e05-review-avoid-sheet')
    await written.check()
    await chapterView.reviseButton(page).click()
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    const revision = fake.chats.find(chat => chat.kind === 'revision')
    assert.ok(revision, '假模型收到了修稿请求')
    assert.ok(JSON.stringify(revision.messages).includes('写了不该写的：守塔人本章不请林岚喝茶'), '不要写的未达成项进入了修稿输入')
    return { tags }
  } },
}
