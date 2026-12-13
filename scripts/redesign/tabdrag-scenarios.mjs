import assert from 'node:assert/strict'

import { moveTabKey } from './keys.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const names = page => stage.tabList(page).getByRole('tab').allInnerTexts()

const strip = page => stage.tabList(page).evaluate(element => {
  const bounds = element.getBoundingClientRect()
  const tabs = [...element.children].map(tab => {
    const rect = tab.getBoundingClientRect()
    return { name: tab.textContent, left: rect.left, right: rect.right, shown: Math.round(rect.left - bounds.left + element.scrollLeft - tab.offsetLeft) }
  })
  const windowDragAreas = [...document.querySelectorAll('*')].filter(node => {
    if (getComputedStyle(node).getPropertyValue('-webkit-app-region') !== 'drag') return false
    const rect = node.getBoundingClientRect()
    return rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right
  }).map(node => node.className)
  return { tabs, windowDragAreas }
})

export const TABDRAG_SCENARIOS = {
  'tabdrag-reorder': { model: false, setup: seedStageSample, run: async ({ page, shoot }) => {
    await stage.stageButton(page, '设定').click()
    await blueprint.open(page)
    for (const chapter of [1, 2, 4]) await stage.openChapter(page, chapter)
    const before = await names(page)
    assert.ok(before.length >= 6, `标签不够拖：${before}`)
    assert.deepEqual((await strip(page)).windowDragAreas, [], '标签条上盖着拖窗口的区域')
    await shoot('tabdrag-before')

    const from = before.indexOf('设定')
    const to = from + 2
    assert.ok(from >= 0 && to + 1 < before.length, `「设定」右边不足三个标签：${before}`)
    const start = await stage.tab(page, '设定').boundingBox()
    const end = await stage.tabList(page).getByRole('tab').nth(to).boundingBox()
    const at = { x: start.x + start.width / 2, y: start.y + start.height / 2 }
    const drop = end.x + end.width / 2
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(drop, at.y, { steps: 12 })
    await page.waitForTimeout(300)
    const during = await strip(page)
    assert.deepEqual(await names(page), before, '松手前就改了顺序')
    assert.equal(await stage.tab(page, '设定').getAttribute('aria-selected'), 'true', '被拖的标签没有激活')
    assert.ok(Math.abs(during.tabs[from].shown - (drop - at.x)) < 2, `被拖的标签没有跟着指针：指针走了 ${drop - at.x}，标签走了 ${during.tabs[from].shown}`)
    assert.ok(during.tabs[from + 1].shown < 0 && during.tabs[to].shown < 0, `越过的标签没有让位：${JSON.stringify(during.tabs)}`)
    await shoot('tabdrag-during')

    await page.mouse.up()
    await page.waitForTimeout(300)
    const expected = before.filter(name => name !== '设定')
    expected.splice(to, 0, '设定')
    const after = await names(page)
    assert.deepEqual(after, expected, '松手后的顺序')
    const landed = await strip(page)
    assert.ok(landed.tabs.every(tab => Math.abs(tab.shown) < 1), `松手后没有归位：${JSON.stringify(landed.tabs)}`)
    await shoot('tabdrag-after')

    await stage.root(page).getByRole('button', { name: '标签操作', exact: true }).click()
    const items = await page.getByRole('menuitem').allInnerTexts()
    assert.deepEqual(items.slice(0, after.length).map(item => item.replace('（当前）', '')), after, '标签菜单没有按新顺序')
    await page.keyboard.press('Escape')

    const focused = []
    await stage.tab(page, '设定').focus()
    for (const direction of ['right', 'left']) {
      await page.keyboard.press(moveTabKey(direction))
      focused.push({ order: await names(page), focus: await page.evaluate(() => document.activeElement?.textContent) })
    }
    const shifted = after.filter(name => name !== '设定')
    shifted.splice(to + 1, 0, '设定')
    assert.deepEqual(focused, [{ order: shifted, focus: '设定' }, { order: after, focus: '设定' }], '键盘移一位再移回来，焦点留在标签上')
    return { before, during: during.tabs, after, items, focused }
  }, after: async ({ page }) => {
    await page.mouse.up()
  } },
}
