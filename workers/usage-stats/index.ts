import { acceptUsageReport, isoWeekOf, USAGE_REPORT_MAX_BYTES } from '../../src/shared/usage-report'

interface Statement {
  bind(...values: (string | number)[]): Statement
  run(): Promise<unknown>
}

export interface UsageStatsEnv {
  DB: { prepare(sql: string): Statement }
  RATE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> }
  COLLECTION_STOPPED: string
}

const RAW_REPORT_DAYS = 90
const DAY_MS = 86_400_000
const NOTHING_TO_VIEW = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>404</title><p>404</p><p>这里没有可以查看的页面。 / There is nothing to view here.</p></html>'

async function readLimited(body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  if (!body) return ''
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > USAGE_REPORT_MAX_BYTES) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function collect(request: Request, env: UsageStatsEnv): Promise<number> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/report') return 404
  if (env.COLLECTION_STOPPED === 'true') return 410
  if (!(await env.RATE_LIMITER.limit({ key: 'report' })).success) return 429
  const text = await readLimited(request.body)
  if (text === null) return 413
  const report = acceptUsageReport(parseJson(text))
  if (!report) return 400
  await env.DB
    .prepare('INSERT OR IGNORE INTO reports (id, received_week, kind, format_version, fields) VALUES (?, ?, ?, ?, ?)')
    .bind(report.id, isoWeekOf(new Date()), report.kind, report.formatVersion, JSON.stringify(report.fields))
    .run()
  return 204
}

export default {
  async fetch(request: Request, env: UsageStatsEnv): Promise<Response> {
    const status = await collect(request, env).catch(() => 503)
    return status === 404
      ? new Response(NOTHING_TO_VIEW, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      : new Response(null, { status })
  },

  async scheduled(controller: { scheduledTime: number }, env: UsageStatsEnv): Promise<void> {
    const newestExpiredWeek = isoWeekOf(new Date(controller.scheduledTime - RAW_REPORT_DAYS * DAY_MS))
    await env.DB.prepare('DELETE FROM reports WHERE received_week <= ?').bind(newestExpiredWeek).run()
  },
}
