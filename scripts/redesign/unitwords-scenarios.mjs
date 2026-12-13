import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { countUnits } from './stage-sample.mjs'

const BOOK = 'Harbor Bell'
const CORE = {
  coreOutline: 'A surveyor follows her father’s lost map to a lighthouse whose fog bell rings early every night.',
  premise: 'The fog bell of a retired lighthouse rings a quarter hour early, and the drift matches a shipwreck thirty years ago.',
  worldbuilding: 'The old harbor keeps time by tides, beacons and the fog bell; its archives are bound by tide season.',
  synopsis: 'Lin reaches the harbor, traces the tide tables to the wreck list, and decides whether to ring the bell before the storm.',
}
const PROSE = 'The fog bell rang a quarter hour early again. Lin climbed the lighthouse stairs with her father’s torn map and counted the tides until the harbor went quiet.'

export const UNITWORDS_SCENARIOS = {
  'unitwords-chapter-ja': { model: false, run: async ({ app, page, roots, invoke, reload, shoot }) => {
    const created = await invoke(page, 'project:create', { parentGrantId: (await chooseProjectDirectoryGrant(app, page, roots.projects)).grantId,
      name: BOOK, genre: 'Mystery', targetAudience: 'Adults', writingLanguage: 'en-US' }, randomUUID(), null)
    assert.equal(created.success, true, created.error)
    const opened = await invoke(page, 'project:open', created.projectPath, randomUUID(), null)
    assert.equal(opened.success, true, opened.error)
    const path = created.projectPath
    const session = { projectId: created.projectId, projectPath: path, leaseId: opened.project.sessionLease }
    assert.equal((await invoke(page, 'db:project-core-update', { totalChapters: 3, wordsPerChapter: 1200, ...CORE }, path, session)).success, true)
    assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: 1, title: 'The Early Bell', role: 'setup', purpose: 'Lin reaches the harbor',
      keyEvents: 'Lin hears the bell ring early', characters: [] }, path, session)).success, true)
    const units = countUnits(PROSE)
    const draft = await invoke(page, 'db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: PROSE, wordCount: units }, path, session)
    assert.equal(draft.success, true, draft.failure?.code)
    await reload()
    await stage.openFromLibrary(page, BOOK)
    await chapterView.open(page, 1)
    await chapterView.prose(page).getByText('The fog bell rang').waitFor({ state: 'visible' })

    await stage.openSettings(page)
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption('ja-JP')
    await page.waitForFunction(() => document.documentElement.lang === 'ja-JP')
    await stage.root(page).getByRole('button', { name: '作品に戻る', exact: true }).click()
    await chapterView.view(page).waitFor({ state: 'visible' })
    const version = chapterView.view(page).locator('.stage-ch-version').first()
    await version.waitFor({ state: 'visible' })
    const measured = { units, version: (await version.innerText()).trim() }
    assert.ok(measured.version.endsWith(`${units}語`), `章节页字数用「語」：${measured.version}`)
    assert.ok(!/characters|words|字/.test(measured.version), `章节页字数不混用其他单位：${measured.version}`)
    await page.waitForTimeout(400)
    await shoot('chapter-ja')
    return measured
  } },
}
