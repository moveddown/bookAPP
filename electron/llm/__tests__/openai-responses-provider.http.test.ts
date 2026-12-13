import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OpenAIResponsesProvider, resolveOpenAIResponsesUrl } from '../openai-responses-provider'
import { LLMFactory } from '../llm-factory'
import { MAX_STREAM_EVENT_CHARS } from '../anthropic-provider'
import type { ModelProfile } from '../../../src/shared/ipc-channels'

interface Captured { method?: string; url?: string; headers: IncomingMessage['headers']; body: string }

const servers: Server[] = []

async function listen(handler: (req: IncomingMessage, res: ServerResponse, captured: Captured) => void) {
  const requests: Captured[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const captured = { method: req.method, url: req.url, headers: req.headers, body }
      requests.push(captured)
      handler(req, res, captured)
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { origin: `http://127.0.0.1:${port}`, requests, server }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
})

function profile(baseUrl: string): ModelProfile {
  return {
    id: 'responses-http', name: 'Responses HTTP', provider: 'custom', protocol: 'openai-responses',
    modelName: 'gpt-5.5', apiKey: 'sk-local-test', baseUrl, temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
  }
}

function event(type: string, payload: Record<string, unknown> = {}): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
}

const usage = { input_tokens: 7, output_tokens: 5, total_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 2 } }

function message(text: string) {
  return { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
}

function sendJson(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function streamCallbacks() {
  return { onChunk: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onReasoning: vi.fn(), onUsageEvidence: vi.fn() }
}

async function streamFrom(frames: string[], visibleOnly = true) {
  const upstream = await listen((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(frames.join(''))
  })
  const callbacks = streamCallbacks()
  await new OpenAIResponsesProvider().generateStream(profile(upstream.origin), [{ role: 'user', content: '写正文' }], {
    temperature: 0.7, maxTokens: 256, signal: new AbortController().signal, visibleOnly, ...callbacks,
  })
  return { callbacks, upstream }
}

describe('resolveOpenAIResponsesUrl', () => {
  it.each([
    ['https://relay.example/v1', 'https://relay.example/v1/responses'],
    ['https://relay.example', 'https://relay.example/v1/responses'],
    ['https://relay.example/', 'https://relay.example/v1/responses'],
    ['https://relay.example/v1/responses', 'https://relay.example/v1/responses'],
    ['https://relay.example/v1/chat/completions', 'https://relay.example/v1/responses'],
    ['https://relay.example/openai/v1/', 'https://relay.example/openai/v1/responses'],
    ['https://relay.example/responses', 'https://relay.example/responses'],
    ['https://relay.example/openai/responses', 'https://relay.example/openai/responses'],
  ])('%s → %s', (baseUrl, expected) => {
    expect(resolveOpenAIResponsesUrl(baseUrl)).toBe(expected)
  })
})

describe('OpenAIResponsesProvider against a local Responses server', () => {
  it('routes the openai-responses protocol to {base}/v1/responses with instructions, input, store:false and max_output_tokens', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 200, {
      status: 'completed',
      output: [{ type: 'reasoning', summary: [] }, message('正文')],
      usage,
    }))

    const model = profile(upstream.origin)
    const response = await LLMFactory.getProvider(model).generate(model, [
      { role: 'system', content: '你是小说作者' },
      { role: 'user', content: '写正文' },
      { role: 'assistant', content: '上一段' },
      { role: 'user', content: '继续' },
    ], { temperature: 0.5, maxTokens: 512 })

    expect(response).toEqual({ success: true, content: '正文', finishReason: 'stop', usage: { promptTokens: 7, completionTokens: 5, totalTokens: 12 } })
    expect(upstream.requests).toHaveLength(1)
    const [request] = upstream.requests
    expect(request.method).toBe('POST')
    expect(request.url).toBe('/v1/responses')
    expect(request.headers.authorization).toBe('Bearer sk-local-test')
    expect(JSON.parse(request.body)).toEqual({
      model: 'gpt-5.5', instructions: '你是小说作者', store: false, stream: false, max_output_tokens: 512, temperature: 0.5,
      input: [{ role: 'user', content: '写正文' }, { role: 'assistant', content: '上一段' }, { role: 'user', content: '继续' }],
    })
  })

  it('sends JSON mode as text.format, reasoning effort as reasoning.effort, and exactly the reserved output limit', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 200, { status: 'completed', output: [message('{}')] }))

    await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '只回 JSON' }], {
      temperature: undefined, maxTokens: 4, responseFormat: { type: 'json_object' },
      reasoning: { adapter: 'openai-reasoning-effort', reasoningEffort: 'high' },
    })

    const body = JSON.parse(upstream.requests[0].body)
    expect(body).toMatchObject({ text: { format: { type: 'json_object' } }, reasoning: { effort: 'high' }, max_output_tokens: 4 })
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('instructions')
  })

  it.each([
    ['max_output_tokens', 'length'],
    ['content_filter', 'content_filter'],
  ])('reports an incomplete response cut by %s as %s', async (reason, finishReason) => {
    const upstream = await listen((_req, res) => sendJson(res, 200, {
      status: 'incomplete', incomplete_details: { reason }, output: [message('半句')],
    }))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, content: '半句', finishReason, error: 'LLM_RESPONSE_INCOMPLETE' })
  })

  it('maps a refusal to content_filter and keeps the refusal out of the prose', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 200, {
      status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: '不能写' }] }],
    }))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, content: '', finishReason: 'content_filter' })
  })

  it('skips malformed output items and keeps the well-formed text', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 200, {
      status: 'completed',
      output: [null, 'x', { type: 'message', content: 'not-a-list' }, { type: 'message', content: [null, { type: 'output_text', text: 3 }] }, message('好的正文')],
    }))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: true, content: '好的正文', finishReason: 'stop' })
  })

  it.each([
    ['an empty object', {}],
    ['an error object', { error: { message: 'upstream failed' } }],
    ['output without a status', { output: [message('来历不明')] }],
    ['a non-object', ['x']],
  ])('does not report success for a 200 body that is %s', async (_name, body) => {
    const upstream = await listen((_req, res) => sendJson(res, 200, body))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response.success).toBe(false)
  })

  it('returns the HTTP failure for a rejected request', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 401, { error: { message: 'bad key' } }))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, finishReason: 'error', error: 'LLM_REQUEST_FAILED', httpFailure: { status: 401 } })
  })

  it('retries once without temperature when the model rejects it, then stops sending it to that model', async () => {
    const upstream = await listen((_req, res, captured) => {
      if ('temperature' in JSON.parse(captured.body)) {
        sendJson(res, 400, { error: { message: "Unsupported parameter: 'temperature' is not supported with this model.", type: 'invalid_request_error', param: 'temperature', code: 'unsupported_parameter' } })
        return
      }
      sendJson(res, 200, { status: 'completed', output: [message('正文')] })
    })
    const model = { ...profile(upstream.origin), modelName: 'reasoning-only-model' }

    const first = await new OpenAIResponsesProvider().generate(model, [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })
    const second = await new OpenAIResponsesProvider().generate(model, [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(first).toMatchObject({ success: true, content: '正文' })
    expect(second).toMatchObject({ success: true, content: '正文' })
    expect(upstream.requests.map(request => 'temperature' in JSON.parse(request.body))).toEqual([true, false, false])
  })

  it('retries a stream without temperature when the model rejects it and streams the retried response', async () => {
    const upstream = await listen((_req, res, captured) => {
      if ('temperature' in JSON.parse(captured.body)) {
        sendJson(res, 400, { error: { message: 'Unsupported parameter', type: 'invalid_request_error', param: 'temperature', code: 'unsupported_parameter' } })
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end([event('response.output_text.delta', { delta: '正文' }), event('response.completed', { response: { status: 'completed' } })].join(''))
    })
    const callbacks = streamCallbacks()

    await new OpenAIResponsesProvider().generateStream({ ...profile(upstream.origin), modelName: 'stream-reasoning-model' }, [{ role: 'user', content: '写' }], {
      temperature: 0.7, maxTokens: 64, signal: new AbortController().signal, visibleOnly: true, ...callbacks,
    })

    expect(callbacks.onError).not.toHaveBeenCalled()
    expect(callbacks.onDone).toHaveBeenCalledWith('正文', undefined, 'stop')
    expect(upstream.requests.map(request => 'temperature' in JSON.parse(request.body))).toEqual([true, false])
  })

  it('streams text deltas, routes reasoning summaries to the reasoning channel and reports usage from response.completed', async () => {
    const full = [
      event('response.created', { response: { status: 'in_progress' } }),
      event('response.reasoning_summary_text.delta', { delta: '先想想' }),
      event('response.output_text.delta', { delta: '第一句。' }),
      event('response.output_text.delta', { delta: '第二句。' }),
      event('response.output_text.done', { text: '第一句。第二句。' }),
      event('response.completed', { response: { status: 'completed', output: [message('第一句。第二句。')], usage } }),
    ].join('')
    const bytes = Buffer.from(full, 'utf8')
    const upstream = await listen(async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let offset = 0; offset < bytes.length; offset += 7) {
        res.write(bytes.subarray(offset, offset + 7))
        await wait(1)
      }
      res.end()
    })

    const callbacks = streamCallbacks()
    await new OpenAIResponsesProvider().generateStream(profile(upstream.origin), [{ role: 'user', content: '写正文' }], {
      temperature: 0.7, maxTokens: 256, signal: new AbortController().signal, visibleOnly: true, ...callbacks,
    })

    expect(callbacks.onError).not.toHaveBeenCalled()
    expect(callbacks.onDone).toHaveBeenCalledWith('第一句。第二句。', { promptTokens: 7, completionTokens: 5, totalTokens: 12 }, 'stop')
    expect(callbacks.onChunk.mock.calls.map(([chunk]) => chunk).join('')).toBe('第一句。第二句。')
    expect(callbacks.onReasoning.mock.calls.map(([chunk]) => chunk).join('')).toBe('先想想')
    expect(callbacks.onUsageEvidence).toHaveBeenCalledWith({
      usage: { promptTokens: 7, completionTokens: 5, totalTokens: 12 }, reasoningTokens: 2,
      accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'openai-responses',
    })
    expect(upstream.requests[0].url).toBe('/v1/responses')
    expect(JSON.parse(upstream.requests[0].body)).toMatchObject({ stream: true, store: false, max_output_tokens: 256 })
  })

  it('wraps reasoning in think tags for the raw stream and strips it from the final text', async () => {
    const { callbacks } = await streamFrom([
      event('response.reasoning_text.delta', { delta: '推理' }),
      event('response.output_text.delta', { delta: '正文' }),
      event('response.completed', { response: { status: 'completed', usage } }),
    ], false)

    expect(callbacks.onChunk.mock.calls.map(([chunk]) => chunk).join('')).toBe('<think>\n推理\n</think>\n\n正文')
    expect(callbacks.onDone).toHaveBeenCalledWith('正文', expect.anything(), 'stop')
  })

  it.each([
    ['max_output_tokens', 'length'],
    ['content_filter', 'content_filter'],
  ])('finishes a response.incomplete stream cut by %s as %s', async (reason, finishReason) => {
    const { callbacks } = await streamFrom([
      event('response.output_text.delta', { delta: '半句' }),
      event('response.incomplete', { response: { status: 'incomplete', incomplete_details: { reason }, usage } }),
    ])

    expect(callbacks.onError).not.toHaveBeenCalled()
    expect(callbacks.onDone).toHaveBeenCalledWith('半句', { promptTokens: 7, completionTokens: 5, totalTokens: 12 }, finishReason)
  })

  it.each([
    ['response.incomplete without a response', event('response.incomplete'), 'unknown'],
    ['response.incomplete without a status', event('response.incomplete', { response: { incomplete_details: { reason: 'max_output_tokens' } } }), 'length'],
    ['response.completed without a response', event('response.completed'), 'stop'],
  ])('takes the finish state from the event type for %s', async (_name, frame, finishReason) => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: '半句' }), frame])

    expect(callbacks.onDone).toHaveBeenCalledWith('半句', undefined, finishReason)
  })

  it.each([
    ['response.failed', event('response.failed', { response: { status: 'failed', error: { code: 'server_error', message: 'boom' } } })],
    ['top-level error event', event('error', { code: 'server_error', message: 'boom', param: null })],
    ['relay error object', `data: ${JSON.stringify({ error: { message: 'boom' } })}\n\n`],
  ])('fails the stream with a provider error on %s', async (_name, frame) => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: '半句' }), frame])

    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledWith('LLM_STREAM_PROVIDER_ERROR', '半句', undefined)
  })

  it('reports an incomplete stream when the server closes before a terminal event', async () => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: '半句' })])

    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledWith('LLM_STREAM_INCOMPLETE', '半句', undefined)
  })

  it('fails on a text delta that is not a string', async () => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: 3 })])

    expect(callbacks.onError).toHaveBeenCalledWith('LLM_STREAM_INVALID', undefined, undefined)
  })

  it('reports an HTTP error before streaming as a request failure', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 503, { error: { message: 'busy' } }))
    const callbacks = streamCallbacks()
    await new OpenAIResponsesProvider().generateStream(profile(upstream.origin), [{ role: 'user', content: '写' }], {
      temperature: 0.7, maxTokens: 64, signal: new AbortController().signal, ...callbacks,
    })

    expect(callbacks.onError).toHaveBeenCalledWith('LLM_REQUEST_FAILED', undefined, undefined)
  })

  it('aborts the request when generation is cancelled mid-stream and never completes', async () => {
    let closed!: () => void
    const connectionClosed = new Promise<void>(resolve => { closed = resolve })
    const upstream = await listen((_req, res) => {
      res.on('close', () => closed())
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(event('response.output_text.delta', { delta: '写到一半' }))
    })

    const controller = new AbortController()
    const callbacks = streamCallbacks()
    callbacks.onChunk.mockImplementation(() => controller.abort())
    await new OpenAIResponsesProvider().generateStream(profile(upstream.origin), [{ role: 'user', content: '写正文' }], {
      temperature: 0.7, maxTokens: 256, signal: controller.signal, ...callbacks,
    })

    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledTimes(1)
    expect(callbacks.onError.mock.calls[0][0]).toBe('LLM_CANCELLED')
    await connectionClosed
  })

  it.each([
    ['generate', async (model: ModelProfile) => {
      await expect(new OpenAIResponsesProvider().generate(model, [{ role: 'user', content: '写正文' }], { temperature: 0.7, maxTokens: 64 }))
        .rejects.toThrow('fetch failed')
    }],
    ['generateStream', async (model: ModelProfile) => {
      await new OpenAIResponsesProvider().generateStream(model, [{ role: 'user', content: '写正文' }], {
        temperature: 0.7, maxTokens: 64, signal: new AbortController().signal, ...streamCallbacks(),
      })
    }],
  ])('%s never sends the key or the prompt to another origin the endpoint redirects to', async (_name, call) => {
    const elsewhere = await listen((_req, res) => sendJson(res, 200, { status: 'completed', output: [message('x')] }))
    const configured = await listen((_req, res) => {
      res.writeHead(307, { Location: `${elsewhere.origin}/v1/responses` })
      res.end()
    })

    await call(profile(configured.origin))

    expect(configured.requests).toHaveLength(1)
    expect(elsewhere.requests).toEqual([])
  })
})

describe('OpenAIResponsesProvider review round 1', () => {
  it('keeps temperature for a request whose reasoning setting differs from the one that was rejected', async () => {
    const upstream = await listen((_req, res, captured) => {
      const body = JSON.parse(captured.body)
      if ('temperature' in body && body.reasoning?.effort !== 'none') {
        sendJson(res, 400, { error: { message: 'Unsupported parameter', type: 'invalid_request_error', param: 'temperature', code: 'unsupported_parameter' } })
        return
      }
      sendJson(res, 200, { status: 'completed', output: [message('正文')] })
    })
    const model = { ...profile(upstream.origin), modelName: 'effort-scoped-model' }

    await new OpenAIResponsesProvider().generate(model, [{ role: 'user', content: '写' }], {
      temperature: 0.7, maxTokens: 64, reasoning: { adapter: 'openai-reasoning-effort', reasoningEffort: 'high' },
    })
    await new OpenAIResponsesProvider().generate(model, [{ role: 'user', content: '写' }], {
      temperature: 0.7, maxTokens: 64, reasoning: { adapter: 'openai-reasoning-effort', reasoningEffort: 'none' },
    })

    expect(upstream.requests.map(request => 'temperature' in JSON.parse(request.body))).toEqual([true, false, true])
  })

  it('reports an out-of-range temperature instead of silently dropping it', async () => {
    const upstream = await listen((_req, res) => sendJson(res, 400, {
      error: { message: 'Invalid temperature', type: 'invalid_request_error', param: 'temperature', code: 'decimal_above_max_value' },
    }))

    const response = await new OpenAIResponsesProvider().generate({ ...profile(upstream.origin), modelName: 'range-model' }, [{ role: 'user', content: '写' }], { temperature: 3, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, error: 'LLM_REQUEST_FAILED', httpFailure: { status: 400 } })
    expect(upstream.requests).toHaveLength(1)
  })

  it('reports a 200 body that is not JSON as the endpoint reply', async () => {
    const upstream = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html>gateway</html>')
    })

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, error: 'LLM_REQUEST_FAILED', httpFailure: { status: 200, body: '<html>gateway</html>' } })
  })

  it.each([
    ['response.incomplete whose response says completed', event('response.incomplete', { response: { status: 'completed', usage } })],
    ['response.completed whose response says incomplete', event('response.completed', { response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage } })],
  ])('does not finish %s as a normal stop', async (_name, frame) => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: '半句' }), frame])

    expect(callbacks.onDone).toHaveBeenCalledTimes(1)
    expect(callbacks.onDone.mock.calls[0][2]).not.toBe('stop')
  })

  it.each([
    ['a failed status', event('response.completed', { response: { status: 'failed', error: { message: 'boom' } } })],
    ['an error object', event('response.completed', { response: { status: 'completed', error: { message: 'boom' } } })],
  ])('fails the stream when the terminal response carries %s', async (_name, frame) => {
    const { callbacks } = await streamFrom([event('response.output_text.delta', { delta: '半句' }), frame])

    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledWith('LLM_STREAM_PROVIDER_ERROR', '半句', undefined)
  })

  it.each([
    ['only in the terminal response', [], '完整正文。'],
    ['beyond the last delta', [event('response.output_text.delta', { delta: '完整' })], '完整正文。'],
    ['matching the deltas', [event('response.output_text.delta', { delta: '完整正文。' })], '完整正文。'],
  ])('returns the text that arrives %s', async (_name, deltas, expected) => {
    const { callbacks } = await streamFrom([...deltas, event('response.completed', { response: { status: 'completed', output: [message('完整正文。')] } })])

    expect(callbacks.onDone).toHaveBeenCalledWith(expected, undefined, 'stop')
    expect(callbacks.onChunk.mock.calls.map(([chunk]) => chunk).join('')).toBe(expected)
  })

  it('stops at cancellation even when later events arrive in the same read', async () => {
    const upstream = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end([
        event('response.output_text.delta', { delta: '一' }),
        event('response.output_text.delta', { delta: '二' }),
        event('response.completed', { response: { status: 'completed' } }),
      ].join(''))
    })
    const controller = new AbortController()
    const callbacks = streamCallbacks()
    callbacks.onChunk.mockImplementation(() => controller.abort())

    await new OpenAIResponsesProvider().generateStream(profile(upstream.origin), [{ role: 'user', content: '写' }], {
      temperature: 0.7, maxTokens: 64, signal: controller.signal, visibleOnly: true, ...callbacks,
    })

    expect(callbacks.onChunk).toHaveBeenCalledTimes(1)
    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError.mock.calls[0][0]).toBe('LLM_CANCELLED')
  })

  it('surfaces a failure to read a rejected request body instead of reusing the consumed response', async () => {
    const upstream = await listen((_req, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Content-Length': '500' })
      res.write('{"error":')
      setTimeout(() => res.destroy(), 20)
    })

    await expect(new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 }))
      .rejects.not.toThrow('Body is unusable')
  })

  it.each([
    ['a single line', [event('response.output_text.delta', { delta: 'x'.repeat(MAX_STREAM_EVENT_CHARS + 1) })]],
    ['data lines joined into one event', [`data: {"type":"response.output_text.delta","delta":"${'x'.repeat(MAX_STREAM_EVENT_CHARS - 100)}"\n${Array.from({ length: 60 }, () => 'data:').join('\n')}\ndata: }\n\n`]],
  ])('fails the stream when %s grows beyond the retention bound', async (_name, frames) => {
    const { callbacks } = await streamFrom([...frames, event('response.completed', { response: { status: 'completed' } })])

    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledWith('LLM_STREAM_INVALID', undefined, undefined)
  })

  it.each([
    ['a completed status with an error object', { status: 'completed', output: [message('正文')], error: { message: 'boom' } }],
    ['only an error object', { error: { message: 'boom' } }],
    ['a failed status', { status: 'failed', error: { message: 'boom' } }],
  ])('reports a 200 body with %s as a failed request', async (_name, body) => {
    const upstream = await listen((_req, res) => sendJson(res, 200, body))

    const response = await new OpenAIResponsesProvider().generate(profile(upstream.origin), [{ role: 'user', content: '写' }], { temperature: 0.7, maxTokens: 64 })

    expect(response).toMatchObject({ success: false, finishReason: 'error', error: 'LLM_REQUEST_FAILED' })
  })

  it('keeps a streamed refusal out of the prose and finishes as content_filter', async () => {
    const { callbacks } = await streamFrom([
      event('response.refusal.delta', { delta: '不能写' }),
      event('response.completed', { response: { status: 'completed' } }),
    ])

    expect(callbacks.onChunk).not.toHaveBeenCalled()
    expect(callbacks.onDone).toHaveBeenCalledWith('', undefined, 'content_filter')
  })
})
