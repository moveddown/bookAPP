import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'

export const REAL_KEY_ENV = 'SILICONFLOW_API_KEY'
export const REAL_ORIGIN = 'https://api.siliconflow.cn'
const REAL_BASE_URL = `${REAL_ORIGIN}/v1`
export const REAL_GENERATION_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash'
export const REAL_MODEL_ENV = 'SILICONFLOW_GENERATION_MODEL'
export const REAL_REASONING_ENV = 'SILICONFLOW_REASONING_OVERRIDE'
export const REAL_EMBEDDING_MODEL = 'BAAI/bge-m3'
export const REFUSED_ORIGIN = 'http://127.0.0.1:99'

export function realModelProfiles(apiKey, generationModel = process.env[REAL_MODEL_ENV]?.trim() || REAL_GENERATION_MODEL) {
  const common = { provider: 'siliconflow', protocol: 'openai', baseUrl: REAL_BASE_URL, apiKey, temperature: 0.7 }
  return {
    generation: { ...common, id: 'realtest-generation', name: '真实测试生成模型', modelName: generationModel,
      maxTokens: 16_384, purposes: ['generation'], reasoningOverride: process.env[REAL_REASONING_ENV]?.trim() || 'auto' },
    embedding: { ...common, id: 'realtest-embedding', name: '真实测试检索模型', modelName: REAL_EMBEDDING_MODEL,
      maxTokens: 0, purposes: ['embedding'], embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 50 } },
  }
}

export function fetchRoute(href, { fakePort, realOrigin, refusedOrigin }) {
  const url = new URL(href)
  if (fakePort !== null && url.origin === `http://127.0.0.1:${fakePort}`) return 'pass'
  if (realOrigin !== null) return url.origin === realOrigin && url.pathname.startsWith('/v1/') ? 'pass' : 'refuse'
  if (fakePort !== null && url.origin === refusedOrigin) return 'pass'
  if (fakePort !== null && url.origin === 'https://api.openai.com' && url.pathname.startsWith('/v1/')) return 'fake'
  return 'refuse'
}

export function guardFetch(originalFetch, route, policy, sink) {
  return async (input, options) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const decision = route(url.href, policy)
    if (decision === 'refuse') {
      sink.externalRequests.push(url.origin)
      throw new Error('DRIVE_EXTERNAL_FETCH_REFUSED')
    }
    if (decision === 'fake') return originalFetch(`http://127.0.0.1:${policy.fakePort}${url.pathname}`, options)
    if (policy.realOrigin === null) return originalFetch(input, options)
    const started = Date.now()
    const record = status => sink.modelRequests.push({ path: url.pathname, status, ms: Date.now() - started })
    let response
    try {
      response = await originalFetch(input, { ...options, redirect: 'manual' })
    } catch (error) {
      record(String(error?.name ?? 'error'))
      throw error
    }
    if (response.status === 200) record(200)
    else {
      const ms = Date.now() - started
      const secret = (new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization') ?? '')
        .replace(/^Bearer\s+/i, '')
      const escaped = JSON.stringify(secret).slice(1, -1)
      const forms = secret ? [...new Set([secret, escaped, escaped.replaceAll('/', '\\/')])] : []
      const mask = text => forms.reduce((masked, form) => masked.split(form).join('[已遮蔽]'), text)
      const headers = {}
      for (const name of ['x-siliconcloud-trace-id', 'x-request-id', 'server', 'content-type', 'via', 'date']) {
        const value = response.headers.get(name)
        if (value !== null) headers[name] = mask(value)
      }
      const chunks = []
      let size = 0
      let timer
      const reader = response.clone().body?.getReader()
      const reading = (async () => {
        while (reader && size < 300 + Math.max(0, ...forms.map(form => new TextEncoder().encode(form).length))) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          size += value.length
        }
      })().catch(error => String(error?.name ?? 'error'))
      const bodyError = await Promise.race([reading, new Promise(resolve => { timer = setTimeout(resolve, 2000, 'timeout') })])
      clearTimeout(timer)
      reader?.cancel().catch(() => {})
      const bytes = new Uint8Array(size)
      chunks.reduce((offset, chunk) => { bytes.set(chunk, offset); return offset + chunk.length }, 0)
      const clip = (text, limit) => new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, limit), { stream: true })
      let bodyHead = clip(mask(new TextDecoder().decode(bytes, { stream: true })), 300)
      let fragment = 0
      for (const form of forms) {
        for (let length = form.length - 1; length >= 4 && length > fragment; length--) {
          if (bodyHead.endsWith(form.slice(0, length))) fragment = length
        }
      }
      if (fragment) bodyHead = `${clip(bodyHead.slice(0, -fragment), 300 - new TextEncoder().encode('[已遮蔽]').length)}[已遮蔽]`
      sink.modelRequests.push({ path: url.pathname, status: response.status, ms, headers, bodyHead, ...(bodyError ? { bodyError } : {}) })
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      sink.externalRequests.push(location ? new URL(location, url).origin : `${url.origin}（重定向没有 Location）`)
      throw new Error('DRIVE_EXTERNAL_FETCH_REFUSED')
    }
    return response
  }
}

export function summarizeModelRequests(log) {
  const byPath = {}
  for (const entry of log) {
    const row = byPath[entry.path] ??= { count: 0, failed: 0, maxMs: 0, totalMs: 0 }
    row.count++
    if (entry.status !== 200) row.failed++
    row.maxMs = Math.max(row.maxMs, entry.ms)
    row.totalMs += entry.ms
  }
  return { count: log.length, byPath, failures: log.filter(entry => entry.status !== 200) }
}

const reasonOf = error => error?.code ?? error?.name ?? 'error'

function filesUnder(target, problems = null) {
  try {
    const stat = fs.lstatSync(target)
    if (!stat.isDirectory()) return stat.isFile() ? [target] : []
    return fs.readdirSync(target).flatMap(name => filesUnder(path.join(target, name), problems))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    if (!problems) throw error
    problems.push({ file: target, reason: reasonOf(error) })
    return []
  }
}

const stamp = file => { try { const stat = fs.statSync(file); return `${stat.mtimeMs}:${stat.size}` } catch { return null } }

const resolvedRoot = target => { try { return fs.realpathSync(target) } catch { return target } }

export function fileStamps(target) {
  return new Map(filesUnder(resolvedRoot(target)).map(file => [file, stamp(file)]))
}

export function changedFiles(target, before, problems = []) {
  return filesUnder(resolvedRoot(target), problems).filter(file => before.get(file) !== stamp(file))
}

export function redactSecret(value, secret) {
  const text = JSON.stringify(value)
  const escaped = JSON.stringify(secret).slice(1, -1)
  if (!text.includes(escaped)) return { value, redacted: false }
  return { value: JSON.parse(text.split(escaped).join('[已遮蔽]')), redacted: true }
}

export function filesContaining(targets, secret, read = fs.readFileSync) {
  if (!secret) throw new Error('要查找的密钥为空')
  const needle = Buffer.from(secret, 'utf8')
  const unreadable = []
  const files = targets.flatMap(target => filesUnder(target, unreadable))
  const hits = []
  for (const file of files) {
    try {
      if (read(file).includes(needle)) hits.push(file)
    } catch (error) {
      if (error.code !== 'ENOENT') unreadable.push({ file, reason: reasonOf(error) })
    }
  }
  return { scanned: files.length, hits, unreadable }
}

export function removePath(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    return null
  } catch (error) { return reasonOf(error) }
}

export function removeModelConfigs(canonical, remove = removePath) {
  const removed = []
  const failures = []
  for (const file of filesUnder(canonical)) {
    const name = path.basename(file)
    if (name !== 'models.json' && !name.startsWith('.models.json.')) continue
    const reason = remove(file)
    if (reason) failures.push({ file, reason })
    else removed.push(file)
  }
  return { removed, failures }
}
