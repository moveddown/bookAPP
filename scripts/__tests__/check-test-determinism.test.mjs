import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, test } from 'vitest'
import { BASELINE_FILE, checkTestDeterminism, findDeterminismHits } from '../check-test-determinism.mjs'

const script = fileURLToPath(new URL('../check-test-determinism.mjs', import.meta.url))
const roots = []

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-determinism-'))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const rulesOf = (source, fileName = 'a.test.ts') => findDeterminismHits(source, fileName).map(hit => `${hit.line}:${hit.rule}`)

test('墙钟差值和上限比较的各种写法都报出', () => {
  const source = [
    'const started = performance.now()',
    'expect(Date.now() - started).toBeLessThan(1_000)',
    'const elapsed = performance.now() - started',
    'expect(elapsed).toBeLessThan(OPEN_PROJECT_BUDGET_MS)',
    'const waitedSeconds = (performance.now() - started) / 1000',
    'expect(waitedSeconds).toBeLessThanOrEqual(5)',
    'const stopped = stop().then(() => (performance.now() - started) / 1000)',
    'expect(await stopped).toBeLessThan(5)',
    'assert.ok(Date.now() - started < 10_000, `用了 ${Date.now() - started} ms`)',
    'expect(elapsed).not.toBeGreaterThan(limit)',
    'expect(elapsed <= 2000).toBe(true)',
    'const t0 = process.hrtime.bigint()',
    'expect(Number(process.hrtime.bigint() - t0) / 1e6).toBeLessThan(200)',
    'expect(process.hrtime(t0)[0]).toBeLessThan(2)',
    'expect(2000 > elapsed).toBe(true)',
    'expect(elapsed)',
    '  .toBeLessThan(2000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [2, 4, 6, 8, 9, 10, 11, 13, 14, 15, 16].map(line => `${line}:wall-clock-limit`))
})

test('截止时间轮询、时间戳先后、下限、条件分支和注释字符串里的写法都不报', () => {
  const source = [
    'for (const deadline = Date.now() + 10_000; !copying(); await tick()) {',
    '  expect(Date.now()).toBeLessThan(deadline)',
    '}',
    'const before = Date.now()',
    'expect(before).toBeLessThanOrEqual(record.createdAt)',
    'expect(record.createdAt).toBeLessThanOrEqual(Date.now())',
    'const elapsed = performance.now() - before',
    'expect(elapsed).toBeGreaterThanOrEqual(100)',
    'if (performance.now() - before < 140) expect(loadingShown()).toBe(false)',
    'expect(calls.indexOf("a")).toBeLessThan(calls.indexOf("b"))',
    'expect(end - start).toBeLessThanOrEqual(1200)',
    '// expect(Date.now() - before).toBeLessThan(1000)',
    "const text = 'expect(Date.now() - before).toBeLessThan(1000)'",
    'expect(clock.elapsed).toBeLessThanOrEqual(1000 + Date.now() - before)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [])
})

test('别的用例里同名的耗时变量、类型里的同名字段不算墙钟', () => {
  const source = [
    "it('a', () => { const elapsed = performance.now() - started })",
    "it('b', () => { const elapsed = rows.length; expect(elapsed).toBeLessThan(3) })",
    'const since = Date.now() - 5_000',
    'const clock = db.get() as { elapsed: number; since: number }',
    'expect(clock.elapsed).toBeLessThanOrEqual(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [])
})

test('用到 fs.watch 回调文件名的写法报出，带 if (name) 判空也算', () => {
  const source = [
    "import fs from 'node:fs'",
    "import { watch as nodeWatch } from 'fs'",
    "import fsp from 'node:fs/promises'",
    "import { watch } from 'node:fs/promises'",
    'const a = fs.watch(inside, (_event, name) => { if (name) created.push(String(name)) })',
    'nodeWatch(dir, { recursive: true }, function (event, filename) { seen.add(filename) })',
    'const w = fs.watch(dir)',
    "w.on('change', (event, name) => seen.add(name))",
    "fs.watch(dir).on('change', (event, name) => seen.add(name))",
    'for await (const { filename } of fsp.watch(dir)) seen.add(filename)',
    'for await (const event of watch(dir)) seen.add(event.filename)',
    'for await (const event of fs.promises.watch(dir)) seen.add(event.filename)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [5, 6, 8, 9, 10, 11, 12].map(line => `${line}:fs-watch-filename`))
})

test('不声明文件名参数的 fs.watch 与别的 watch 不报', () => {
  const source = [
    "import fs from 'node:fs'",
    "import { watch } from 'node:fs/promises'",
    'fs.watch(dir, () => { changed++ })',
    'fs.watch(dir, (event) => { changed++ })',
    "fs.watch(dir).on('change', () => { changed++ })",
    'for await (const event of watch(dir)) changed += event.eventType ? 1 : 0',
    "supervisor.watch('first', (id, controller) => controller.abort())",
  ].join('\n')
  assert.deepEqual(rulesOf(source), [])
  assert.deepEqual(rulesOf("function watch(a, b) {}\nwatch(dir, (event, name) => name)"), [])
})

test('布尔断言按期望真假与 not 判断方向，resolves 后的上限也算', () => {
  const source = [
    'const start = Date.now()',
    'expect(Date.now() - start > 50).toBe(false)',
    'expect(Date.now() - start < 50).not.toBe(true)',
    'expect(Date.now() - start < 50).toBeFalsy()',
    'expect(Date.now() - start > 50).toBe(true)',
    'const stopped = stop().then(() => Date.now() - start)',
    'expect(stopped).resolves.toBeLessThan(5000)',
    'assert.ok(!(Date.now() - start > 50))',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [2, 7, 8].map(line => `${line}:wall-clock-limit`))
})

test('用了假时钟的墙钟上限断言也报', () => {
  const source = [
    "describe('fake', () => {",
    '  beforeEach(() => { vi.useFakeTimers() })',
    "  it('a', () => { const s = Date.now(); vi.advanceTimersByTime(50); expect(Date.now() - s).toBeLessThan(100) })",
    '})',
    "it('b', () => { vi.useFakeTimers(); const s = Date.now(); expect(Date.now() - s).toBeLessThan(100) })",
    "it('c', () => { const s = Date.now(); expect(Date.now() - s).toBeLessThan(100) })",
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 5, 6].map(line => `${line}:wall-clock-limit`))
})

test('不同用例复用 watcher 这个名字时按各自声明判断', () => {
  const source = [
    "import fs from 'node:fs'",
    "import { watch } from 'node:fs/promises'",
    "it('a', () => { const watcher = fs.watch(dir); watcher.on('change', () => changed++) })",
    "it('b', () => { const watcher = new DomainWatcher(); watcher.on('change', (id, name) => seen.add(name)) })",
    "it('c', async () => { const watcher = watch(dir); for await (const e of watcher) changed++ })",
    "it('d', () => { const watcher = fs.watch(dir); watcher.on('change', (e, name) => seen.add(name)) })",
  ].join('\n')
  assert.deepEqual(rulesOf(source), ['6:fs-watch-filename'])
})

test('解构出的同名变量遮住外层耗时变量', () => {
  const source = [
    'const elapsed = performance.now() - started',
    'expect(elapsed).toBeLessThan(3)',
    "it('b', () => { const { elapsed } = row; expect(elapsed).toBeLessThan(3) })",
  ].join('\n')
  assert.deepEqual(rulesOf(source), ['2:wall-clock-limit'])
})

test('watch 回调声明了第二个参数就报，读不读、带不带下划线都一样；被参数遮住的 watch 不算 fs', () => {
  const source = [
    "import fs from 'node:fs'",
    "import { watch } from 'node:fs'",
    'fs.watch(dir, (_event, _filename) => seen.push(_filename))',
    'fs.watch(dir, (event, name) => { changed++ })',
    'fs.watch(dir, (_event, _name) => { changed++ })',
    'function probe(watch) { watch(dir, (event, name) => seen.add(name)) }',
    'watch(dir, (event, name) => seen.add(name))',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 4, 5, 7].map(line => `${line}:fs-watch-filename`))
})

test('CommonJS 解构 require 出的 watch 与 promises 也认作 fs', () => {
  const source = [
    "const { watch } = require('node:fs')",
    "const { watch: nodeWatch, promises } = require('fs')",
    'watch(dir, (event, name) => seen.add(name))',
    'nodeWatch(dir, (event, name) => seen.add(name))',
    'for await (const event of promises.watch(dir)) seen.add(event.filename)',
  ].join('\n')
  assert.deepEqual(rulesOf(source, 'a.test.cjs'), [3, 4, 5].map(line => `${line}:fs-watch-filename`))
})

test('同一个名字在不同作用域分别来自 fs 与 fs/promises 时，两类规则都检查', () => {
  const source = [
    "import { watch } from 'node:fs/promises'",
    'async function outer(dir) {',
    '  for await (const { filename } of watch(dir)) seen.add(filename)',
    '}',
    'function inner() {',
    "  const { watch } = require('node:fs')",
    '  watch(dir, (event, name) => seen.add(name))',
    '}',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 7].map(line => `${line}:fs-watch-filename`))
})

test('watcher 上只有 change 监听的第二个参数是文件名，别的事件名的双参监听不报', () => {
  const source = [
    "import fs from 'node:fs'",
    'const w = fs.watch(dir)',
    "w.on('newListener', (event, listener) => added.push(event))",
    "w.on('error', (error, extra) => failures.push(error))",
    "w.once('change', (event, name) => seen.add(name))",
    'w.on(eventName, (event, name) => seen.add(name))',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [5, 6].map(line => `${line}:fs-watch-filename`))
})

test('时间戳减去具名常量偏移仍是时间戳，不算耗时', () => {
  const source = [
    'const OFFSET = 5 * 60_000',
    'const since = Date.now() - OFFSET',
    'expect(since).toBeLessThan(deadline)',
    'expect(Date.now() - OFFSET).toBeLessThanOrEqual(record.createdAt)',
    'const started = Date.now()',
    'expect(Date.now() - started).toBeLessThan(1000)',
    'let begin = 0',
    'begin = readClock()',
    'expect(Date.now() - begin).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [6, 9].map(line => `${line}:wall-clock-limit`))
})

test('时间戳减去内联常量算式仍是时间戳，减去计时值或含变量的算式照报', () => {
  const source = [
    'expect(Date.now() - 5 * 60_000).toBeLessThan(record.createdAt)',
    'expect(Date.now() - (2 * 60 + 30) * 1000).toBeLessThanOrEqual(record.createdAt)',
    'assert.ok(performance.now() - -1 < deadline)',
    'const started = Date.now()',
    'expect(Date.now() - started).toBeLessThan(1000)',
    'let n = readCount()',
    'expect(Date.now() - n * 1000).toBeLessThan(1000)',
    'expect(Date.now() - 5 * 60_000 - started).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [5, 7, 8].map(line => `${line}:wall-clock-limit`))
})

test('对象里的耗时字段只让这个字段算耗时，同一对象的其他字段不算', () => {
  const source = [
    'const result = { elapsed: performance.now() - started, rows: 3 }',
    'expect(result.rows).toBeLessThan(5)',
    'expect(result.elapsed).toBeLessThan(1000)',
    'const stamp = { at: Date.now(), size: 3 }',
    'expect(stamp.size - count).toBeLessThan(2)',
    "expect(result['elapsed']).toBeLessThan(1000)",
    'let later = { elapsed: 0, rows: 0 }',
    'later = { elapsed: Date.now() - started, rows: rows.length }',
    'expect(later.elapsed).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 6, 9].map(line => `${line}:wall-clock-limit`))
})

test('对象被别名引用后不再按字段豁免，整个对象照 master 规则算', () => {
  const source = [
    'const timing = { elapsed: performance.now() - started, rows: rows.length }',
    'const copy = timing',
    'expect(copy.elapsed).toBeLessThan(1000)',
    'expect(timing.rows).toBeLessThan(5)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 4].map(line => `${line}:wall-clock-limit`))
})

test('对象有展开、计算键、重复键或经字段链写入时不按字段豁免', () => {
  const source = [
    'const spread = { elapsed: 0, ...{ elapsed: performance.now() - started } }',
    'expect(spread.elapsed).toBeLessThan(1000)',
    'const nested = { time: performance.now() - started, inner: { ms: 0 } }',
    'nested.inner.ms = performance.now() - started',
    'expect(nested.inner.ms).toBeLessThan(1000)',
    'const twice = { elapsed: 0, elapsed: performance.now() - started }',
    'expect(twice.elapsed).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [2, 5, 7].map(line => `${line}:wall-clock-limit`))
})

test('字段出现在可能是解构赋值目标的位置时不按字段豁免', () => {
  const source = [
    'const arr = { elapsed: Date.now() - start, rows: 0 };',
    '[arr.rows] = [Date.now() - start];',
    'expect(arr.rows).toBeLessThan(1000)',
    'const obj = { elapsed: Date.now() - start, rows: 0 };',
    '({ value: obj.rows } = { value: Date.now() - start });',
    'expect(obj.rows).toBeLessThan(1000)',
    'const paren = { elapsed: Date.now() - start, rows: 0 };',
    '(paren.rows) = Date.now() - start;',
    'expect(paren.rows).toBeLessThan(1000)',
    'const loop = { elapsed: Date.now() - start, rows: 0 };',
    'for (loop.rows of [Date.now() - start]) {}',
    'expect(loop.rows).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 6, 9, 12].map(line => `${line}:wall-clock-limit`))
})

test('字段初值不是原始值字面量时不按字段豁免，经别名改写的嵌套对象和数组照 master 规则算', () => {
  const source = [
    'const r = { time: performance.now() - s, nested: { ms: 0 } }',
    'const n = r.nested',
    'n.ms = performance.now() - s',
    'expect(n.ms).toBeLessThan(1000)',
    'const q = { elapsed: Date.now() - s, rows: [] }',
    'const rows = q.rows',
    'rows.push(Date.now() - s)',
    'expect(rows[0]).toBeLessThan(1000)',
    'const p = { elapsed: Date.now() - s, list: [0] }',
    'const l = p.list',
    'l[0] = Date.now() - s',
    'expect(l[0]).toBeLessThan(1000)',
    'const c = { elapsed: Date.now() - s, count: rows.length }',
    'expect(c.count).toBeLessThan(5)',
    'const k = { elapsed: Date.now() - s, a: 1, b: -2, c: "x", d: true, e: null, f: undefined }',
    'expect(k.a + k.b).toBeLessThan(5)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [4, 8, 12, 14].map(line => `${line}:wall-clock-limit`))
})

test('经 TS 类型包装写入字段时不按字段豁免', () => {
  const source = [
    'const bang = { elapsed: Date.now() - start, rows: 0 };',
    'bang.rows! = Date.now() - start;',
    'expect(bang.rows).toBeLessThan(1000)',
    'const cast = { elapsed: Date.now() - start, rows: 0 };',
    '(cast.rows as number) = Date.now() - start;',
    'expect(cast.rows).toBeLessThan(1000)',
    'const bump = { elapsed: Date.now() - start, rows: 0 };',
    'bump.rows++;',
    'expect(bump.rows).toBeLessThan(1000)',
  ].join('\n')
  assert.deepEqual(rulesOf(source), [3, 6, 9].map(line => `${line}:wall-clock-limit`))
})

test('别的模块解构出的同名 watch 不算 fs', () => {
  const source = [
    "const { watch } = require('node:fs')",
    "function helper() { const { watch } = require('./fake-watcher'); watch(dir, (id, name) => seen.add(name)) }",
    'watch(dir, (event, name) => seen.add(name))',
  ].join('\n')
  assert.deepEqual(rulesOf(source, 'a.test.cjs'), ['3:fs-watch-filename'])
})

test('从 fs 解构改名成 watch 的别的函数不算 fs.watch', () => {
  const source = [
    "const { watch } = require('node:fs')",
    "function helper() { const { readFile: watch } = require('node:fs'); watch(file, (error, data) => seen.add(data)) }",
    'watch(dir, (event, name) => seen.add(name))',
  ].join('\n')
  assert.deepEqual(rulesOf(source, 'a.test.cjs'), ['3:fs-watch-filename'])
})

const WALL_CLOCK = 'const s = Date.now()\nexpect(Date.now() - s).toBeLessThan(1000)\n'
const HIT = 'expect(Date.now() - s).toBeLessThan(1000)'

test('只扫测试文件：源码与 perf702 实机计时场景里的墙钟上限放行', () => {
  const root = fixture({
    'electron/services/__tests__/a.test.ts': WALL_CLOCK,
    'src/components/x/Probe.browser.tsx': WALL_CLOCK,
    'scripts/redesign/__tests__/drive.test.mjs': WALL_CLOCK,
    'test/helpers/wait.ts': WALL_CLOCK,
    'electron/services/clock.ts': WALL_CLOCK,
    'scripts/redesign/perf702-scenarios.mjs': WALL_CLOCK,
  })
  assert.deepEqual(checkTestDeterminism(root).violations.map(v => `${v.file}:${v.line}`).sort(), [
    'electron/services/__tests__/a.test.ts:2',
    'scripts/redesign/__tests__/drive.test.mjs:2',
    'src/components/x/Probe.browser.tsx:2',
    'test/helpers/wait.ts:2',
  ])
})

test('基线按文件、规则、命中文本计数放行，不看行号；同文多一处、换文件、基线多余都报', () => {
  const baseline = [{ file: 'electron/__tests__/a.test.ts', rule: 'wall-clock-limit', hit: HIT, count: 1 }]
  const moved = fixture({ 'electron/__tests__/a.test.ts': `\n\n\r\n${WALL_CLOCK.replace('expect(Date.now() - s)', 'expect(Date.now()  -  s)')}`, [BASELINE_FILE]: baseline })
  assert.deepEqual(checkTestDeterminism(moved), { violations: [], stale: [] })

  const copied = fixture({ 'electron/__tests__/a.test.ts': `${WALL_CLOCK}${HIT}\n`, [BASELINE_FILE]: baseline })
  assert.deepEqual(checkTestDeterminism(copied).violations.map(v => `${v.file}:${v.line}`), ['electron/__tests__/a.test.ts:3'])

  const renamed = fixture({ 'electron/__tests__/b.test.ts': WALL_CLOCK, [BASELINE_FILE]: baseline })
  assert.deepEqual(checkTestDeterminism(renamed), {
    violations: [{ file: 'electron/__tests__/b.test.ts', line: 2, rule: 'wall-clock-limit', hit: HIT }],
    stale: [{ file: 'electron/__tests__/a.test.ts', rule: 'wall-clock-limit', hit: HIT, count: 1 }],
  })
})

test('仓库当前状态通过检查；CLI 对基线外的命中退出 1 并给出改法', () => {
  const pass = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true })
  assert.equal(pass.status, 0, pass.stderr)

  const root = fixture({ 'src/__tests__/fresh.test.ts': WALL_CLOCK })
  const fail = spawnSync(process.execPath, [script, root], { encoding: 'utf8', windowsHide: true })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /src\/__tests__\/fresh\.test\.ts:2 墙钟上限断言/u)
})
