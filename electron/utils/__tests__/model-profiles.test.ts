import { describe, expect, it } from 'vitest'
import { normalizeModelProfiles, type StoredModelProfile } from '../model-profiles'

const stored = {
  id: 'model-1', name: 'My model', provider: 'custom', modelName: 'My-Model:v2',
  baseUrl: 'https://gateway.example/v1/', apiKey: 'test-key', temperature: 0.3, maxTokens: 3072,
  capabilities: { contextWindowTokens: 12000, maxOutputTokens: 2048, reasoning: true, structuredOutput: false, usage: true },
  embeddingOptions: { chunkSize: 640, chunkOverlap: 32, batchSize: 8 },
} satisfies StoredModelProfile

describe('normalizeModelProfiles', () => {
  it('fills only the missing protocol and purposes', () => {
    expect(normalizeModelProfiles([stored])).toEqual([{ ...stored, protocol: 'openai', purposes: ['generation'] }])
  })

  it('preserves a profile with an explicit protocol and multiple purposes', () => {
    const profiles: StoredModelProfile[] = [{ ...stored, protocol: 'gemini', purposes: ['embedding', 'generation'] }]
    expect(normalizeModelProfiles(profiles)).toEqual(profiles)
  })
})
