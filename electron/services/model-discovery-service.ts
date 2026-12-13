import type {
  DiscoveredModel,
  LocalContextWindowRequest,
  ModelDiscoveryRequest,
  ModelDiscoveryResult,
} from '../../src/shared/ipc-channels'
import { isLocalModelEndpoint } from '../../src/shared/provider-presets'
import { modelProtocolTraits, responsesApiUrl } from '../../src/shared/model-protocols'
import { failedAtProxy } from '../network-proxy'

interface ModelDiscoveryServiceDependencies {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

type DiscoveryPurpose = 'generation' | 'embedding'

const DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS = 15_000
const MAX_DISCOVERED_MODEL_ENTRIES = 500
const MAX_DISCOVERED_MODEL_TEXT_BYTES = 512

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)
    if (codePoint !== undefined && (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))) {
      return true
    }
  }
  return false
}

function resolveOpenAIChatModelsUrl(baseUrl: string): URL {
  const endpoint = new URL(baseUrl.trim())
  let configuredPath = endpoint.pathname.replace(/\/+$/u, '')

  if (configuredPath.endsWith('/chat/completions')) {
    configuredPath = configuredPath.slice(0, -'/chat/completions'.length)
  } else if (configuredPath.endsWith('/chat')) {
    configuredPath = configuredPath.slice(0, -'/chat'.length)
  }
  if (!configuredPath) configuredPath = '/v1'

  endpoint.pathname = `${configuredPath}/models`
  return endpoint
}

function resolveOpenAIModelsUrl(protocol: unknown, baseUrl: string): string {
  const endpoint = protocol === 'openai-responses' ? responsesApiUrl(baseUrl, 'models') : resolveOpenAIChatModelsUrl(baseUrl)
  endpoint.search = ''
  endpoint.hash = ''
  endpoint.username = ''
  endpoint.password = ''
  return endpoint.toString()
}

function resolveGeminiModelsUrl(baseUrl: string): string {
  const endpoint = new URL(baseUrl.trim())
  const configuredPath = endpoint.pathname.replace(/\/+$/u, '')

  if (configuredPath.endsWith('/v1beta/models')) {
    endpoint.pathname = configuredPath
  } else if (configuredPath.endsWith('/v1beta')) {
    endpoint.pathname = `${configuredPath}/models`
  } else {
    endpoint.pathname = `${configuredPath}/v1beta/models`
  }
  endpoint.search = ''
  endpoint.hash = ''
  endpoint.username = ''
  endpoint.password = ''
  return endpoint.toString()
}

function resolveAnthropicModelsUrl(baseUrl: string): string {
  const endpoint = new URL(baseUrl.trim())
  let configuredPath = endpoint.pathname.replace(/\/+$/u, '')

  if (configuredPath.endsWith('/v1/messages')) {
    configuredPath = configuredPath.slice(0, -'/messages'.length)
  } else if (configuredPath.endsWith('/messages')) {
    configuredPath = configuredPath.slice(0, -'/messages'.length)
  }
  if (!configuredPath.endsWith('/v1')) configuredPath = `${configuredPath}/v1`
  endpoint.pathname = `${configuredPath}/models`
  endpoint.search = 'limit=1000'
  endpoint.hash = ''
  endpoint.username = ''
  endpoint.password = ''
  return endpoint.toString()
}

function resolveNativeUrl(protocol: unknown, baseUrl: string, nativePath: string): string {
  const endpoint = new URL(resolveOpenAIModelsUrl(protocol, baseUrl))
  endpoint.pathname = `${endpoint.pathname.replace(/(?:\/v1)?\/models$/u, '')}${nativePath}`
  return endpoint.toString()
}

function windowTokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function declaredWindow(value: unknown): Pick<DiscoveredModel, 'capabilities'> {
  const contextWindowTokens = windowTokens(value)
  return contextWindowTokens === undefined ? {} : { capabilities: { contextWindowTokens } }
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : []
}

const withoutLatestTag = (name: unknown) => typeof name === 'string' ? name.replace(/:latest$/u, '') : name

function ollamaRunningWindow(payload: Record<string, unknown>, modelName: string): number | undefined {
  const wanted = withoutLatestTag(modelName)
  const running = records(payload.models).find(item => withoutLatestTag(item.name) === wanted || withoutLatestTag(item.model) === wanted)
  return windowTokens(running?.context_length)
}

function ollamaConfiguredWindow(payload: Record<string, unknown>): number | undefined {
  const match = typeof payload.parameters === 'string' ? /^\s*num_ctx\s+(\d+)\s*$/mu.exec(payload.parameters) : null
  return match ? windowTokens(Number(match[1])) : undefined
}

function lmStudioLoadedWindow(payload: Record<string, unknown>, modelName: string): number | undefined {
  for (const model of records(payload.models)) {
    const instances = records(model.loaded_instances)
    const instance = instances.find(item => item.id === modelName) ?? (model.key === modelName ? instances[0] : undefined)
    if (instance) return windowTokens((instance.config as { context_length?: unknown } | undefined)?.context_length)
  }
  return undefined
}

function safeProviderText(value: unknown, credential: string): string | null {
  if (typeof value !== 'string') return null
  if (Buffer.byteLength(value, 'utf8') > MAX_DISCOVERED_MODEL_TEXT_BYTES) return null
  if (containsControlCharacter(value)) return null
  const normalized = value.trim()
  if (!normalized || urlContainsCredential(normalized, credential)) return null
  return normalized
}

function urlContainsCredential(url: string, credential: string): boolean {
  if (!credential) return false
  if (url.includes(credential) || url.includes(encodeURIComponent(credential))) return true
  try {
    return decodeURIComponent(url).includes(credential)
  } catch {
    return false
  }
}

function classifyHttpFailure(status: number): ModelDiscoveryResult {
  if (status === 401 || status === 403) {
    return { success: false, reason: 'auth' }
  }
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return { success: false, reason: 'network' }
  }
  return { success: false, reason: 'unsupported' }
}

function parseOpenAIModels(payload: unknown, credential: string): DiscoveredModel[] | null {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { data?: unknown }).data)) {
    return null
  }

  const entries = (payload as { data: unknown[] }).data
  if (entries.length > MAX_DISCOVERED_MODEL_ENTRIES) return null
  const models: DiscoveredModel[] = []
  const seenValues = new Set<string>()
  for (const item of entries) {
    if (!item || typeof item !== 'object') return null
    const id = safeProviderText((item as { id?: unknown }).id, credential)
    if (!id) return null
    const providerName = (item as { name?: unknown }).name
    const name = providerName === undefined ? id : safeProviderText(providerName, credential)
    if (!name) return null
    if (seenValues.has(id)) continue
    seenValues.add(id)
    const raw = item as Record<string, unknown>
    const flags = raw.capabilities && typeof raw.capabilities === 'object'
      ? raw.capabilities as Record<string, unknown> : {}
    const capabilities: NonNullable<DiscoveredModel['capabilities']> = {}
    const context = windowTokens(raw.context_window ?? raw.context_length)
    if (context !== undefined) capabilities.contextWindowTokens = context
    const output = raw.max_output_tokens
    if (typeof output === 'number' && Number.isSafeInteger(output) && output > 0) capabilities.maxOutputTokens = output
    for (const key of ['reasoning', 'structuredOutput', 'usage'] as const) {
      if (typeof flags[key] === 'boolean') capabilities[key] = flags[key]
    }
    models.push({ id, name, value: id, ...(Object.keys(capabilities).length ? { capabilities } : {}) })
  }
  return models
}

const GEMINI_NON_WRITING_MODEL = /(?:^|[-_.])(?:tts|image|live|transcribe|audio|lyria|nano-banana|computer-use|deep-research|antigravity|robotics)(?:$|[-_.])/iu
const OPENAI_COMPATIBLE_EMBEDDING_MODEL = /embed|bge/iu
const OPENAI_COMPATIBLE_RERANK_MODEL = /rerank/iu

function geminiModelServesPurpose(item: object, value: string, purpose: DiscoveryPurpose): boolean {
  const methods = (item as { supportedGenerationMethods?: unknown }).supportedGenerationMethods
  if (Array.isArray(methods) && !methods.includes(purpose === 'embedding' ? 'embedContent' : 'generateContent')) return false
  return purpose === 'embedding' || !GEMINI_NON_WRITING_MODEL.test(value)
}

function parseGeminiModels(payload: unknown, credential: string, purpose: DiscoveryPurpose): { models: DiscoveredModel[], listed: number } | null {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { models?: unknown }).models)) {
    return null
  }

  const entries = (payload as { models: unknown[] }).models
  if (entries.length > MAX_DISCOVERED_MODEL_ENTRIES) return null
  const models: DiscoveredModel[] = []
  const seenValues = new Set<string>()
  for (const item of entries) {
    if (!item || typeof item !== 'object') return null
    const id = safeProviderText((item as { name?: unknown }).name, credential)
    if (!id) return null
    const providerName = (item as { displayName?: unknown }).displayName
    const name = providerName === undefined ? id : safeProviderText(providerName, credential)
    if (!name) return null
    const value = id.startsWith('models/') ? id.slice('models/'.length) : id
    if (!value) return null
    if (seenValues.has(value)) continue
    seenValues.add(value)
    if (geminiModelServesPurpose(item, value, purpose)) models.push({ id, name, value, ...declaredWindow((item as { inputTokenLimit?: unknown }).inputTokenLimit) })
  }
  return { models, listed: seenValues.size }
}

function parseAnthropicModels(payload: unknown, credential: string): { models: DiscoveredModel[], listed: number } | null {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { data?: unknown }).data)) {
    return null
  }

  const entries = (payload as { data: unknown[] }).data
  if (entries.length > MAX_DISCOVERED_MODEL_ENTRIES) return null
  const models: DiscoveredModel[] = []
  const seenValues = new Set<string>()
  for (const item of entries) {
    if (!item || typeof item !== 'object') return null
    const id = safeProviderText((item as { id?: unknown }).id, credential)
    if (!id) return null
    const providerName = (item as { display_name?: unknown }).display_name
    const name = providerName === undefined ? id : safeProviderText(providerName, credential)
    if (!name) return null
    if (seenValues.has(id)) continue
    seenValues.add(id)
    models.push({ id, name, value: id, ...declaredWindow((item as { max_input_tokens?: unknown }).max_input_tokens) })
  }
  return { models, listed: seenValues.size }
}

export class ModelDiscoveryService {
  constructor(private readonly dependencies: ModelDiscoveryServiceDependencies = {}) {}

  async discoverLocalContextWindow(model: LocalContextWindowRequest): Promise<number | null> {
    if (modelProtocolTraits(model.protocol).family !== 'openai' || !isLocalModelEndpoint(model)) return null
    const abortController = new AbortController()
    const timeout = setTimeout(() => abortController.abort(), this.dependencies.timeoutMs ?? DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS)
    const requestJson = async (nativePath: string, body?: unknown): Promise<Record<string, unknown>> => {
      const response = await (this.dependencies.fetchImpl ?? fetch)(resolveNativeUrl(model.protocol, model.baseUrl, nativePath), {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: abortController.signal,
        headers: { Accept: 'application/json', ...(model.apiKey ? { Authorization: `Bearer ${model.apiKey}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const payload: unknown = response.ok ? await response.json() : null
      return payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    }
    try {
      if (model.provider !== 'ollama') return lmStudioLoadedWindow(await requestJson('/api/v1/models'), model.modelName) ?? null
      return ollamaRunningWindow(await requestJson('/api/ps'), model.modelName)
        ?? ollamaConfiguredWindow(await requestJson('/api/show', { model: model.modelName })) ?? null
    } catch {
      return null
    } finally {
      clearTimeout(timeout)
    }
  }

  async discoverModels(model: ModelDiscoveryRequest): Promise<ModelDiscoveryResult> {
    const purpose: DiscoveryPurpose = Array.isArray(model.purposes) && model.purposes.includes('embedding') ? 'embedding' : 'generation'
    const configuredTimeoutMs = this.dependencies.timeoutMs ?? DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS
    const timeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
      ? configuredTimeoutMs
      : DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS
    const abortController = new AbortController()
    const timeout = setTimeout(() => abortController.abort(), timeoutMs)

    const family = modelProtocolTraits(model.protocol).family
    try {
      if (family === 'anthropic') {
        const requestUrl = resolveAnthropicModelsUrl(model.baseUrl)
        if (urlContainsCredential(requestUrl, model.apiKey)) {
          return { success: false, reason: 'invalid_response' }
        }
        const response = await (this.dependencies.fetchImpl ?? fetch)(
          requestUrl,
          {
            method: 'GET',
            redirect: 'error',
            signal: abortController.signal,
            headers: {
              Accept: 'application/json',
              'x-api-key': model.apiKey,
              Authorization: `Bearer ${model.apiKey}`,
              'anthropic-version': '2023-06-01',
            },
          },
        )
        if (!response.ok) return classifyHttpFailure(response.status)

        let payload: unknown
        try {
          payload = await response.json()
        } catch {
          return abortController.signal.aborted
            ? { success: false, reason: 'network' }
            : { success: false, reason: 'invalid_response' }
        }
        const parsed = parseAnthropicModels(payload, model.apiKey)
        if (!parsed) return { success: false, reason: 'invalid_response' }
        if (parsed.listed === 0) return { success: false, reason: 'no_models' }
        if (purpose === 'embedding') return { success: false, reason: 'no_suitable_models' }
        return { success: true, models: parsed.models }
      }

      if (family === 'gemini') {
        const requestUrl = resolveGeminiModelsUrl(model.baseUrl)
        if (urlContainsCredential(requestUrl, model.apiKey)) {
          return { success: false, reason: 'invalid_response' }
        }
        const response = await (this.dependencies.fetchImpl ?? fetch)(
          requestUrl,
          {
            method: 'GET',
            redirect: 'error',
            signal: abortController.signal,
            headers: {
              Accept: 'application/json',
              'x-goog-api-key': model.apiKey,
            },
          },
        )
        if (!response.ok) return classifyHttpFailure(response.status)

        let payload: unknown
        try {
          payload = await response.json()
        } catch {
          return abortController.signal.aborted
            ? { success: false, reason: 'network' }
            : { success: false, reason: 'invalid_response' }
        }
        const parsed = parseGeminiModels(payload, model.apiKey, purpose)
        if (!parsed) return { success: false, reason: 'invalid_response' }
        if (parsed.listed === 0) return { success: false, reason: 'no_models' }
        if (parsed.models.length === 0) return { success: false, reason: 'no_suitable_models' }
        return { success: true, models: parsed.models }
      }

      const requestUrl = resolveOpenAIModelsUrl(model.protocol, model.baseUrl)
      if (urlContainsCredential(requestUrl, model.apiKey)) {
        return { success: false, reason: 'invalid_response' }
      }
      const response = await (this.dependencies.fetchImpl ?? fetch)(
        requestUrl,
        {
          method: 'GET',
          redirect: 'error',
          signal: abortController.signal,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${model.apiKey}`,
          },
        },
      )
      if (!response.ok) return classifyHttpFailure(response.status)

      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        return abortController.signal.aborted
          ? { success: false, reason: 'network' }
          : { success: false, reason: 'invalid_response' }
      }
      const models = parseOpenAIModels(payload, model.apiKey)
      if (!models) return { success: false, reason: 'invalid_response' }
      if (models.length === 0) return { success: false, reason: 'no_models' }
      const fitsPurpose = model.purposes?.includes('rerank') ? OPENAI_COMPATIBLE_RERANK_MODEL
        : purpose === 'embedding' ? OPENAI_COMPATIBLE_EMBEDDING_MODEL : null
      if (!fitsPurpose) return { success: true, models }
      const fits = (candidate: DiscoveredModel) => fitsPurpose.test(candidate.value)
      return { success: true, models: [...models.filter(fits), ...models.filter(candidate => !fits(candidate))] }
    } catch (error) {
      return { success: false, reason: failedAtProxy(error) ? 'proxy' : 'network' }
    } finally {
      clearTimeout(timeout)
    }
  }
}
