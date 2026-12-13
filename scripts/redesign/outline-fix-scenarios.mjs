import assert from 'node:assert/strict'

import * as arch from './pages/architecture.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { seedArch } from './arch-scenarios.mjs'
import { runsStarted, seedBook, untilRunEnds } from './real-scenarios.mjs'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const note = n => `> 本大纲已覆盖至第 ${n} 章（全书 24 章），其余章节将在后续批次继续生成。`
const entry = (n, who) => `## 第${n}章：${who}${n}\n${who}写的第${n}章，林岚追查第${n}条线索。`
const chapters = (who, ...numbers) => numbers.map(n => entry(n, who)).join('\n\n')
const outline = (...parts) => ['# 情节大纲', ...parts].join('\n\n')
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
const chapterAt = (synopsis, n) => synopsis.match(new RegExp(`^## 第${n}章[：:][\\s\\S]*?(?=\\n\\n(?:## |> )|(?![\\s\\S]))`, 'mu'))?.[0]

async function readSynopsis({ app, page, invoke }) {
  const session = await app.evaluate(() => globalThis.__driveOpened)
  assert.ok(session?.leaseId, '记下了界面打开作品的会话')
  return (await invoke(page, 'db:project-core-get', session.projectPath, session)).synopsis
}

export async function generateRange(context, button, from, to, before) {
  const { page } = context
  await arch.section(page, 'synopsis').getByRole('button', { name: button }).click()
  await arch.dialog(page).waitFor({ state: 'visible' })
  await arch.setRange(page, from, to)
  await arch.startGenerate(page)
  const opened = await runSheet.tab(page, '进行中').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)
  if (opened) await runSheet.waitForRunDone(page, 120_000)
  for (let attempt = 0; attempt < 240; attempt++) {
    const synopsis = await readSynopsis(context)
    if (synopsis !== before) return synopsis
    await pause(500)
  }
  throw new Error('大纲没有写回')
}

const SPLIT_BATCH = outline(chapters('AI', 1, 2, 3), note(3), chapters('作者', 4, 5))
const EDITED_NOTE = outline(chapters('AI', 1, 2, 3), '> 本大纲已覆盖至第 3 章（全书 24 章）。', chapters('作者', 4, 5))
const FULL_WITH_OLD_NOTE = outline(chapters('AI', 1, 2, 3), note(3), chapters('作者', ...range(4, 24)))
const FULL_WITH_BARE_CHAPTER = outline(chapters('AI', 1, 2, 3), note(3), chapters('作者', ...range(4, 9)), '## 第10章：作者10', chapters('作者', ...range(11, 24)))
const UNRESUMABLE_HINT = '点「选章节范围生成…」，从最后一章起选，就能接着写（最后一章会重写）。章号有缺、重复或顺序不对时先在大纲里改好，有章只有标题时先补上内容。'

const unresumableNotice = synopsis => ({ model: false, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis } }), run: async ({ page }) => {
  await arch.waitReady(page)
  await arch.badge(page, 'synopsis').filter({ hasText: '不完整' }).waitFor({ timeout: 30_000 })
  await page.getByText('大纲里的分批说明和正文对不上，续写用不了。').waitFor({ state: 'visible' })
  const hint = page.getByText(UNRESUMABLE_HINT)
  await hint.waitFor({ state: 'visible' })
  assert.equal(await page.getByText('删掉以「>」开头的说明行', { exact: false }).count(), 0, '不再要求删说明行')
  return { hint: await hint.innerText() }
} })

export const OUTLINE_FIX_SCENARIOS = {
  'outline-1151-rewrite': { model: true, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: SPLIT_BATCH } }), run: async context => {
    const { page } = context
    await arch.waitReady(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 30_000 })
    const synopsis = await generateRange(context, '续写第 6 章起', 3, 3, SPLIT_BATCH)
    assert.equal(synopsis.split('\n').filter(line => line.startsWith('> 本大纲已覆盖至')).join('\n'), note(5), '重写第 3 章后只剩文末第 5 章的说明')
    assert.ok(synopsis.endsWith(`\n\n${note(5)}`), '说明在文末')
    assert.ok(synopsis.includes(chapters('作者', 4, 5)), '作者手写章逐字保留')
    assert.ok(chapterAt(synopsis, 3) && chapterAt(synopsis, 3) !== entry(3, 'AI'), '第 3 章换成了新生成的内容')
    for (const n of [1, 2]) assert.equal(chapterAt(synopsis, n), entry(n, 'AI'), `第 ${n} 章没有被改动`)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 30_000 })
    await arch.section(page, 'synopsis').getByRole('button', { name: '续写第 6 章起' }).waitFor({ state: 'visible' })
    return { badge: await arch.badge(page, 'synopsis').innerText() }
  } },

  'outline-1171-prefix': { model: true, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: SPLIT_BATCH } }), run: async context => {
    const { page, fake } = context
    await arch.waitReady(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 30_000 })
    const before = fake.chats.length
    const synopsis = await generateRange(context, '续写第 6 章起', 4, 4, SPLIT_BATCH)
    const prompts = fake.chats.slice(before).filter(chat => chat.kind === 'outline-chapter')
      .map(chat => chat.messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n'))
    assert.equal(prompts.length, 1, '第 4 章一次就写成')
    const prefix = prompts[0].match(/【已接受大纲前缀】\n([\s\S]*?)\n【已接受大纲前缀结束】/u)?.[1]
    assert.equal(prefix, chapters('AI', 1, 2, 3), '发给模型的前缀到第 3 章正文为止，不带程序说明')
    assert.ok(synopsis.includes(`${entry(3, 'AI')}\n\n${note(3)}\n\n## 第4章：`), '写回仍把说明留在第 3 章后')
    assert.equal(chapterAt(synopsis, 5), entry(5, '作者'), '第 5 章没有被改动')
    return { prefixEnd: prefix.slice(-20) }
  } },

  'real-1171-rewrite-after-note': { real: true, setup: context => seedBook(context, { core: { synopsis: SPLIT_BATCH, totalChapters: 24 } }), run: async context => {
    const { page } = context
    await arch.open(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 30_000 })
    const before = await runsStarted(page)
    await arch.section(page, 'synopsis').getByRole('button', { name: '续写第 6 章起' }).click()
    await arch.dialog(page).waitFor({ state: 'visible' })
    await arch.setRange(page, 4, 4)
    await arch.startGenerate(page)
    await untilRunEnds(page, before, '生成情节大纲')
    await runSheet.openFromPalette(page)
    assert.equal(await runSheet.sheet(page).getByText('第 4 章两次都没写成完整的单章大纲', { exact: false }).count(), 0, '第 4 章两次都被拒，停在重试用尽')
    const synopsis = await readSynopsis(context)
    assert.ok(chapterAt(synopsis, 4) && chapterAt(synopsis, 4) !== entry(4, '作者'), '第 4 章换成了新生成的内容')
    assert.equal(chapterAt(synopsis, 5), entry(5, '作者'), '第 5 章没有被改动')
    return { chapter4: chapterAt(synopsis, 4) }
  } },

  'outline-1154-full': { model: false, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: FULL_WITH_OLD_NOTE } }), run: async ({ page }) => {
    await arch.waitReady(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '已确认' }).waitFor({ timeout: 30_000 })
    assert.equal(await arch.section(page, 'synopsis').getByText('续写用不了').count(), 0, '写满后不提示续写用不了')
    return { badge: await arch.badge(page, 'synopsis').innerText() }
  } },

  'outline-1149-notice': unresumableNotice(EDITED_NOTE),

  'outline-bare-chapter-notice': unresumableNotice(FULL_WITH_BARE_CHAPTER),

  'outline-1149-hint': { model: true, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: EDITED_NOTE } }), run: async context => {
    const { page } = context
    await arch.waitReady(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '不完整' }).waitFor({ timeout: 30_000 })
    const synopsis = await generateRange(context, '选章节范围生成…', 5, 6, EDITED_NOTE)
    assert.ok(synopsis.includes('> 本大纲已覆盖至第 3 章（全书 24 章）。'), '作者没删说明行')
    assert.ok(chapterAt(synopsis, 5) && chapterAt(synopsis, 5) !== entry(5, '作者'), '第 5 章换成了新生成的内容')
    assert.ok(chapterAt(synopsis, 6), '新生成了第 6 章')
    assert.equal(chapterAt(synopsis, 4), entry(4, '作者'), '第 4 章没有被改动')
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 6 / 24 章' }).waitFor({ timeout: 30_000 })
    return { badge: await arch.badge(page, 'synopsis').innerText() }
  } },
}
