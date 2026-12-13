import { createServer, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { LLMFactory } from '../llm-factory'
import { MODEL_PROTOCOLS, type ModelProtocol } from '../../../src/shared/model-protocols'
import type { ModelProfile } from '../../../src/shared/ipc-channels'

interface Dispatcher { destroy(): Promise<void> }
type ConnectorOptions = { hostname: string; port: string }
type AgentOptions = {
  headersTimeout: number
  bodyTimeout: number
  connect?: (options: ConnectorOptions, done: (error: Error | null, socket: Socket | null) => void) => void
}
type AgentClass = new (options: AgentOptions) => Dispatcher

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.2')
const LEGACY_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1')
const globals = globalThis as unknown as Record<symbol, Dispatcher | undefined>
const TRANSPORT_DEFAULT_MS = 1_000
const LATE_MS = 3_000

const servers: Server[] = []
let Agent: AgentClass
let previousDispatchers: [Dispatcher | undefined, Dispatcher | undefined]

const globalDispatcher = () => (globals[GLOBAL_DISPATCHER] ?? globals[LEGACY_GLOBAL_DISPATCHER])!

function installGlobalDispatcher(dispatcher: Dispatcher | undefined, legacy = dispatcher) {
  globals[GLOBAL_DISPATCHER] = dispatcher
  globals[LEGACY_GLOBAL_DISPATCHER] = legacy
}

const transportDefaults = (extra: Partial<AgentOptions> = {}) =>
  new Agent({ headersTimeout: TRANSPORT_DEFAULT_MS, bodyTimeout: TRANSPORT_DEFAULT_MS, ...extra })

beforeAll(async () => {
  const origin = await listen(createServer((_req, res) => res.end('ok')))
  await (await fetch(origin)).text()
  Agent = globalDispatcher().constructor as AgentClass
})

beforeEach(() => {
  previousDispatchers = [globals[GLOBAL_DISPATCHER], globals[LEGACY_GLOBAL_DISPATCHER]]
  installGlobalDispatcher(transportDefaults())
})

afterEach(async () => {
  const replaced = globalDispatcher()
  installGlobalDispatcher(...previousDispatchers)
  await replaced.destroy()
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
})

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function listen(server: Server): Promise<string> {
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function upstream(handler: (res: ServerResponse) => void) {
  let arrived: (request: { socketClosed: Promise<void> }) => void = () => {}
  const firstRequest = new Promise<{ socketClosed: Promise<void> }>(resolve => { arrived = resolve })
  const server = createServer((req, res) => {
    arrived({ socketClosed: new Promise(resolve => req.socket.once('close', () => resolve())) })
    req.resume()
    req.on('end', () => handler(res))
  })
  return { server, firstRequest }
}

function profile(protocol: ModelProtocol, baseUrl: string): ModelProfile {
  return {
    id: `late-${protocol}`, name: 'Local slow model', provider: 'custom', protocol, modelName: 'qwen2.5-7b-instruct',
    apiKey: 'sk-local-test', baseUrl, temperature: 0.7, maxTokens: 512, purposes: ['generation'],
  }
}

async function outcome(model: ModelProfile, mode: 'generate' | 'generateStream', signal = new AbortController().signal): Promise<string> {
  const provider = LLMFactory.getProvider(model)
  const messages = [{ role: 'user', content: '生成第 36–40 章情节大纲' }]
  try {
    if (mode === 'generate') {
      const result = await provider.generate(model, messages, { temperature: 0.7, maxTokens: 512, signal })
      return result.success ? `done ${result.content}` : `error ${result.error}`
    }
    return await new Promise<string>(resolve => {
      void provider.generateStream(model, messages, {
        temperature: 0.7, maxTokens: 512, signal, visibleOnly: true,
        onChunk: () => {}, onDone: text => resolve(`done ${text}`), onError: error => resolve(`error ${error}`),
      })
    })
  } catch (error) {
    return `threw ${error instanceof Error ? error.message : String(error)}`
  }
}

const busy = (res: ServerResponse) => {
  res.writeHead(503, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'model is still loading' } }))
}

const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`

async function slowOpenAIStream(res: ServerResponse) {
  await wait(LATE_MS)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write(sse({ choices: [{ delta: { content: '第三十六章：' }, finish_reason: null }] }))
  await wait(LATE_MS)
  res.write(sse({ choices: [{ delta: { content: '雨夜' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } }))
  res.end('data: [DONE]\n\n')
}

describe('模型生成请求等得过传输层的默认超时', () => {
  it('本地慢模型迟迟才回响应头、流式输出中途长时间停顿时，生成照常完成', async () => {
    const origin = await listen(upstream(res => void slowOpenAIStream(res)).server)

    expect(await outcome(profile('openai', `${origin}/v1`), 'generateStream')).toBe('done 第三十六章：雨夜')
  }, 20_000)

  it('四种协议的 generate 与 generateStream：响应头来得比默认超时晚，结果与立刻回应时相同', async () => {
    const cases = MODEL_PROTOCOLS.filter(protocol => protocol !== 'codex').flatMap(protocol => (['generate', 'generateStream'] as const).map(mode => ({ protocol, mode })))
    const results = await Promise.all(cases.map(async ({ protocol, mode }) => {
      let delay = 0
      const model = profile(protocol, await listen(upstream(res => { setTimeout(() => busy(res), delay) }).server))
      const immediate = await outcome(model, mode)
      delay = LATE_MS
      return { name: `${protocol} ${mode}`, immediate, late: await outcome(model, mode) }
    }))

    expect(results.filter(result => !result.immediate.startsWith('error '))).toEqual([])
    expect(results.map(({ name, late }) => ({ name, result: late }))).toEqual(results.map(({ name, immediate }) => ({ name, result: immediate })))
  }, 20_000)

  it('「网络代理」等设置换掉全局连接方式后，生成请求仍走它，并同样等得过默认超时', async () => {
    const target = new URL(await listen(upstream(res => void slowOpenAIStream(res)).server))
    const routed: string[] = []
    await globalDispatcher().destroy()
    installGlobalDispatcher(transportDefaults({
      connect: (options, done) => {
        routed.push(`${options.hostname}:${options.port}`)
        const socket = connect(Number(target.port), target.hostname)
        socket.once('connect', () => done(null, socket))
        socket.once('error', error => done(error, null))
      },
    }))

    expect(await outcome(profile('openai', 'http://slow-model.invalid:8080/v1'), 'generateStream')).toBe('done 第三十六章：雨夜')
    expect(routed).toEqual(['slow-model.invalid:8080'])
  }, 20_000)

  it('取消后挂起中的生成请求结束，并关闭到模型服务的连接', async () => {
    const { server, firstRequest } = upstream(() => {})
    const model = profile('openai', `${await listen(server)}/v1`)
    const controller = new AbortController()
    try {
      const failed = outcome(model, 'generateStream', controller.signal)
      const { socketClosed } = await Promise.race([
        firstRequest,
        failed.then(result => { throw new Error(`请求没到模型服务就结束了：${result}`) }),
      ])

      controller.abort()

      expect(await failed).toMatch(/^error /u)
      await socketClosed
    } finally {
      controller.abort()
    }
  }, 20_000)
})
