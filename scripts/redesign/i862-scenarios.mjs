import assert from 'node:assert/strict'

import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { importMaterials } from './refs-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedStageSample } from './scenarios.mjs'

const MODEL_A = Object.freeze({ ...FAKE_MODEL, id: 'i862-embedding-a', name: '检索模型甲', modelName: 'embedding-a', purposes: ['embedding'] })
const MODEL_B = Object.freeze({ ...MODEL_A, id: 'i862-embedding-b', name: '检索模型乙', modelName: 'embedding-b' })

const indexRegion = page => stage.root(page).getByRole('region', { name: '当前作品的检索索引' })

async function useModel(context, model, heading) {
  const { page } = context
  await stage.root(page).getByRole('button', { name: `「${model.name}」更多操作` }).click()
  await page.getByRole('menuitem', { name: '设为默认' }).click()
  await indexRegion(page).getByRole('heading', { name: heading }).waitFor({ state: 'visible', timeout: 15_000 })
  const session = await uiSession(context.app)
  const status = await context.invoke(page, 'kb:get-vector-rebuild-status', session.projectPath, session)
  return { status, text: await indexRegion(page).innerText() }
}

export const I862_SCENARIOS = {
  'i862-index-model-switch': { model: true, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
    for (const model of [MODEL_A, MODEL_B]) assert.equal((await invoke(page, 'llm:save-model', model)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', MODEL_A.id)).success, true)
    await trackOpenedSession(context.app)
  } }), run: async context => {
    const { page, shoot } = context
    await importMaterials(context)
    await stage.openSettings(page)
    await stage.showSettingsPage(page, '检索模型')
    await indexRegion(page).getByRole('button', { name: '检查并重建向量索引' }).click()
    await indexRegion(page).getByRole('heading', { name: '检查当前模型的向量索引' }).waitFor({ state: 'visible', timeout: 30_000 })

    const switched = await useModel(context, MODEL_B, '向量索引待补全')
    await shoot('i862-index-model-switch-b')
    const back = await useModel(context, MODEL_A, '检查当前模型的向量索引')
    const total = switched.status.totalChunks
    const measured = { total, switched, back }
    assert.ok(total > 0, JSON.stringify(measured))
    assert.equal(switched.status.vectorlessCount, total, `换成模型乙后缺索引段数等于全部段数：${JSON.stringify(measured)}`)
    assert.ok(switched.text.includes(`当前作品有 ${total} 段资料还没有按检索模型建立索引`), JSON.stringify(measured))
    assert.equal(back.status.vectorlessCount, 0, `换回模型甲后计数回到 0：${JSON.stringify(measured)}`)
    return measured
  } },
}
