import assert from 'node:assert/strict'

import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { EMPTY_BOOK, inferenceReply, manuscript, seedEmptyBook } from './import-infer-scenarios.mjs'

const BLUEPRINT_BATCH = /本批必须且只能完整返回以下 chapterNumber：([\d、]+)。/u

export const AC979_SCENARIOS = {
  'ac979-executor-reason-en': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    fake.replyReview(inferenceReply)
    fake.stopAtLength(prompt => BLUEPRINT_BATCH.test(prompt))
    assert.equal((await context.invoke(page, 'config:set', { locale: 'en-US' })).success, true)
    await context.reload()
    await stage.openFromLibraryEn(page, EMPTY_BOOK)
    const file = manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']])
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, file)
    await stage.root(page).getByRole('banner').getByRole('button', { name: `“${EMPTY_BOOK}” menu` }).click()
    await page.getByRole('menuitem', { name: 'Novel breakdown & imitation…', exact: true }).click()
    await page.getByRole('dialog', { name: 'Novel analysis and style study' }).getByTestId('import-purpose-author').click()
    const imported = page.getByRole('dialog', { name: 'Import author manuscript' })
    await imported.getByTestId('import-source-choose').click()
    await imported.getByTestId('author-import-confirmation-summary').waitFor({ state: 'visible' })
    await imported.getByRole('button', { name: /^Confirm import \(3 chapters\)$/u, disabled: false }).click()
    await imported.waitFor({ state: 'hidden' })
    await runSheet.waitUntilOpen(page)
    const failedStep = runSheet.sheet(page).locator('.run-step[data-status="failed"] .run-step-row').first()
    await failedStep.waitFor({ state: 'visible', timeout: 120_000 })
    await runSheet.tab(page, 'Diagnostics').click()
    const logLine = runSheet.sheet(page).locator('.run-log-line').filter({ hasText: 'Blueprint inference did not finish' }).first()
    await logLine.scrollIntoViewIfNeeded()
    const diagnostic = (await logLine.innerText()).trim()
    await page.waitForTimeout(400)
    await shoot('ac979-executor-reason-en')
    assert.match(diagnostic, /Blueprint inference did not finish: A single item exceeded the model's output limit\. Raise Max output tokens in the model's Advanced settings or switch to a model with a larger output limit, then try again\./u, diagnostic)
    assert.doesNotMatch(diagnostic, /structured|target items/iu, '诊断里的原因不露内部用词')
    return { diagnostic }
  } },
}
