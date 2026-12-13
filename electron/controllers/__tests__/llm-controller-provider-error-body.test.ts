import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { ModelProtocol as Protocol } from '../../../src/shared/model-protocols'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
}))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))

vi.mock('../../utils/config-utils', () => ({
  MODELS_CONFIG_PATH: 'models.json',
  GLOBAL_CONFIG_PATH: 'config.json',
  DEFAULT_GLOBAL_CONFIG: { proxy: { enabled: false } },
  readJsonFile: vi.fn((filePath: string, fallback: unknown) => filePath === 'models.json' ? [] : fallback),
  tryReadJsonFile: vi.fn(() => ({ status: 'missing' })),
  writeJsonFile: vi.fn(),
}))

import { registerLLMController } from '../llm-controller'
import { rendered } from './rendered-failure'

const API_KEY = 'sk-live-secret-key-1141'
const SHOWN_LIMIT = 2_000

type ModelProtocol = Exclude<Protocol, 'codex'>
const PROTOCOLS: ModelProtocol[] = ['openai', 'anthropic', 'gemini', 'openai-responses']

function modelFor(protocol: ModelProtocol, apiKey: string): ModelProfile {
  return {
    id: `m-${protocol}`,
    name: protocol,
    provider: 'custom',
    protocol,
    modelName: 'relay-model',
    apiKey,
    baseUrl: 'https://relay.example.com/v1',
    temperature: 0.7,
    maxTokens: 8192,
    purposes: ['generation'],
  }
}

const HTML_PAGE = `<!DOCTYPE html><html><head><title>Relay login</title></head><body>${'<div class="banner">sign in to continue</div>'.repeat(3_000)}</body></html>`

const errorJson = (protocol: ModelProtocol, message: string) => {
  const padding = 'p'.repeat(10_000)
  if (protocol === 'anthropic') return { id: 'msg_1', padding, type: 'error', error: { type: 'overloaded_error', message } }
  if (protocol === 'openai-responses') return { id: 'resp_1', padding, status: 'failed', output: [], error: { code: 'server_error', message } }
  return { id: 'x', padding, error: { code: 'quota_exceeded', message } }
}

const SUCCESS_REPLY: Record<ModelProtocol, object> = {
  openai: { choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] },
  anthropic: { content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn' },
  gemini: { candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }] },
  'openai-responses': { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }] },
}

function respondWith(status: number, body: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'text/html' } })))
}

async function testConnection(protocol: ModelProtocol, apiKey = API_KEY): Promise<{ success: boolean; error?: string }> {
  const handler = mocks.handlers.get('llm:test-connection')
  if (!handler) throw new Error('Missing llm:test-connection handler')
  const result = await handler({}, modelFor(protocol, apiKey))
  expect(JSON.stringify(result)).not.toContain(apiKey)
  return rendered(result as { success: boolean; error?: string }, 'zh-CN')
}

beforeAll(() => {
  registerLLMController()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('connection test shows the provider reply without flooding the message', () => {
  it.each(PROTOCOLS)('%s: a long non-2xx reply is cut to the shared limit', async protocol => {
    respondWith(502, HTML_PAGE)

    const result = await testConnection(protocol)

    expect(result.success).toBe(false)
    expect(result.error).toContain('HTTP 502')
    expect(result.error).toContain(`${HTML_PAGE.slice(0, SHOWN_LIMIT - 1)}…`)
    expect(result.error).not.toContain(HTML_PAGE.slice(0, SHOWN_LIMIT))
  })

  it.each(PROTOCOLS)('%s: a long non-2xx JSON reply shows the upstream error even behind long fields', async protocol => {
    respondWith(400, JSON.stringify(errorJson(protocol, 'upstream rejects the request body')))

    const result = await testConnection(protocol)

    expect(result.error).toContain('HTTP 400')
    expect(result.error).toContain('upstream rejects the request body')
  })

  it.each(PROTOCOLS)('%s: leading blank padding does not push a short reply out of view', async protocol => {
    respondWith(502, `${' \n'.repeat(1_500)}{"error":"gateway is warming up"}`)

    const result = await testConnection(protocol)

    expect(result.error).toContain('{"error":"gateway is warming up"}')
  })

  it.each(PROTOCOLS)('%s: the cut never splits a character outside the basic plane', async protocol => {
    respondWith(502, '\u{1F600}'.repeat(1_500))

    const result = await testConnection(protocol)

    expect(result.error).toContain('\u{1F600}…')
    expect(result.error).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })

  it.each(PROTOCOLS)('%s: a long non-JSON 200 reply shows its start and is cut to the shared limit', async protocol => {
    respondWith(200, HTML_PAGE)

    const result = await testConnection(protocol)

    expect(result.success).toBe(false)
    expect(result.error).toContain('HTTP 200')
    expect(result.error).toContain(`${HTML_PAGE.slice(0, SHOWN_LIMIT - 1)}…`)
    expect(result.error).not.toContain(HTML_PAGE.slice(0, SHOWN_LIMIT))
  })

  it.each(PROTOCOLS)('%s: a 200 JSON reply that is not an object is shown as returned', async protocol => {
    respondWith(200, '["relay maintenance"]')

    const result = await testConnection(protocol)

    expect(result.error).toContain('HTTP 200')
    expect(result.error).toContain('["relay maintenance"]')
  })

  it.each(PROTOCOLS)('%s: an overlong upstream error is itself cut to the shared limit', async protocol => {
    const message = 'q'.repeat(5_000)
    respondWith(400, JSON.stringify({ padding: 'p'.repeat(10_000), error: message }))

    const result = await testConnection(protocol)

    expect(result.error).toContain(`${message.slice(0, SHOWN_LIMIT - 1)}…`)
    expect(result.error).not.toContain(message.slice(0, SHOWN_LIMIT))
  })

  it.each(PROTOCOLS)('%s: a 200 reply carrying an error shows the upstream error even behind long fields', async protocol => {
    respondWith(200, JSON.stringify(errorJson(protocol, 'upstream says the quota for relay-model is used up')))

    const result = await testConnection(protocol)

    expect(result.success).toBe(false)
    expect(result.error).toContain('HTTP 200')
    expect(result.error).toContain('upstream says the quota for relay-model is used up')
    expect(result.error).not.toContain('ppppp')
  })

  it('openai-responses: a failed response without an error object still shows what the service returned', async () => {
    respondWith(200, JSON.stringify({ id: 'resp_2', status: 'failed', error: null, output: [] }))

    const result = await testConnection('openai-responses')

    expect(result.error).toContain('HTTP 200')
    expect(result.error).toContain('"status":"failed"')
  })

  it.each(PROTOCOLS)('%s: a short reply is shown unchanged', async protocol => {
    respondWith(401, '{"error":"invalid api key"}')

    const result = await testConnection(protocol)

    expect(result.error).toContain('HTTP 401')
    expect(result.error).toContain('{"error":"invalid api key"}')
  })
})

const ERROR_SHAPES: Array<{ shape: string; error?: unknown; fails: boolean; detail: string | null }> = [
  { shape: 'missing', fails: false, detail: null },
  { shape: 'null', error: null, fails: false, detail: null },
  { shape: 'false', error: false, fails: false, detail: null },
  { shape: 'zero', error: 0, fails: false, detail: null },
  { shape: 'empty string', error: '', fails: false, detail: null },
  { shape: 'blank string', error: ' \n\t ', fails: false, detail: null },
  { shape: 'empty object', error: {}, fails: false, detail: null },
  { shape: 'empty list', error: [], fails: false, detail: null },
  { shape: 'text', error: '  relay token expired  ', fails: true, detail: 'relay token expired' },
  { shape: 'true', error: true, fails: true, detail: null },
  { shape: 'number', error: 429, fails: true, detail: null },
  { shape: 'object', error: { code: 'quota_exceeded', message: 'quota used up' }, fails: true, detail: '{"code":"quota_exceeded","message":"quota used up"}' },
  { shape: 'list', error: ['quota exceeded'], fails: true, detail: '["quota exceeded"]' },
]

const ERROR_SHAPE_CASES = PROTOCOLS.flatMap(protocol => ERROR_SHAPES.flatMap(row =>
  [200, 502].flatMap(status => [false, true].map(long => ({ protocol, status, long, ...row })))))

describe('the error field decides failure and what the connection test shows', () => {
  it.each(ERROR_SHAPE_CASES)('$protocol: HTTP $status, error $shape, long reply $long', async ({ protocol, status, long, fails, detail, ...row }) => {
    const reply = { ...(long ? { padding: 'p'.repeat(10_000) } : {}), ...SUCCESS_REPLY[protocol], ...('error' in row ? { error: row.error } : {}) }
    const body = JSON.stringify(reply)
    respondWith(status, body)

    const result = await testConnection(protocol)

    if (status === 200 && !fails) {
      expect(result).toEqual({ success: true })
      return
    }
    expect(result.success).toBe(false)
    expect(result.error).toContain(`HTTP ${status}`)
    if (!long) expect(result.error).toContain(body)
    else if (detail === null) expect(result.error).toContain(`${body.slice(0, SHOWN_LIMIT - 1)}…`)
    else {
      expect(result.error).toContain(detail)
      expect(result.error).not.toContain('ppppp')
    }
  })
})

describe('a long reply whose error is only a flag or a status code shows the reply', () => {
  it.each(PROTOCOLS.flatMap(protocol => [true, 429].map(error => ({ protocol, error }))))('$protocol: error $error', async ({ protocol, error }) => {
    respondWith(429, JSON.stringify({ message: 'relay quota for relay-model is used up', error, padding: 'p'.repeat(10_000) }))

    const result = await testConnection(protocol)

    expect(result.error).toContain('HTTP 429')
    expect(result.error).toContain('relay quota for relay-model is used up')
  })
})

describe('the connection test never shows an API key the service echoes back', () => {
  const PROFILE_KEY = 'relay-token-7f3a9c2e'
  const OPENAI_SHAPED_KEY = ['sk', 'proj', 'Q9xL_m2Vt', '7RbK4wPz8_NcY1sDf', 'Hj3'].join('-')
  const ANTHROPIC_SHAPED_KEY = ['sk', 'ant', 'api03', 'h7Gk2Lm9Pq4Rs8Tv1Wx5Yz3'].join('-')
  const GOOGLE_SHAPED_KEY = ['AIza', 'SyD4kX9mL2pQ7rT1', 'vW8yZ3bN6cF0gH5jK2s'].join('')

  it.each(PROTOCOLS)('%s: the profile key in a short reply is hidden and the rest stays', async protocol => {
    respondWith(401, `{"error":"token ${PROFILE_KEY} is not valid for this relay"}`)

    const result = await testConnection(protocol, PROFILE_KEY)

    expect(result.error).toContain('HTTP 401')
    expect(result.error).toContain('is not valid for this relay')
  })

  it.each(PROTOCOLS)('%s: the profile key inside a long upstream error is hidden', async protocol => {
    respondWith(400, JSON.stringify(errorJson(protocol, `bad token ${PROFILE_KEY}`)))

    const result = await testConnection(protocol, PROFILE_KEY)

    expect(result.error).toContain('bad token')
  })

  it.each(PROTOCOLS)('%s: a profile key across the cut leaves no part of it behind', async protocol => {
    respondWith(502, `${'x'.repeat(SHOWN_LIMIT - 8)}${PROFILE_KEY}${'y'.repeat(100)}`)

    const result = await testConnection(protocol, PROFILE_KEY)

    expect(result.error).not.toContain(PROFILE_KEY.slice(0, 7))
  })

  it.each(PROTOCOLS)('%s: sk- and AIza key shapes from other accounts are hidden', async protocol => {
    const keys = [OPENAI_SHAPED_KEY, ANTHROPIC_SHAPED_KEY, GOOGLE_SHAPED_KEY]
    respondWith(401, `{"error":"keys seen: ${keys.join(', ')}"}`)

    const result = await testConnection(protocol)

    expect(result.error).toContain('keys seen')
    for (const key of keys) {
      expect(result.error).not.toContain(key.slice(0, 12))
      expect(result.error).not.toContain(key.slice(-10))
    }
  })

  it.each(PROTOCOLS)('%s: sk- text without digits and a short AIza word stay', async protocol => {
    const message = 'sk-model-not-found-for-this-request; risk-assessment-failed-at-gateway-node; AIzaNotAKey'
    respondWith(400, `{"error":"${message}"}`)

    const result = await testConnection(protocol)

    expect(result.error).toContain(message)
  })

  it.each(PROTOCOLS.flatMap(protocol => ['', '   '].map(apiKey => ({ protocol, apiKey }))))('$protocol: an empty key "$apiKey" leaves the reply as returned', async ({ protocol, apiKey }) => {
    const handler = mocks.handlers.get('llm:test-connection')!
    respondWith(404, '{"error":"model qwen not found, try ollama pull qwen"}')

    const result = rendered(await handler({}, modelFor(protocol, apiKey)) as { success: boolean; error?: string }, 'zh-CN')

    expect(result.error).toContain('{"error":"model qwen not found, try ollama pull qwen"}')
  })

  it.each(PROTOCOLS)('%s: a short profile key is hidden wherever it appears', async protocol => {
    respondWith(401, '{"error":"key x7k9 rejected;\\nx7k9 again, api_key_x7k9"}')

    const result = await testConnection(protocol, 'x7k9')

    expect(result.error).toContain('rejected')
  })

  it.each(PROTOCOLS)('%s: a numeric profile key echoed as a JSON number is hidden', async protocol => {
    respondWith(401, '{"error":{"message":"bad key","key":12345678901}}')

    const result = await testConnection(protocol, '12345678901')

    expect(result.error).toContain('bad key')
  })

  it.each(PROTOCOLS)('%s: a numeric profile key that is the whole error field is hidden', async protocol => {
    respondWith(401, '{"error":12345678}')

    const result = await testConnection(protocol, '12345678')

    expect(result.error).toContain('HTTP 401')
  })

  it.each(PROTOCOLS)('%s: overlapping copies of a profile key leave no part of either behind', async protocol => {
    respondWith(401, '{"error":"keys relay7relay7relay rejected"}')

    const result = await testConnection(protocol, 'relay7relay')

    expect(result.error).toContain('rejected')
    expect(result.error).not.toContain('7relay')
  })

  it.each(PROTOCOLS)('%s: a deeply nested reply with a repeated field still reports and hides the key', async protocol => {
    respondWith(502, `{"error":"x","error":"token ${PROFILE_KEY}","debug":${'['.repeat(50_000)}${']'.repeat(50_000)}}`)

    const result = await testConnection(protocol, PROFILE_KEY)

    expect(result.error).toContain('HTTP 502')
    expect(result.error).toContain('token')
  })

  it.each(PROTOCOLS)('%s: a profile key saved with surrounding spaces is still hidden', async protocol => {
    respondWith(401, `{"error":"token ${PROFILE_KEY} rejected"}`)

    const result = await testConnection(protocol, `  ${PROFILE_KEY}  `)

    expect(result.error).toContain('rejected')
    expect(result.error).not.toContain(PROFILE_KEY)
  })

  it.each(PROTOCOLS)('%s: a saved key that is only the start of an echoed key hides the whole echoed key', async protocol => {
    const echoed = ANTHROPIC_SHAPED_KEY
    respondWith(401, `{"error":"key ${echoed} rejected"}`)

    const result = await testConnection(protocol, 'sk-ant-api03')

    expect(result.error).toContain('rejected')
    expect(result.error).not.toContain(echoed.slice(-10))
  })

  it.each(PROTOCOLS)('%s: a profile key that contains a common key shape is hidden whole', async protocol => {
    const key = ['relay', 'sk', 'proj', 'Q9xL2Vt7RbK4wPz8NcY1', 'tail7'].join('-')
    respondWith(401, `{"error":"key ${key} rejected"}`)

    const result = await testConnection(protocol, key)

    expect(result.error).toContain('rejected')
    expect(result.error).not.toContain('relay-')
    expect(result.error).not.toContain('tail7')
  })

  it.each(PROTOCOLS)('%s: a profile key with a quote is hidden as a JSON encoder escapes it', async protocol => {
    const key = 'relay"token-7f3a9c2e'
    respondWith(401, JSON.stringify({ error: `bad token ${key}` }))

    const result = await testConnection(protocol, key)

    expect(result.error).toContain('bad token')
    expect(result.error).not.toContain('token-7f3a9c2e')
  })

  it.each(PROTOCOLS)('%s: a profile key with every slash escaped as a JSON encoder may write it is hidden', async protocol => {
    const key = 'relay/token-7f3a9c2e'
    respondWith(401, `{"error":"bad token relay\\/token-7f3a9c2e"}`)

    const result = await testConnection(protocol, key)

    expect(result.error).toContain('bad token')
    expect(result.error).not.toContain('token-7f3a9c2e')
  })

  it.each(PROTOCOLS)('%s: a common key shape right after an underscore is hidden', async protocol => {
    const key = OPENAI_SHAPED_KEY
    respondWith(401, `api_key_${key} rejected`)

    const result = await testConnection(protocol)

    expect(result.error).toContain('rejected')
    expect(result.error).not.toContain(key.slice(-10))
  })

  it('a reply repeating the profile key many times is reported with every copy hidden', async () => {
    respondWith(401, `${PROFILE_KEY} `.repeat(200_000))

    const result = await testConnection('openai', PROFILE_KEY)

    expect(result.error).toContain('HTTP 401')
    expect(result.error).not.toContain(PROFILE_KEY.slice(0, 7))
  })

  it('a huge reply of repeated key prefixes is still reported', async () => {
    respondWith(502, 'sk-'.repeat(100_000))

    const result = await testConnection('openai')

    expect(result.error).toContain('HTTP 502')
  })

  it.each(PROTOCOLS)('%s: a key right after an escaped line break in a raw JSON reply is hidden', async protocol => {
    const keys = [OPENAI_SHAPED_KEY, GOOGLE_SHAPED_KEY]
    respondWith(401, JSON.stringify({ error: `bad key:
${keys[0]}	${keys[1]}x7k9` }))

    const handler = mocks.handlers.get('llm:test-connection')!
    const result = rendered(await handler({}, modelFor(protocol, 'x7k9')) as { success: boolean; error?: string }, 'zh-CN')

    expect(result.error).toContain('bad key')
    for (const key of keys) expect(result.error).not.toContain(key.slice(-10))
    expect(result.error).not.toContain('x7k9')
  })

  it('openai-responses: a failed response without an error object hides the profile key', async () => {
    respondWith(200, JSON.stringify({ id: 'resp_3', status: 'failed', error: null, output: [], note: `relay rejected ${PROFILE_KEY}` }))

    const result = await testConnection('openai-responses', PROFILE_KEY)

    expect(result.error).toContain('relay rejected')
  })
})
