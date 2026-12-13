import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnthropicProvider } from '../../llm/anthropic-provider'
import { GeminiProvider } from '../../llm/gemini-provider'
import { OpenAIProvider } from '../../llm/openai-provider'
import { OpenAIResponsesProvider } from '../../llm/openai-responses-provider'
import type { ILLMProvider } from '../../llm/provider.interface'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { providerStreamFailureCode } from '../main-generation-owner'

const openAIModel: ModelProfile = {
  id: 'openai-test', name: 'OpenAI Test', provider: 'custom', protocol: 'openai', modelName: 'test-model',
  apiKey: 'test-key', baseUrl: 'https://api.example.com/v1', temperature: 0.7, maxTokens: 512, purposes: ['generation'],
}
const geminiModel: ModelProfile = { ...openAIModel, id: 'gemini-test', provider: 'gemini', protocol: 'gemini', baseUrl: 'https://gemini.example.com' }
const responsesModel: ModelProfile = { ...openAIModel, id: 'responses-test', protocol: 'openai-responses' }
const anthropicModel: ModelProfile = { ...openAIModel, id: 'anthropic-test', provider: 'custom', protocol: 'anthropic', baseUrl: 'https://anthropic.example.com/v1' }

function streamBody(...chunks: string[]) {
  const encoder = new TextEncoder()
  const reads = chunks.map(chunk => ({ done: false, value: encoder.encode(chunk) }))
  return { getReader: () => ({
    read: vi.fn(async () => reads.shift() ?? { done: true, value: undefined }),
    cancel: vi.fn(async () => {}),
    releaseLock: vi.fn(),
  }) }
}

async function classify(provider: ILLMProvider, model: ModelProfile, response: unknown): Promise<string> {
  return classifyFetch(provider, model, vi.fn().mockResolvedValue(response))
}

async function classifyFetch(provider: ILLMProvider, model: ModelProfile, fetch: unknown): Promise<string> {
  vi.stubGlobal('fetch', fetch)
  const onError = vi.fn()
  await provider.generateStream(model, [{ role: 'user', content: 'write' }], {
    temperature: 0, maxTokens: 64, signal: new AbortController().signal, visibleOnly: true,
    onChunk: vi.fn(), onDone: vi.fn(), onError,
  })
  expect(onError).toHaveBeenCalledOnce()
  return providerStreamFailureCode(String(onError.mock.calls[0]![0]))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('main generation provider failure classification', () => {
  it('treats a missing response body as a network failure', async () => {
    await expect(classify(new OpenAIProvider(), openAIModel, { ok: true, status: 200, body: null })).resolves.toBe('NETWORK_ERROR')
    await expect(classify(new GeminiProvider(), geminiModel, { ok: true, status: 200, body: null })).resolves.toBe('NETWORK_ERROR')
  })

  it('treats a stream that ends before the completion marker as a network failure', async () => {
    const body = streamBody('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n')
    await expect(classify(new OpenAIProvider(), openAIModel, { ok: true, status: 200, body })).resolves.toBe('NETWORK_ERROR')
    const responsesBody = streamBody('data: {"type":"response.output_text.delta","delta":"半句"}\n\n')
    await expect(classify(new OpenAIResponsesProvider(), responsesModel, { ok: true, status: 200, body: responsesBody })).resolves.toBe('NETWORK_ERROR')
  })

  it('treats a damaged stream as a provider failure', async () => {
    const body = streamBody('data: {not json}\n\n')
    await expect(classify(new OpenAIProvider(), openAIModel, { ok: true, status: 200, body })).resolves.toBe('GENERATION_PROVIDER_FAILED')
    await expect(classify(new OpenAIResponsesProvider(), responsesModel, { ok: true, status: 200, body: streamBody('data: {not json}\n\n') })).resolves.toBe('GENERATION_PROVIDER_FAILED')
  })

  it('treats an HTTP error as a provider failure', async () => {
    const response = { ok: false, status: 500, body: streamBody() }
    await expect(classify(new OpenAIProvider(), openAIModel, response)).resolves.toBe('GENERATION_PROVIDER_FAILED')
    await expect(classify(new GeminiProvider(), geminiModel, { ...response, text: async () => 'boom' })).resolves.toBe('GENERATION_PROVIDER_FAILED')
  })

  const connectFailure = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }) })
  const readFailure = () => new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) })
  const providers = [['OpenAI', new OpenAIProvider(), openAIModel], ['Gemini', new GeminiProvider(), geminiModel],
    ['OpenAI Responses', new OpenAIResponsesProvider(), responsesModel]] as const

  it.each(providers)('treats a rejected %s request as a network failure', async (_name, provider, model) => {
    await expect(classifyFetch(provider, model, vi.fn().mockRejectedValue(connectFailure()))).resolves.toBe('NETWORK_ERROR')
  })

  it.each(providers)('treats a %s stream that is cut while reading as a network failure', async (_name, provider, model) => {
    const body = { getReader: () => ({ read: vi.fn().mockRejectedValue(readFailure()), cancel: vi.fn(async () => {}), releaseLock: vi.fn() }) }
    await expect(classify(provider, model, { ok: true, status: 200, body })).resolves.toBe('NETWORK_ERROR')
  })

  it.each(providers)('keeps a %s request that could not be built as a provider failure', async (_name, provider, model) => {
    const invalidHeader = new TypeError('Cannot convert argument to a ByteString because the character at index 7 has a value of 20013 which is greater than 255.')
    await expect(classifyFetch(provider, model, vi.fn().mockRejectedValue(invalidHeader))).resolves.toBe('GENERATION_PROVIDER_FAILED')
  })

  const everyProvider = [...providers, ['Anthropic', new AnthropicProvider(), anthropicModel]] as const
  const rejectedKey = (status: number) => new Response(JSON.stringify({ code: 20015, message: 'Invalid token' }), { status, headers: { 'content-type': 'application/json' } })

  it.each(everyProvider.flatMap(([name, provider, model]) => [401, 403].map(status => [name, status, provider, model] as const)))(
    'treats a %s HTTP %i as a rejected API key', async (_name, status, provider, model) => {
      await expect(classify(provider, model, rejectedKey(status))).resolves.toBe('GENERATION_PROVIDER_AUTH_FAILED')
    })

  it.each(everyProvider)('keeps other %s HTTP errors as provider failures', async (_name, provider, model) => {
    await expect(classify(provider, model, rejectedKey(400))).resolves.toBe('GENERATION_PROVIDER_FAILED')
    await expect(classify(provider, model, rejectedKey(429))).resolves.toBe('GENERATION_PROVIDER_FAILED')
    await expect(classify(provider, model, rejectedKey(500))).resolves.toBe('GENERATION_PROVIDER_FAILED')
  })

  it('keeps raw transport errors from the network stack as network failures', () => {
    expect(providerStreamFailureCode('TypeError: fetch failed')).toBe('NETWORK_ERROR')
    expect(providerStreamFailureCode('Error: read ECONNRESET')).toBe('NETWORK_ERROR')
  })
})
