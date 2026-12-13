import assert from 'node:assert/strict'

import * as arch from './pages/architecture.mjs'
import { seedArch } from './arch-scenarios.mjs'
import { generateRange } from './outline-fix-scenarios.mjs'

const note = n => `> 本大纲已覆盖至第 ${n} 章（全书 24 章），其余章节将在后续批次继续生成。`
const chapters = (...numbers) => numbers.map(n => `## 第${n}章：AI${n}\nAI写的第${n}章，林岚追查第${n}条线索。`).join('\n\n')
const RENAMED = `# 我的大纲\n\n${chapters(1, 2, 3)}\n\n${note(3)}`
const BARE_LAST = `# 情节大纲\n\n${chapters(1, 2, 3)}\n\n${note(3)}\n\n## 第4章：作者4\n作者写的第4章。\n\n## 第5章：作者5`
const SPLITS_ENTRY = '这个范围会切开已有的章节条目，或大纲里的分批说明和正文对不上。请换起止章；说明对不上时，补齐缺的章，有章只有标题时先补上内容，再从最后一章起选。'

export const TITLE_1159_SCENARIOS = {
  'outline-1159-title': { model: true, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: RENAMED } }), run: async context => {
    const { page } = context
    await arch.waitReady(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 3 / 24 章' }).waitFor({ timeout: 30_000 })
    const first = await generateRange(context, '续写第 4 章起', 4, 4, RENAMED)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 4 / 24 章' }).waitFor({ timeout: 30_000 })
    const second = await generateRange(context, '续写第 5 章起', 5, 5, first)
    assert.ok(second.startsWith(`# 我的大纲\n\n${chapters(1, 2, 3)}\n\n## 第4章`), '续写两批后作者的标题与前三章逐字保留')
    assert.ok(!second.includes('# 情节大纲'), '没有补上标准标题')
    assert.ok(second.endsWith(`\n\n${note(5)}`), '文末是第 5 章的说明')
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 30_000 })
    await arch.section(page, 'synopsis').getByRole('button', { name: '续写第 6 章起' }).waitFor({ state: 'visible' })
    return { badge: await arch.badge(page, 'synopsis').innerText(), head: second.split('\n')[0] }
  } },

  'outline-1159-bare-hint': { model: false, setup: seedArch({ clear: ['synopsis'], totalChapters: 24, core: { synopsis: BARE_LAST } }), run: async ({ page }) => {
    await arch.waitReady(page)
    await arch.section(page, 'synopsis').getByRole('button', { name: '选章节范围生成…' }).click()
    await arch.dialog(page).waitFor({ state: 'visible' })
    await arch.setRange(page, 6, 6)
    const alert = arch.dialog(page).getByRole('alert')
    await alert.filter({ hasText: SPLITS_ENTRY }).waitFor({ state: 'visible' })
    return { alert: await alert.innerText() }
  } },
}
