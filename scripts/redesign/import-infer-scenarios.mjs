import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import * as architecture from './pages/architecture.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'
import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import { trackOpenedSession } from './opened-session.mjs'

export const EMPTY_BOOK = '雨城'
const settle = page => page.waitForTimeout(400)

const INFERRED = Object.freeze({
  novelConfig: {
    genre: '民国悬疑', subGenre: '本格推理', targetAudience: '成年读者', plotStructure: 'three_act', narrativePOV: 'third_limited',
    coreOutline: '前巡捕沈默在雨夜重查一桩旧案，发现当年的证人都在说谎。',
    worldSetting: '民国上海，租界与华界隔着一条河，巡捕房只管河的这一边。',
    goldenFinger: '沈默过目不忘，能复述十年前的卷宗。',
    protagonistProfile: '沈默，前巡捕，冷静而固执。',
    globalGuidance: '对白克制，线索先于解释出现。',
  },
  architectureFiles: {
    premise: '一桩十年前结案的命案在雨夜重新被人提起。',
    worldbuilding: '租界巡捕房与华界警署互不相让，案卷分存两处。',
    synopsis: '沈默从一封匿名信出发，先回到当年的茶馆，向掌柜顾三打听那一夜进出的客人；再翻出巡捕房封存的卷宗，' +
      '逐一对照三位证人的口供，发现他们说的时间彼此错开了一刻钟。周探长出面阻拦，沈默只好绕到华界警署借阅另一半案卷，' +
      '在雨夜的河边拼出当年的路线，最后找到真正的凶手，也明白了自己当年为什么被调离。',
  },
  characterCards: [['沈默', 'protagonist', '前巡捕'], ['顾三', 'supporting', '茶馆掌柜'], ['周探长', 'antagonist', '租界巡捕房探长']].map(([name, role, background]) => ({
    name, role, gender: '男', age: 40,
    appearance: '瘦高', personality: '冷静', background, abilities: '记性好',
    motivation: '查明真相', relationships: [], arc: '与过去和解', notes: '由导入原稿反推',
    currentState: { location: '上海', powerLevel: '普通', physicalState: '正常', mentalState: '警觉', keyItems: '匿名信', recentEvents: '收到匿名信', updatedAtChapter: 1 },
  })),
})
const extraCard = (name, role, background) => ({ ...INFERRED.characterCards[1], name, role, background })
const INFERRED_DANGLING = {
  ...INFERRED,
  characterCards: [
    { ...INFERRED.characterCards[0], relationships: [{ target: '顾三', relation: '旧识' }, { target: '林探', relation: '昔日搭档' }] },
    { ...INFERRED.characterCards[1], relationships: [{ target: '林探', relation: '常客' }] },
    { ...INFERRED.characterCards[2], relationships: [{ target: '白先生', relation: '暗中收钱' }] },
    extraCard('阿秀', 'minor', '茶馆伙计'), extraCard('陈医生', 'minor', '法医'), extraCard('老吴', 'minor', '报馆记者'), extraCard('杜太太', 'minor', '证人'),
  ],
}
const ENDPOINT_RECOVERY = '【导入推演受限补卡校正】'

function danglingInferenceReply(prompt) {
  if (prompt.includes(ENDPOINT_RECOVERY)) {
    return JSON.stringify({ characterCards: [extraCard('林探', 'supporting', '前巡捕搭档')] })
  }
  if (prompt.includes('逆向推演出这部小说的完整设定体系')) return JSON.stringify(INFERRED_DANGLING)
  return inferenceReply(prompt)
}

const INFERRED_STYLE = '短句为主，雨声与灯影反复出现，叙述贴近沈默。'
const BLUEPRINT_BATCH = /本批必须且只能完整返回以下 chapterNumber：([\d、]+)。/u

export function inferenceReply(prompt) {
  if (prompt.includes('逆向推演出这部小说的完整设定体系')) return JSON.stringify(INFERRED)
  if (prompt.includes('【风格档案】与【仿写指南】')) return INFERRED_STYLE
  const batch = BLUEPRINT_BATCH.exec(prompt)
  if (!batch) return null
  return JSON.stringify({ blueprints: batch[1].split('、').map(Number).map(chapterNumber => ({
    chapterNumber, title: `反推第${chapterNumber}章`, role: '发展', purpose: '沈默推进旧案调查',
    keyEvents: `第${chapterNumber}章：沈默找到一位证人的破绽`, characters: ['沈默'], relationships: [],
    suspenseHook: '雨夜里又有人敲门',
  })) })
}

export function manuscript(roots, chapters) {
  const file = path.join(roots.temp, 'my-manuscript.txt')
  fs.writeFileSync(file, chapters.map(([number, title]) => (
    `第${number}章 ${title}\n沈默在雨夜里把旧案卷宗摊在桌上，一页一页对照证人的口供。窗外的电车铃响过三遍，他终于在第${number}份口供里找到一个说不通的时间。\n`
  )).join('\n'))
  return file
}

export async function seedEmptyBook(context) {
  const { app, page, roots, invoke, reload } = context
  const created = await invoke(page, 'project:create', { parentGrantId: (await chooseProjectDirectoryGrant(app, page, roots.projects)).grantId,
    name: EMPTY_BOOK, genre: '', targetAudience: '', writingLanguage: 'zh-CN' }, randomUUID(), null)
  assert.equal(created.success, true, created.error)
  assert.equal((await invoke(page, 'llm:save-model', FAKE_MODEL)).success, true)
  assert.equal((await invoke(page, 'llm:set-default-model', FAKE_MODEL.id)).success, true)
  await trackOpenedSession(app)
  await reload()
  await stage.openFromLibrary(page, EMPTY_BOOK)
}

export async function openAuthorImport(app, page, bookName, file) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
  }, file)
  await stage.root(page).getByRole('banner').getByRole('button', { name: `《${bookName}》作品菜单` }).click()
  await page.getByRole('menuitem', { name: '小说拆解与仿写…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '小说拆解与仿写' })
  await dialog.getByTestId('import-purpose-author').click()
  const imported = page.getByRole('dialog', { name: '导入作者原稿' })
  await imported.getByTestId('import-source-choose').click()
  await imported.getByTestId('author-import-confirmation-summary').waitFor({ state: 'visible' })
  await imported.getByTestId('author-import-workload').waitFor({ state: 'visible' })
  return imported
}

export async function confirmAndWait(page, dialog, chapterCount) {
  assert.equal(await dialog.getByRole('checkbox', { name: /同时反推设定、架构、角色和蓝图/u }).isChecked(), true, '反推默认勾选')
  await dialog.getByRole('button', { name: `确认导入（${chapterCount} 章）`, disabled: false }).click()
  await dialog.waitFor({ state: 'hidden' })
  await runSheet.waitUntilOpen(page)
  await runSheet.waitForRunDone(page, 120_000)
}

export async function readBook({ app, page, invoke }) {
  const session = await app.evaluate(() => globalThis.__driveOpened)
  assert.ok(session?.leaseId, '记下了界面打开作品的会话')
  return {
    core: await invoke(page, 'db:project-core-get', session.projectPath, session),
    blueprints: await invoke(page, 'db:blueprint-get-all', session.projectPath, session),
  }
}

async function assertImportedCastTitle(page, count = 3) {
  const banner = page.getByRole('region', { name: '待处理的角色建议' })
  await banner.waitFor({ state: 'visible' })
  assert.deepEqual(await banner.locator('[data-kind="decision"] .cast-suggestion-text').allInnerTexts(), [`从导入原稿反推的角色（${count} 位）`], '导入角色决策写来源与人数')
  assert.equal((await banner.innerText()).includes('novel-import-global'), false, '不露操作号')
}

async function shootStagePage(page, shoot, name, stageName) {
  await stage.stageButton(page, stageName).click()
  await settle(page)
  await shoot(name)
}

export const IMPORT_INFER_SCENARIOS = {
  'import-progress': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    const workload = dialog.getByTestId('author-import-workload')
    await workload.getByText(/^已开反推/u).waitFor({ state: 'visible' })
    await dialog.getByText('同时反推设定、架构、角色和蓝图', { exact: true }).click()
    assert.equal(await dialog.getByRole('checkbox', { name: /同时反推设定、架构、角色和蓝图/u }).isChecked(), false)
    const workText = await workload.innerText()
    assert.match(workText, /新增 3 章通常需 6 次 AI 请求/u)
    assert.doesNotMatch(workText, /已开反推/u, '取消反推后工作量不再写反推那一行')
    await workload.scrollIntoViewIfNeeded()
    await shoot('import-progress-workload')
    fake.gate.hold()
    try {
      await dialog.getByRole('button', { name: '确认导入（3 章）', disabled: false }).click()
      await dialog.waitFor({ state: 'hidden' })
      await runSheet.waitUntilOpen(page)
      const activity = runSheet.sheet(page).getByRole('status').filter({ hasText: /^第 \d+ 章 · /u })
      await activity.filter({ hasText: /第 1 章.*章节剧情要点/u }).waitFor({ state: 'visible' })
      const notesText = await activity.innerText()
      await shoot('import-progress-notes')
      fake.replyReview(() => { fake.gate.hold(); return null })
      fake.gate.release()
      await activity.filter({ hasText: /第 1 章.*角色状态更新/u }).waitFor({ state: 'visible' })
      const cardsText = await activity.innerText()
      await shoot('import-progress-cards')
      fake.replyReview(null)
      fake.gate.release()
      await runSheet.waitForRunDone(page, 120_000)
      assert.equal(await activity.count(), 0)
      assert.equal(fake.chats.length, 6, '3 章各执行一次章节要点和角色状态请求')
      return { workText, notesText, cardsText, completed: true, chatRequests: fake.chats.length }
    } finally {
      fake.replyReview(null)
      fake.gate.release()
    }
  } },
  'import-infer-empty': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    fake.replyReview(inferenceReply)
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    await settle(page)
    await shoot('import-infer-dialog')
    await confirmAndWait(page, dialog, 3)
    await settle(page)
    await shoot('import-infer-empty-run')

    const { core, blueprints } = await readBook(context)
    assert.equal(core.genre, INFERRED.novelConfig.genre, '空的类型被反推值补上')
    assert.equal(core.premise, INFERRED.architectureFiles.premise, '空的故事前提被补上')
    assert.equal(core.writingStyle, INFERRED_STYLE, '空的文风被补上')
    assert.deepEqual(blueprints.map(item => item.title), ['反推第1章', '反推第2章', '反推第3章'], '每个导入章都有蓝图')
    assert.equal(core.wordsPerChapter, 56, '按原稿正文算出的每章字数应为 56')
    assert.equal(await runSheet.sheet(page).getByRole('region', { name: '反推建议' }).count(), 0, '空项目没有要作者取舍的建议')

    await shootStagePage(page, shoot, 'import-infer-empty-setup', '设定')
    await shootStagePage(page, shoot, 'import-infer-empty-architecture', '架构')
    await page.getByRole('button', { name: '打开角色名单' }).click()
    await settle(page)
    await assertImportedCastTitle(page)
    await shoot('import-infer-empty-characters')
    await blueprint.open(page)
    await blueprint.planItem(page, 2).click()
    await settle(page)
    return { core: { genre: core.genre, premise: core.premise, writingStyle: core.writingStyle }, blueprints: blueprints.map(item => item.title) }
  } },

  'import-infer-dangling': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    fake.replyReview(danglingInferenceReply)
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    await confirmAndWait(page, dialog, 3)
    const recoveries = fake.chats.map(chat => chat.messages.map(message => message.content).join('\n')).filter(prompt => prompt.includes(ENDPOINT_RECOVERY))
    assert.equal(recoveries.length, 1, '两位缺卡的人一批补完')
    assert.match(recoveries[0], /name 照抄：\[\{"name":"林探"\},\{"name":"白先生"\}\]/u, `已有 7 张卡也照样补两位，不再受 8 张卡限制：${/name 照抄：.*/u.exec(recoveries[0])?.[0]}`)
    await runSheet.tab(page, '诊断').click()
    const missingLine = runSheet.sheet(page).locator('.run-log-line').filter({ hasText: '位人物没有补出角色卡' })
    assert.match(await missingLine.innerText(), /1 位人物没有补出角色卡：白先生。.*「新建角色」或「粘贴 \/ 导入角色卡」/u, '日志写明谁还没卡、在哪补')
    const logLine = runSheet.sheet(page).locator('.run-log-line').filter({ hasText: '已丢弃 1 条关系' })
    await logLine.scrollIntoViewIfNeeded()
    const diagnostic = await logLine.innerText()
    assert.match(diagnostic, /周探长→白先生（暗中收钱）/u, '日志写明丢了哪条关系')
    assert.match(diagnostic, /「角色名单」手动补上/u, '日志给出接下来能做的事')
    await settle(page)
    await shoot('import-infer-dangling-log')

    const { blueprints } = await readBook(context)
    assert.deepEqual(blueprints.map(item => item.title), ['反推第1章', '反推第2章', '反推第3章'], '导入完成，每章都有蓝图')
    await stage.stageButton(page, '架构').click()
    await page.getByRole('button', { name: '打开角色名单' }).click()
    await settle(page)
    await assertImportedCastTitle(page, 8)
    await shoot('import-infer-dangling-characters')
    return { diagnostic }
  } },

  'import-infer-two-cast': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    const twoCast = { ...INFERRED, characterCards: INFERRED.characterCards.slice(0, 2) }
    fake.replyReview(prompt => prompt.includes('逆向推演出这部小说的完整设定体系') ? JSON.stringify(twoCast) : inferenceReply(prompt))
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    await confirmAndWait(page, dialog, 3)
    const { core, blueprints } = await readBook(context)
    assert.equal(core.genre, INFERRED.novelConfig.genre, '只有两位主要人物也照常写入反推的设定')
    assert.deepEqual(blueprints.map(item => item.title), ['反推第1章', '反推第2章', '反推第3章'], '反推走完蓝图')
    await stage.stageButton(page, '架构').click()
    await page.getByRole('button', { name: '打开角色名单' }).click()
    await settle(page)
    await assertImportedCastTitle(page, 2)
    await shoot('import-infer-two-cast-characters')
    return { genre: core.genre, blueprints: blueprints.map(item => item.title) }
  } },

  'import-infer-invalid-continue': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    let broken = true
    const noProtagonist = { ...INFERRED, characterCards: INFERRED.characterCards.map(card => ({ ...card, role: 'supporting' })) }
    fake.replyReview(prompt => prompt.includes('逆向推演出这部小说的完整设定体系') && broken ? JSON.stringify(noProtagonist) : inferenceReply(prompt))
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    await dialog.getByRole('button', { name: '确认导入（3 章）', disabled: false }).click()
    await dialog.waitFor({ state: 'hidden' })
    await runSheet.waitUntilOpen(page)
    const failedStep = runSheet.sheet(page).locator('.run-step[data-status="failed"] .run-step-row').first()
    await failedStep.waitFor({ state: 'visible', timeout: 120_000 })
    if (await failedStep.getAttribute('aria-expanded') !== 'true') await failedStep.click()
    const stepError = await runSheet.sheet(page).locator('.run-step[data-status="failed"] .run-step-error').first().innerText()
    await settle(page)
    await shoot('import-infer-invalid-card')
    assert.match(stepError, /原稿正文已保存，AI 反推的结果不合要求，没有写入。在导入对话框里点「继续导入」重新反推，或在设定页和蓝图页手动补齐。/u, stepError)
    assert.doesNotMatch(stepError, /code=|path=|field=/u, '运行卡片不露诊断')
    await runSheet.tab(page, '诊断').click()
    const logLine = runSheet.sheet(page).locator('.run-log-line').filter({ hasText: 'AI 推演结果没通过校验' }).first()
    const diagnostic = await logLine.innerText()
    assert.match(diagnostic, /code=missing_item path=characterCards\.protagonist/u, '诊断留在日志里')
    await logLine.scrollIntoViewIfNeeded()
    await settle(page)
    await shoot('import-infer-invalid-diagnostics')

    broken = false
    await stage.openWorkMenuItem(page, EMPTY_BOOK, '小说拆解与仿写…')
    const resumeDialog = page.getByRole('dialog', { name: '导入作者原稿' })
    const resume = resumeDialog.getByRole('button', { name: '继续导入', disabled: false })
    await resume.waitFor({ state: 'visible' })
    await settle(page)
    await shoot('import-infer-invalid-resume-dialog')
    await resume.click()
    await resumeDialog.waitFor({ state: 'hidden' })
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page, 120_000)
    const { core, blueprints } = await readBook(context)
    assert.equal(core.genre, INFERRED.novelConfig.genre, '继续导入重新反推并写入设定')
    assert.deepEqual(blueprints.map(item => item.title), ['反推第1章', '反推第2章', '反推第3章'], '继续导入走完蓝图')
    const globalRequests = fake.chats.filter(chat => chat.messages.some(message => message.content.includes('逆向推演出这部小说的完整设定体系'))).length
    assert.equal(globalRequests, 2, '继续导入重新请求了一次反推，没有重放被拒的结果')
    await settle(page)
    await shoot('import-infer-invalid-continued')
    return { stepError, diagnostic, globalRequests }
  } },

  'import-infer-blueprint-invalid': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    let broken = true
    const blueprintRequests = () => fake.chats.filter(chat => chat.messages.some(message => BLUEPRINT_BATCH.test(message.content))).map(chat => BLUEPRINT_BATCH.exec(chat.messages.at(-1).content)?.[1])
    fake.replyReview(prompt => broken && BLUEPRINT_BATCH.exec(prompt)?.[1].startsWith('6') ? JSON.stringify({ blueprints: [] }) : inferenceReply(prompt))
    const chapters = [[1, '匿名信'], [2, '茶馆'], [3, '河对岸'], [4, '卷宗'], [5, '口供'], [6, '雨夜'], [7, '真凶']]
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, chapters))
    await dialog.getByRole('button', { name: '确认导入（7 章）', disabled: false }).click()
    await dialog.waitFor({ state: 'hidden' })
    await runSheet.waitUntilOpen(page)
    const failedStep = runSheet.sheet(page).locator('.run-step[data-status="failed"] .run-step-row').first()
    await failedStep.waitFor({ state: 'visible', timeout: 120_000 })
    if (await failedStep.getAttribute('aria-expanded') !== 'true') await failedStep.click()
    const stepError = await runSheet.sheet(page).locator('.run-step[data-status="failed"] .run-step-error').first().innerText()
    await settle(page)
    await shoot('import-infer-blueprint-invalid-card')
    assert.match(stepError, /原稿正文和已反推的内容都已保存，剩下章节的蓝图这次没能反推出来。在导入对话框里点「继续导入」接着反推，或在蓝图页手动补齐。/u, stepError)
    assert.doesNotMatch(stepError, /蓝图推演失败|格式不对|目标项/u, '运行卡片不露机制句')
    const failed = await readBook(context)
    assert.equal(failed.core.genre, INFERRED.novelConfig.genre, '失败前反推的设定已保存')
    assert.deepEqual(failed.blueprints.map(item => item.chapterNumber), [1, 2, 3, 4, 5], '失败前提交的蓝图已保存，失败的一批没有写入')
    await runSheet.tab(page, '诊断').click()
    const logLine = runSheet.sheet(page).locator('.run-log-line').filter({ hasText: '蓝图推演没完成' }).first()
    const diagnostic = await logLine.innerText()
    await logLine.scrollIntoViewIfNeeded()
    await settle(page)
    await shoot('import-infer-blueprint-invalid-diagnostics')

    broken = false
    await stage.openWorkMenuItem(page, EMPTY_BOOK, '小说拆解与仿写…')
    const resumeDialog = page.getByRole('dialog', { name: '导入作者原稿' })
    const resume = resumeDialog.getByRole('button', { name: '继续导入', disabled: false })
    await resume.waitFor({ state: 'visible' })
    const resumeText = await resumeDialog.innerText()
    assert.match(resumeText, /上次失败：原稿正文和已反推的内容都已保存，剩下章节的蓝图这次没能反推出来。/u, '重开导入对话框，存下的失败说明与运行卡片相同')
    await settle(page)
    await shoot('import-infer-blueprint-invalid-resume-dialog')
    await resume.click()
    await resumeDialog.waitFor({ state: 'hidden' })
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page, 120_000)
    const { blueprints } = await readBook(context)
    assert.deepEqual(blueprints.map(item => item.chapterNumber), [1, 2, 3, 4, 5, 6, 7], '继续导入补齐剩下章节的蓝图')
    const globalRequests = fake.chats.filter(chat => chat.messages.some(message => message.content.includes('逆向推演出这部小说的完整设定体系'))).length
    assert.equal(globalRequests, 1, '继续导入没有重新反推设定')
    assert.deepEqual(blueprintRequests(), ['1', '2', '3', '4', '5', '6', '6', '7'], '继续导入只重新请求失败的那一批')
    await settle(page)
    await shoot('import-infer-blueprint-invalid-continued')
    return { stepError, diagnostic, globalRequests, blueprintRequests: blueprintRequests() }
  } },

  'import-infer-existing': { model: true, setup: context => seedStageSample(context, {
    landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
      for (const chapterNumber of [4, 5]) {
        assert.equal((await invoke(page, 'db:blueprint-delete', chapterNumber, path, session)).success, true)
      }
      await trackOpenedSession(context.app)
    },
  }), run: async context => {
    const { app, page, roots, fake, shoot } = context
    fake.replyReview(inferenceReply)
    const before = await readBook(context)
    const dialog = await openAuthorImport(app, page, STAGE_SAMPLE.name, manuscript(roots, [[3, '雾钟'], [4, '守塔人'], [5, '潮汐表']]))
    await confirmAndWait(page, dialog, 3)
    const suggestions = runSheet.sheet(page).getByRole('region', { name: '反推建议' })
    await suggestions.waitFor({ state: 'visible' })
    await suggestions.scrollIntoViewIfNeeded()
    await settle(page)
    await shoot('import-infer-existing-suggestions')

    const card = name => suggestions.locator('.run-suggestion').filter({ has: page.locator('.run-suggestion-name', { hasText: new RegExp(`^${name}$`, 'u') }) })
    assert.equal(await card('类型').getByRole('button', { name: '展开全文' }).count(), 0, '没被截断的短值没有展开控件')
    const toggle = card('情节大纲').getByRole('button', { name: '展开全文' })
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '被截断的长值默认收起')
    await toggle.click()
    const collapse = card('情节大纲').getByRole('button', { name: '收起' })
    assert.equal(await collapse.getAttribute('aria-expanded'), 'true', '展开后按钮变成收起')
    assert.equal((await card('情节大纲').locator('dd').last().innerText()).trim(), INFERRED.architectureFiles.synopsis, '展开后能读到反推的全文')
    await card('情节大纲').scrollIntoViewIfNeeded()
    await settle(page)
    await shoot('import-infer-existing-suggestions-expanded')
    await collapse.click()

    const { core, blueprints } = await readBook(context)
    for (const field of ['genre', 'coreOutline', 'premise', 'worldbuilding', 'synopsis']) {
      assert.equal(core[field], before.core[field], `已有的 ${field} 一字不变`)
    }
    assert.equal(core.writingStyle, INFERRED_STYLE, '示例作品没有文风，空的文风被补上')
    assert.equal(core.goldenFinger, INFERRED.novelConfig.goldenFinger, '示例作品没有金手指，空字段被补上')
    const byChapter = new Map(blueprints.map(item => [item.chapterNumber, item.title]))
    assert.deepEqual([3, 4, 5, 6].map(number => byChapter.get(number)), ['雾钟', '反推第4章', '反推第5章', '第二盏灯'],
      '已有蓝图的章不变，没有的补上，原稿以外的章不动')

    const genre = suggestions.getByRole('button', { name: '采用「类型」的反推结果' })
    await genre.click()
    await genre.waitFor({ state: 'detached' })
    assert.equal((await readBook(context)).core.genre, INFERRED.novelConfig.genre, '采用后写入反推的类型')

    await architecture.open(page)
    await architecture.section(page, 'worldbuilding').getByRole('button', { name: '编辑' }).click()
    const editor = page.locator('.stage-content .cm-content')
    await editor.filter({ hasText: before.core.worldbuilding.slice(0, 12) }).waitFor({ state: 'visible' })
    await runSheet.openFromPalette(page)
    const world = suggestions.getByRole('button', { name: '采用「世界观（架构）」的反推结果' })
    await world.click()
    await world.waitFor({ state: 'detached' })
    await editor.filter({ hasText: INFERRED.architectureFiles.worldbuilding }).waitFor({ state: 'visible' })
    assert.equal(await stage.tabList(page).locator('.stage-tab[data-active][data-dirty]').count(), 0, '采用后的世界观标签不算未保存')
    await settle(page)
    await shoot('import-infer-existing-doc-adopted')

    await shootStagePage(page, shoot, 'import-infer-existing-setup', '设定')
    await stage.stageButton(page, '架构').click()
    await page.getByRole('button', { name: '打开角色名单' }).click()
    await settle(page)
    await assertImportedCastTitle(page)
    await shoot('import-infer-existing-characters')
    await blueprint.open(page)
    await blueprint.planItem(page, 4).click()
    await settle(page)
    return { blueprints: [3, 4, 5, 6].map(number => byChapter.get(number)) }
  } },
}
