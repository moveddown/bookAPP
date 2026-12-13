import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { resolveModelProfileBudgetCapabilities } from '../../../src/shared/provider-presets'
import { embedOpenAI } from '../../embedding'
import { ModelDiscoveryService } from '../../services/model-discovery-service'
import { embeddingBaseUrlFor, resolveOpenAIResponsesUrl } from '../openai-responses-provider'

const ROOTS: ReadonlyArray<readonly [path: string, root: string]> = [
  ['', '/v1'],
  ['/', '/v1'],
  ['/v1', '/v1'],
  ['/v1/', '/v1'],
  ['/v1/responses', '/v1'],
  ['/responses', ''],
  ['/v1/chat/completions', '/v1'],
  ['/chat/completions', ''],
  ['/proxy/v1/responses', '/proxy/v1'],
]

const RELAY = 'https://relay.example'

function responsesProfile(baseUrl: string): ModelProfile {
  return {
    id: 'responses-profile',
    name: 'Responses profile',
    provider: 'custom',
    protocol: 'openai-responses',
    modelName: 'gpt-4.1',
    apiKey: 'test-key',
    baseUrl,
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each(ROOTS)('Responses 档案存成「%s」时四处得到同一根「%s」', (path, root) => {
  it('生成请求发往 根/responses', () => {
    expect(resolveOpenAIResponsesUrl(`${RELAY}${path}`)).toBe(`${RELAY}${root}/responses`)
  })

  it('模型发现请求 根/models', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 'gpt-4.1' }] }) })
    await new ModelDiscoveryService({ fetchImpl }).discoverModels(responsesProfile(`${RELAY}${path}`))
    expect(fetchImpl.mock.calls.map(call => String(call[0]))).toEqual([`${RELAY}${root}/models`])
  })

  it('向量请求发往 根/embeddings', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2] }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await embedOpenAI(['hello'], { baseUrl: embeddingBaseUrlFor('openai-responses', `${RELAY}${path}`), apiKey: 'test-key', modelName: 'text-embedding-3-small' })
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([`${RELAY}${root}/embeddings`])
  })

  it('OpenAI 官方预设只在根为 /v1 时命中', () => {
    const hit = resolveModelProfileBudgetCapabilities(responsesProfile(`https://api.openai.com${path}`)) !== undefined
    expect(hit).toBe(root === '/v1')
  })
})

describe('共享根路径只作用于 Responses 档案', () => {
  it('作者打到一半的地址不让预设查找抛错', () => {
    for (const baseUrl of ['', 'https://', 'htt']) {
      expect(resolveModelProfileBudgetCapabilities(responsesProfile(baseUrl))).toBeUndefined()
    }
  })

  const chat = (baseUrl: string): ModelProfile => ({ ...responsesProfile(baseUrl), protocol: 'openai' })

  it('openai 协议的预设查找保持原口径', () => {
    expect(resolveModelProfileBudgetCapabilities(chat('https://api.openai.com/v1'))).toBeDefined()
    expect(resolveModelProfileBudgetCapabilities(chat('https://api.openai.com/v1/chat/completions'))).toBeUndefined()
  })

  it.each([
    ['', '/v1/models'],
    ['/v1', '/v1/models'],
    ['/responses', '/responses/models'],
    ['/v1/responses', '/v1/responses/models'],
    ['/v1/chat/completions', '/v1/models'],
    ['/chat/completions', '/v1/models'],
  ])('openai 协议存成「%s」时模型发现与 master 一样请求 %s', async (path, expected) => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 'gpt-4.1' }] }) })
    await new ModelDiscoveryService({ fetchImpl }).discoverModels(chat(`${RELAY}${path}`))
    expect(fetchImpl.mock.calls.map(call => String(call[0]))).toEqual([`${RELAY}${expected}`])
  })
})
