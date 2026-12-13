import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { EMPTY_BOOK, inferenceReply, seedEmptyBook } from './import-infer-scenarios.mjs'

const Database = createRequire(import.meta.url)('better-sqlite3')
const settle = page => page.waitForTimeout(400)

const NEW_BOOK = '雾港续导'
const LAST_BATCH = '本批必须且只能完整返回以下 chapterNumber：6。'
const AUTHOR_PURPOSE = '作者改写：沈默先去码头'
const dbFile = roots => path.join(roots.projects, NEW_BOOK, '.ai-novel', 'project.db')

function withBook(roots, read, options = { readonly: true }) {
  const db = new Database(dbFile(roots), { ...options, fileMustExist: true, timeout: 10_000 })
  try { return read(db) } finally { db.close() }
}

const latestRun = db => db.prepare('SELECT id, stage, status, last_error, execution_epoch FROM import_runs ORDER BY rowid DESC LIMIT 1').get()

async function untilRunStatus(roots, statuses, after) {
  for (const deadline = Date.now() + 3 * 60_000; ; await new Promise(resolve => setTimeout(resolve, 500))) {
    let run
    try { run = withBook(roots, latestRun) } catch { run = undefined }
    if (run && statuses.includes(run.status) && run.execution_epoch > (after?.execution_epoch ?? -1)) return run
    assert.ok(Date.now() < deadline, `3 分钟内导入没有到 ${statuses.join('/')}：${JSON.stringify(run)}`)
  }
}

async function deleteCommittedBlueprintThenContinue(context) {
  const { app, page, roots, fake, shoot } = context
  let lastBatchBroken = true
  fake.replyReview(prompt => (prompt.includes(LAST_BATCH) && lastBatchBroken ? '{"blueprints":' : inferenceReply(prompt)))
  const file = path.join(roots.temp, 'reference-six-chapters.txt')
  fs.writeFileSync(file, Array.from({ length: 6 }, (_, index) => `第${index + 1}章 雨夜${index + 1}\n沈默在第${index + 1}个雨夜里翻开旧案卷宗。\n`).join('\n'))
  await app.evaluate(({ dialog }, picks) => {
    dialog.showOpenDialog = async (first, second) => ({
      canceled: false,
      filePaths: [(second ?? first)?.properties?.includes('openDirectory') ? picks.folder : picks.file],
    })
  }, { folder: roots.projects, file })

  await stage.openWorkMenuItem(page, EMPTY_BOOK, '小说拆解与仿写…')
  let dialog = page.getByRole('dialog', { name: '小说拆解与仿写' })
  await dialog.getByPlaceholder('拆解后创建的新项目名称').fill(NEW_BOOK)
  await dialog.getByPlaceholder('选择项目保存目录').locator('xpath=following-sibling::button').click()
  await dialog.getByTestId('import-source-choose').click()
  await dialog.getByRole('button', { name: '导入当前项目（6 章）', disabled: false }).click()
  await dialog.waitFor({ state: 'hidden' })
  const failed = await untilRunStatus(roots, ['failed'])
  assert.equal(failed.stage, 'blueprints', `失败停在蓝图反推：${JSON.stringify(failed)}`)
  const committed = withBook(roots, db => db.prepare('SELECT chapter_number, title FROM blueprints ORDER BY chapter_number').all())
  assert.deepEqual(committed.map(row => row.chapter_number), [1, 2, 3, 4, 5], '第一批 5 章已提交，第 6 章没有')

  withBook(roots, db => {
    db.prepare('DELETE FROM blueprints WHERE chapter_number = 3').run()
    db.prepare('UPDATE blueprints SET purpose = ? WHERE chapter_number = 2').run(AUTHOR_PURPOSE)
  }, {})
  lastBatchBroken = false

  await stage.openWorkMenuItem(page, NEW_BOOK, '小说拆解与仿写…')
  dialog = page.getByRole('dialog', { name: '小说拆解与仿写' })
  await dialog.getByTestId('import-target-current').click()
  const resume = dialog.getByRole('button', { name: '继续导入', disabled: false })
  await resume.waitFor({ state: 'visible' })
  await resume.click()
  await dialog.waitFor({ state: 'hidden' })
  const done = await untilRunStatus(roots, ['completed', 'failed'], failed)
  assert.equal(done.status, 'completed', `续导入完成，不报收据损坏：${JSON.stringify(done)}`)
  await runSheet.waitUntilOpen(page)
  await runSheet.lastRun(page).filter({ hasText: '小说拆解与仿写' }).getByText(/已完成|Complete/).waitFor({ state: 'visible' })
  await settle(page)
  await shoot('i958-delete-blueprint-continue-done')

  const blueprints = withBook(roots, db => db.prepare('SELECT chapter_number, title, purpose FROM blueprints ORDER BY chapter_number').all())
  assert.deepEqual(blueprints.map(row => row.chapter_number), [1, 2, 3, 4, 5, 6], '6 章都有蓝图')
  assert.equal(blueprints[1].purpose, AUTHOR_PURPOSE, '作者改过的第 2 章逐字不变')
  assert.equal(blueprints[2].title, '反推第3章', '被删的第 3 章按导入结果补回')
  assert.equal(blueprints[5].title, '反推第6章', '没提交过的第 6 章照常反推')
  return { failedRun: failed, finishedRun: done, blueprints: blueprints.map(row => [row.chapter_number, row.title]) }
}

export const I958_SCENARIOS = {
  'i958-delete-blueprint-continue': { model: true, setup: seedEmptyBook, run: deleteCommittedBlueprintThenContinue },
}
