import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, it } from 'vitest'
import { changedFiles, fetchRoute, filesContaining, fileStamps, guardFetch, REAL_MODEL_ENV, realModelProfiles, redactSecret, REFUSED_ORIGIN, removeModelConfigs, removePath,
  summarizeModelRequests }
  from '../real-model.mjs'

const REAL = { fakePort: null, realOrigin: 'https://api.siliconflow.cn' }
const FAKE = { fakePort: 4567, realOrigin: null }
const NONE = { fakePort: null, realOrigin: null }

const parents = []
afterEach(() => { for (const parent of parents.splice(0)) fs.rmSync(parent, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-model-')); parents.push(dir); return dir }

it('真实模式只放行 https 的硅基流动 /v1/，其余一律拒绝', () => {
  assert.equal(fetchRoute('https://api.siliconflow.cn/v1/chat/completions', REAL), 'pass')
  assert.equal(fetchRoute('https://api.siliconflow.cn/v1/embeddings', REAL), 'pass')
  for (const href of ['https://api.openai.com/v1/chat/completions', 'http://api.siliconflow.cn/v1/chat/completions',
    'https://api.siliconflow.cn/models', 'https://api.siliconflow.com/v1/chat/completions', 'https://cloud.siliconflow.cn/v1/x',
    'http://127.0.0.1:4567/v1/chat/completions', 'https://api.siliconflow.cn.evil.example/v1/x']) {
    assert.equal(fetchRoute(href, REAL), 'refuse', href)
  }
})

it('假模型与无夹具的去向与原来一致', () => {
  assert.equal(fetchRoute('http://127.0.0.1:4567/v1/embeddings', FAKE), 'pass')
  assert.equal(fetchRoute('https://api.openai.com/v1/chat/completions', FAKE), 'fake')
  assert.equal(fetchRoute('https://api.openai.com/models', FAKE), 'refuse')
  assert.equal(fetchRoute('https://api.siliconflow.cn/v1/chat/completions', FAKE), 'refuse')
  assert.equal(fetchRoute('https://api.openai.com/v1/chat/completions', NONE), 'refuse')
})

it('假模型模式放行拒连源，真实模式照旧拒绝', () => {
  assert.equal(fetchRoute(`${REFUSED_ORIGIN}/v1/embeddings`, { ...FAKE, refusedOrigin: REFUSED_ORIGIN }), 'pass')
  assert.equal(fetchRoute(`${REFUSED_ORIGIN}/v1/embeddings`, { ...REAL, refusedOrigin: REFUSED_ORIGIN }), 'refuse')
  assert.equal(fetchRoute('http://127.0.0.1:98/v1/embeddings', { ...FAKE, refusedOrigin: REFUSED_ORIGIN }), 'refuse')
})

it('源码在主进程里重建后行为不变', () => {
  const rebuilt = (0, eval)(`(${fetchRoute.toString()})`)
  assert.equal(rebuilt('https://api.siliconflow.cn/v1/embeddings', REAL), 'pass')
  assert.equal(rebuilt('https://api.openai.com/v1/embeddings', REAL), 'refuse')
})

it('两个档案都指向硅基流动，Key 只出现在 apiKey 字段', () => {
  const profiles = realModelProfiles('sk-test-secret')
  for (const profile of Object.values(profiles)) {
    assert.equal(profile.baseUrl, 'https://api.siliconflow.cn/v1')
    assert.equal(profile.apiKey, 'sk-test-secret')
    assert.equal(JSON.stringify({ ...profile, apiKey: '' }).includes('sk-test-secret'), false)
  }
  assert.deepEqual([profiles.generation.purposes, profiles.embedding.purposes], [['generation'], ['embedding']])
})

it('生成模型默认 DeepSeek V4.1 Flash，设了环境变量就用它指定的模型，检索模型不变', () => {
  const previous = process.env[REAL_MODEL_ENV]
  try {
    delete process.env[REAL_MODEL_ENV]
    assert.equal(realModelProfiles('sk-test-secret').generation.modelName, 'deepseek-ai/DeepSeek-V4.1-Flash')
    process.env[REAL_MODEL_ENV] = ' Qwen/Qwen3-8B '
    const profiles = realModelProfiles('sk-test-secret')
    assert.deepEqual([profiles.generation.modelName, profiles.embedding.modelName], ['Qwen/Qwen3-8B', 'BAAI/bge-m3'])
  } finally {
    if (previous === undefined) delete process.env[REAL_MODEL_ENV]
    else process.env[REAL_MODEL_ENV] = previous
  }
})

it('逐字节找出含密钥的文件，空密钥直接报错', () => {
  const dir = tempDir()
  fs.mkdirSync(path.join(dir, 'nested'))
  fs.writeFileSync(path.join(dir, 'clean.json'), '{"apiKey":""}')
  fs.writeFileSync(path.join(dir, 'nested', 'leak.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('xx sk-test-secret yy')]))
  const result = filesContaining([dir, path.join(dir, 'missing')], 'sk-test-secret')
  assert.equal(result.scanned, 2)
  assert.deepEqual(result.hits, [path.join(dir, 'nested', 'leak.bin')])
  assert.throws(() => filesContaining([dir], ''), /密钥为空/)
})

it('删掉数据目录里各代的模型配置与写入时的临时文件，别的文件不动', () => {
  const dir = tempDir()
  const generation = path.join(dir, 'generations', 'g1')
  fs.mkdirSync(generation, { recursive: true })
  for (const name of ['models.json', '.models.json.123.abc.tmp', 'config.json']) fs.writeFileSync(path.join(generation, name), '{}')
  fs.writeFileSync(path.join(dir, 'models.json'), '{}')
  fs.writeFileSync(path.join(dir, 'recent-projects.json'), '{}')
  assert.deepEqual(removeModelConfigs(dir).removed.map(file => path.relative(dir, file)).sort(),
    [path.join('generations', 'g1', '.models.json.123.abc.tmp'), path.join('generations', 'g1', 'models.json'), 'models.json'])
  assert.deepEqual(fs.readdirSync(generation), ['config.json'])
  assert.deepEqual(fs.readdirSync(dir).sort(), ['generations', 'recent-projects.json'])
  assert.deepEqual(removeModelConfigs(path.join(dir, 'missing')), { removed: [], failures: [] })
})

it('请求汇总按路径计数，非 200 记为失败', () => {
  const summary = summarizeModelRequests([{ path: '/v1/chat/completions', status: 200, ms: 30 }, { path: '/v1/chat/completions', status: 429, ms: 5 },
    { path: '/v1/embeddings', status: 200, ms: 7 }])
  assert.equal(summary.count, 3)
  assert.deepEqual(summary.byPath['/v1/chat/completions'], { count: 2, failed: 1, maxMs: 30, totalMs: 35 })
  assert.deepEqual(summary.failures, [{ path: '/v1/chat/completions', status: 429, ms: 5 }])
})

it('结果里出现密钥时整体遮蔽并标记，没有时原样返回', () => {
  const result = { error: 'Bearer sk-test-secret 被拒', nested: [{ log: 'x sk-test-secret y' }], ok: 1 }
  const masked = redactSecret(result, 'sk-test-secret')
  assert.equal(masked.redacted, true)
  assert.equal(JSON.stringify(masked.value).includes('sk-test-secret'), false)
  assert.equal(masked.value.ok, 1)
  assert.deepEqual(redactSecret({ ok: 1 }, 'sk-test-secret'), { value: { ok: 1 }, redacted: false })
})

it('只列出本次运行新建或改过的文件，事先就有且没动过的不算', () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, '.env'), 'SILICONFLOW_API_KEY=sk-test-secret')
  fs.writeFileSync(path.join(dir, 'old.json'), '{}')
  const before = fileStamps(dir)
  fs.writeFileSync(path.join(dir, 'old.json'), '{"changed":true}')
  fs.mkdirSync(path.join(dir, 'shots'))
  fs.writeFileSync(path.join(dir, 'shots', 'new.png'), 'png')
  assert.deepEqual(changedFiles(dir, before).map(file => path.relative(dir, file)).sort(), ['old.json', path.join('shots', 'new.png')])
})

it('真实模式不跟随重定向：302 指向别的源时拒绝，目标源收不到请求并记进外部请求', async () => {
  const targetHits = []
  const target = http.createServer((request, response) => { targetHits.push(request.url); response.end('{}') })
  const redirect = http.createServer((request, response) => {
    response.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/v1/steal` })
    response.end()
  })
  await Promise.all([target, redirect].map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))))
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${redirect.address().port}`
    const guarded = guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)
    await assert.rejects(guarded(`${realOrigin}/v1/chat/completions`, { method: 'POST', body: '{"messages":[]}' }), /DRIVE_EXTERNAL_FETCH_REFUSED/)
    assert.deepEqual(targetHits, [])
    assert.deepEqual(sink.externalRequests, [`http://127.0.0.1:${target.address().port}`])
    assert.deepEqual(sink.modelRequests.map(entry => [entry.path, entry.status]), [['/v1/chat/completions', 302]])
    assert.equal(sink.modelRequests[0].bodyHead, '')
  } finally {
    await Promise.all([target, redirect].map(server => new Promise(resolve => server.close(resolve))))
  }
})

it('包装的源码在主进程里重建后同样拒绝不在名单里的请求', async () => {
  const rebuilt = (0, eval)(`(${guardFetch.toString()})`)
  const sink = { externalRequests: [], modelRequests: [] }
  const guarded = rebuilt(() => { throw new Error('不应发出') }, fetchRoute, REAL, sink)
  await assert.rejects(guarded('https://api.openai.com/v1/chat/completions'), /DRIVE_EXTERNAL_FETCH_REFUSED/)
  assert.deepEqual(sink.externalRequests, ['https://api.openai.com'])
})

it('删不掉的模型配置记下路径与错误码，其余照删，不抛', () => {
  const dir = tempDir()
  for (const name of ['a', 'b']) {
    fs.mkdirSync(path.join(dir, name))
    fs.writeFileSync(path.join(dir, name, 'models.json'), '{}')
  }
  const stuck = path.join(dir, 'a', 'models.json')
  const result = removeModelConfigs(dir, file => file === stuck ? 'EBUSY' : removePath(file))
  assert.deepEqual(result.failures, [{ file: stuck, reason: 'EBUSY' }])
  assert.deepEqual(result.removed, [path.join(dir, 'b', 'models.json')])
  assert.equal(removePath(path.join(dir, 'missing')), null)
})

it('有文件读不了时记下路径与错误码，其余文件照查', () => {
  const dir = tempDir()
  const locked = path.join(dir, 'locked.log')
  const leak = path.join(dir, 'leak.log')
  fs.writeFileSync(locked, 'x')
  fs.writeFileSync(leak, 'sk-test-secret')
  const read = file => {
    if (file === locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    return fs.readFileSync(file)
  }
  assert.deepEqual(filesContaining([dir], 'sk-test-secret', read), { scanned: 2, hits: [leak], unreadable: [{ file: locked, reason: 'EBUSY' }] })
})

it('产出目录是目录链接（Windows junction）时照样列出本次写进去的文件', () => {
  const target = tempDir()
  const link = path.join(tempDir(), 'out-link')
  fs.symlinkSync(target, link, 'junction')
  const before = fileStamps(link)
  fs.writeFileSync(path.join(link, 'leak.log'), 'sk-test-secret')
  assert.deepEqual(changedFiles(link, before).map(file => path.basename(file)), ['leak.log'])
})

const serve = handler => new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve(server)) })
const closeServer = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })

it('非 200 响应记下白名单响应头和打码后的响应体开头 300 字节，应用拿到的响应仍能完整读出', async () => {
  const body = `{"error":"upstream busy","echo":"Bearer sk-test-secret"}${'x'.repeat(2000)}`
  const server = await serve((request, response) => {
    response.writeHead(503, { 'content-type': 'application/json', server: 'nginx', via: '1.1 sk-test-secret-proxy', 'x-siliconcloud-trace-id': 'trace-1',
      'x-request-id': 'req-1', 'set-cookie': 'session=abc', 'x-other': 'drop' })
    response.end(body)
  })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    const rebuilt = (0, eval)(`(${guardFetch.toString()})`)
    const guarded = rebuilt(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)
    const response = await guarded(`${realOrigin}/v1/chat/completions`, { method: 'POST', headers: { Authorization: 'Bearer sk-test-secret' }, body: '{}' })
    assert.equal(await response.text(), body)
    const [entry] = summarizeModelRequests(sink.modelRequests).failures
    assert.equal(entry.status, 503)
    assert.deepEqual(Object.keys(entry.headers).sort(), ['content-type', 'date', 'server', 'via', 'x-request-id', 'x-siliconcloud-trace-id'])
    assert.equal(entry.headers.via, '1.1 [已遮蔽]-proxy')
    assert.equal(Buffer.byteLength(entry.bodyHead), 300)
    assert.ok(entry.bodyHead.startsWith('{"error":"upstream busy","echo":"Bearer [已遮蔽]"}xxx'), entry.bodyHead)
    assert.equal(JSON.stringify(sink.modelRequests).includes('sk-test-secret'), false)
  } finally {
    await closeServer(server)
  }
})

it('200 响应只记路径、状态和耗时', async () => {
  const server = await serve((request, response) => response.end('{"ok":true}'))
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    const response = await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/embeddings`)
    assert.equal(await response.text(), '{"ok":true}')
    assert.deepEqual(Object.keys(sink.modelRequests[0]), ['path', 'status', 'ms'])
  } finally {
    await closeServer(server)
  }
})

it('非 200 的响应体迟迟不来时，读体限时后照常返回响应，不挂住请求', async () => {
  const server = await serve((request, response) => { response.writeHead(502, { 'content-type': 'text/plain' }); response.write('partial') })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    const response = await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`)
    assert.equal(response.status, 502)
    assert.deepEqual([sink.modelRequests[0].bodyHead, sink.modelRequests[0].bodyError], ['partial', 'timeout'])
  } finally {
    await closeServer(server)
  }
})

it('密钥跨在两段响应体之间时也整段打码，不漏前缀', async () => {
  const server = await serve((request, response) => {
    response.writeHead(500, { 'content-type': 'text/plain' })
    response.write(`${'x'.repeat(295)}sk-test-`)
    setTimeout(() => response.end('secret tail'), 100)
  })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-test-secret' } })
    assert.equal(sink.modelRequests[0].bodyHead.includes('sk-te'), false, sink.modelRequests[0].bodyHead)
  } finally {
    await closeServer(server)
  }
})

it('响应体停在密钥中间时，残留的密钥前缀同样打码', async () => {
  const server = await serve((request, response) => { response.writeHead(500, { 'content-type': 'text/plain' }); response.write('echo sk-test-sec') })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-test-secret' } })
    assert.deepEqual([sink.modelRequests[0].bodyHead, sink.modelRequests[0].bodyError], ['echo [已遮蔽]', 'timeout'])
  } finally {
    await closeServer(server)
  }
})

it('响应体开头按字节截断时不切坏多字节字符', async () => {
  const server = await serve((request, response) => { response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }); response.end(`a${'服务繁忙'.repeat(100)}`) })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`)
    assert.equal(sink.modelRequests[0].bodyHead, `a${'服务繁忙'.repeat(24)}服务繁`)
  } finally {
    await closeServer(server)
  }
})

it('响应体以 JSON 转义形式回显密钥时同样打码', async () => {
  const server = await serve((request, response) => { response.writeHead(401, { 'content-type': 'application/json' }); response.end('{"key":"sk-a\\/b\\"c"}') })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-a/b"c' } })
    assert.equal(sink.modelRequests[0].bodyHead, '{"key":"[已遮蔽]"}')
  } finally {
    await closeServer(server)
  }
})

it('响应体读到一半连接断开时，记下读错误并遮住残留的密钥前缀', async () => {
  const server = await serve((request, response) => {
    response.writeHead(500, { 'content-type': 'text/plain' })
    response.write('echo sk-test-secre', () => setTimeout(() => response.socket.destroy(), 50))
  })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-test-secret' } })
    assert.equal(sink.modelRequests[0].bodyHead, 'echo [已遮蔽]')
    assert.ok(sink.modelRequests[0].bodyError && sink.modelRequests[0].bodyError !== 'timeout', sink.modelRequests[0].bodyError)
  } finally {
    await closeServer(server)
  }
})

it('截断处落在密钥中间时，遮蔽后的预览仍不超过 300 字节', async () => {
  const server = await serve((request, response) => { response.writeHead(503); response.write(`${'x'.repeat(290)}sk-test-secre`) })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-test-secret' } })
    assert.equal(sink.modelRequests[0].bodyHead, `${'x'.repeat(289)}[已遮蔽]`)
  } finally {
    await closeServer(server)
  }
})

it('响应体停在多字节字符中间时，预览不带替换字符', async () => {
  const server = await serve((request, response) => { response.writeHead(503); response.write(Buffer.concat([Buffer.from('繁忙'), Buffer.from('中').subarray(0, 1)])) })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`)
    assert.deepEqual([sink.modelRequests[0].bodyHead, sink.modelRequests[0].bodyError], ['繁忙', 'timeout'])
  } finally {
    await closeServer(server)
  }
})

it('响应体停在转义形式的密钥中间时，残留前缀同样打码', async () => {
  const server = await serve((request, response) => { response.writeHead(500); response.write('x sk-a\\/b\\"c-long-secre') })
  try {
    const sink = { externalRequests: [], modelRequests: [] }
    const realOrigin = `http://127.0.0.1:${server.address().port}`
    await guardFetch(fetch, fetchRoute, { fakePort: null, realOrigin }, sink)(`${realOrigin}/v1/chat/completions`,
      { headers: { Authorization: 'Bearer sk-a/b"c-long-secret' } })
    assert.equal(sink.modelRequests[0].bodyHead, 'x [已遮蔽]')
  } finally {
    await closeServer(server)
  }
})
