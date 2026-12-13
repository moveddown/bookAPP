import assert from 'node:assert/strict'
import { afterEach, it, vi } from 'vitest'
vi.mock('playwright', () => ({ _electron: { launch: () => { throw new Error('UNIT_TEST_MUST_NOT_LAUNCH_ELECTRON') } } }))
const { reviewReviseMerge, writeChapter } = await import('../real-scenarios.mjs')

afterEach(() => { vi.restoreAllMocks() })

function chapterWhereRunNeverEnds(stuckRun) {
  let now = 0, runs = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const locator = new Proxy(() => {}, {
    get: (_target, key) => {
      if (key === 'then') return undefined
      if (key === Symbol.toPrimitive) return () => '运行侧页'
      if (key === 'innerText') return async () => '按 3 项意见修稿'
      if (key === 'count') return async () => 1
      return () => locator
    },
    apply: () => locator,
  })
  const page = new Proxy({}, {
    get: (_target, key) => {
      if (key === 'then') return undefined
      if (key === 'waitForTimeout') return async ms => { now += ms }
      if (key === 'evaluate') return async (_fn, arg) => {
        if (arg === undefined) return ++runs
        if (typeof arg === 'number') return true
        return { started: true, running: arg.before === stuckRun ? ['第 113 章 · 思考中'] : [] }
      }
      return () => locator
    },
  })
  return { page, elapsed: () => now }
}

async function gaveUp(stuckRun, action) {
  const chapter = chapterWhereRunNeverEnds(stuckRun)
  const error = await action(chapter.page).then(() => null, failure => failure)
  assert.ok(error, '模型一直不结束时等待最终会放弃')
  return { message: error.message, elapsedMs: chapter.elapsed() }
}

function assertGaveUpAt({ elapsedMs }, minutes) {
  assert.ok(elapsedMs > minutes * 60_000 && elapsedMs <= minutes * 60_000 + 1000, `应在 ${minutes} 分钟后放弃，实际等了 ${elapsedMs} ms`)
}

it('传了 15 分钟上限时，写章要等满 15 分钟才放弃，报错写 15 分钟', async () => {
  const write = await gaveUp(1, page => writeChapter({ page }, 113, [], 15 * 60_000))
  assert.match(write.message, /^写第 113 章：15 分钟内运行没有结束/)
  assertGaveUpAt(write, 15)
})

it('传了 15 分钟上限时，审稿和修稿都按 15 分钟等', async () => {
  const review = await gaveUp(1, page => reviewReviseMerge(page, 113, [], 15 * 60_000))
  assert.match(review.message, /^第 113 章审稿：15 分钟内运行没有结束/)
  assertGaveUpAt(review, 15)
  const revise = await gaveUp(2, page => reviewReviseMerge(page, 113, [], 15 * 60_000))
  assert.match(revise.message, /^第 113 章修稿：15 分钟内运行没有结束/)
  assertGaveUpAt(revise, 15)
})

it('合并后复验没有耗时依据，仍按 10 分钟等', async () => {
  const recheck = await gaveUp(3, page => reviewReviseMerge(page, 113, [], 15 * 60_000))
  assert.match(recheck.message, /^第 113 章合并后复验：10 分钟内运行没有结束/)
  assertGaveUpAt(recheck, 10)
})

it('不传上限时写章、审稿、修稿仍是 10 分钟', async () => {
  const write = await gaveUp(1, page => writeChapter({ page }, 4, []))
  assert.match(write.message, /^写第 4 章：10 分钟内运行没有结束/)
  assertGaveUpAt(write, 10)
  const review = await gaveUp(1, page => reviewReviseMerge(page, 4, []))
  assert.match(review.message, /^第 4 章审稿：10 分钟内运行没有结束/)
  assertGaveUpAt(review, 10)
  const revise = await gaveUp(2, page => reviewReviseMerge(page, 4, []))
  assert.match(revise.message, /^第 4 章修稿：10 分钟内运行没有结束/)
  assertGaveUpAt(revise, 10)
})
