import type { LLMResponse } from './provider.interface'

const SHOWN_BODY_LIMIT = 2_000

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function shown(body: string): string {
  const text = body.trim()
  if (text.length <= SHOWN_BODY_LIMIT) return text
  const cut = SHOWN_BODY_LIMIT - 1
  const end = /[\uD800-\uDBFF]/u.test(text[cut - 1]!) ? cut - 1 : cut
  return `${text.slice(0, end)}…`
}

function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

const KEY_MASK = '***'
const KEY_SHAPES = /sk-[\w-]{20,}|AIza[\w-]{30,}/gu

type Range = readonly [start: number, end: number]

function* shapeRanges(text: string): Generator<Range> {
  for (const match of text.matchAll(KEY_SHAPES)) {
    if (!match[0].startsWith('sk-') || /\d/u.test(match[0])) yield [match.index, match.index + match[0].length]
  }
}

function* literalRanges(text: string, literal: string): Generator<Range> {
  for (let at = text.indexOf(literal); at >= 0; at = text.indexOf(literal, at + 1)) yield [at, at + literal.length]
}

function profileKeyForms(apiKey: string): string[] {
  const key = apiKey.trim()
  if (!key) return []
  const escaped = JSON.stringify(key).slice(1, -1)
  return [...new Set([key, escaped, escaped.replaceAll('/', '\\/')])]
}

function* earliestFirst(streams: Iterator<Range>[]): Generator<Range> {
  const heads = streams.map(stream => stream.next())
  for (;;) {
    let first = -1
    heads.forEach((head, index) => {
      if (!head.done && (first < 0 || head.value[0] < (heads[first].value as Range)[0])) first = index
    })
    if (first < 0) return
    yield heads[first].value as Range
    heads[first] = streams[first].next()
  }
}

function withoutKeys(text: string, apiKey: string): string {
  const ranges = earliestFirst([shapeRanges(text), ...profileKeyForms(apiKey).map(form => literalRanges(text, form))])
  let shown = ''
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start >= cursor) shown += `${text.slice(cursor, start)}${KEY_MASK}`
    cursor = Math.max(cursor, end)
  }
  return shown + text.slice(cursor)
}

export function requestFailed(status: number, body: string, apiKey: string): LLMResponse {
  return { success: false, content: '', finishReason: 'error', error: 'LLM_REQUEST_FAILED', httpFailure: { status, body: shown(withoutKeys(body, apiKey)) } }
}

export async function readProviderJson(res: Response, apiKey: string): Promise<{ ok: true; data: JsonRecord } | { ok: false; failure: LLMResponse }> {
  const body = await res.text()
  const data = parsedJson(body)
  const error = isRecord(data) ? data.error : undefined
  const detail = errorDetail(error)
  if (res.ok && isRecord(data) && detail === null) return { ok: true, data }
  const describes = typeof error === 'string' || typeof error === 'object'
  const shownDetail = detail !== null && describes && body.trim().length > SHOWN_BODY_LIMIT ? detail : body
  return { ok: false, failure: requestFailed(res.status, shownDetail, apiKey) }
}

function errorDetail(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (!value) return null
  if (typeof value === 'object' && Object.keys(value).length === 0) return null
  return JSON.stringify(value)
}
