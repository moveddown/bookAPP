import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it, onTestFinished } from 'vitest'

const probe = path.resolve(import.meta.dirname, '../probe-legacy-project-open.mjs')
const applicationUrl = 'file:///C:/legacy/resources/app.asar/dist/index.html'

interface PageState { url: string, readyState: string, preload: boolean, interrupted?: boolean }

const blank: PageState = { url: 'about:blank', readyState: 'complete', preload: true }
const loading: PageState = { url: applicationUrl, readyState: 'interactive', preload: true }
const withoutPreload: PageState = { url: applicationUrl, readyState: 'complete', preload: false }
const interrupted: PageState = { ...blank, interrupted: true }
const ready: PageState = { url: applicationUrl, readyState: 'complete', preload: true }

function decodeFrame(buffer: Buffer) {
  if (buffer.length < 2) return undefined
  const shortLength = buffer[1] & 0x7f
  const maskStart = shortLength === 126 ? 4 : 2
  if (buffer.length < maskStart) return undefined
  const length = shortLength === 126 ? buffer.readUInt16BE(2) : shortLength
  const payloadStart = maskStart + 4
  if (buffer.length < payloadStart + length) return undefined
  const payload = Buffer.from(buffer.subarray(payloadStart, payloadStart + length))
  payload.forEach((byte, index) => { payload[index] = byte ^ buffer[maskStart + index % 4] })
  return { opcode: buffer[0] & 0x0f, payload, size: payloadStart + length }
}

function encodeFrame(text: string) {
  const payload = Buffer.from(text)
  const header = payload.length < 126
    ? Buffer.from([0x81, payload.length])
    : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff])
  return Buffer.concat([header, payload])
}

async function listen(server: Server) {
  const sockets = new Set<Socket>()
  server.on('connection', socket => sockets.add(socket))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => new Promise<void>(resolve => {
    server.close(() => resolve())
    for (const socket of sockets) socket.destroy()
  }))
  return (server.address() as AddressInfo).port
}

async function startLegacyRenderer(pages: PageState[]) {
  const invocations: { url: string, channel: string }[] = []
  let current = 0

  const evaluate = async (expression: string) => {
    const index = current
    const page = pages[index]
    const invoke = (channel: string, projectPath: string) => {
      invocations.push({ url: page.url, channel })
      return index === pages.length - 1
        ? Promise.resolve({ success: true, project: { path: projectPath, name: '旧版作品' } })
        : new Promise(() => {})
    }
    const value = runInContext(expression, createContext({
      window: page.preload ? { velaAPI: { invoke } } : {},
      location: new URL(page.url),
      document: { readyState: page.readyState },
    }))
    if (index === pages.length - 1) return { result: { result: { value: await value } } }
    current = index + 1
    return page.interrupted || typeof value?.then === 'function'
      ? { error: { code: -32000, message: 'Execution context was destroyed.' } }
      : { result: { result: { value } } }
  }

  const server = createServer((request, response) => {
    response.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: `ws://${request.headers.host}/devtools/page/1` }]))
  })
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let pending = Buffer.alloc(0)
    socket.on('error', () => socket.destroy())
    socket.on('data', async chunk => {
      pending = Buffer.concat([pending, chunk])
      for (let frame = decodeFrame(pending); frame; frame = decodeFrame(pending)) {
        pending = pending.subarray(frame.size)
        if (frame.opcode === 8) return socket.end()
        const { id, params } = JSON.parse(frame.payload.toString())
        socket.write(encodeFrame(JSON.stringify({ id, ...await evaluate(params.expression) })))
      }
    })
  })
  return { port: await listen(server), invocations }
}

async function runProbe(port: number, nodeArguments: string[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'legacy-probe-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const projectPath = path.join(root, 'project')
  const markerPath = path.join(root, 'marker.json')
  const child = spawn(process.execPath, [...nodeArguments, probe, String(port), projectPath, markerPath], {
    env: { ...process.env, AI_NOVEL_V110_GLOBAL_PROOF: undefined },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  onTestFinished(() => { child.kill() })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const status = await new Promise(resolve => child.on('close', resolve))
  return { status, stderr, projectPath, markerPath }
}

describe('legacy project open probe', () => {
  it.each([
    { scenario: 'navigates away from the blank page', pages: [blank, ready] },
    { scenario: 'is still loading the application page', pages: [blank, loading, ready] },
    { scenario: 'has not exposed the preload API', pages: [blank, withoutPreload, ready] },
  ])('opens the project once when the renderer $scenario after connection', async ({ pages }) => {
    const renderer = await startLegacyRenderer(pages)
    const result = await runProbe(renderer.port)

    expect(result.status, result.stderr).toBe(0)
    expect(renderer.invocations).toEqual([{ url: applicationUrl, channel: 'project:open' }])
    expect(JSON.parse(readFileSync(result.markerPath, 'utf8'))).toMatchObject({
      projectPath: result.projectPath, verifiedBy: 'legacy-renderer-cdp-project-open',
    })
  })

  it.each([
    { scenario: 'the page stays blank', pages: [blank, blank], replies: 1, reported: ['about:blank'] },
    { scenario: 'navigation interrupts the last check', pages: [blank, interrupted, ready], replies: 2, reported: ['about:blank', 'Execution context was destroyed.'] },
  ])('reports the last page state without opening the project when $scenario until the deadline', async ({ pages, replies, reported }) => {
    const renderer = await startLegacyRenderer(pages)
    const result = await runProbe(renderer.port, ['--import', `data:text/javascript,${encodeURIComponent(`
      const now = Date.now
      let replies = 0
      Date.now = () => now() + (replies >= ${replies} ? 60_000 : 0)
      globalThis.WebSocket = class extends WebSocket {
        constructor(url) {
          super(url)
          this.addEventListener('message', () => { replies += 1 })
        }
      }
    `)}`])

    expect(result.status).not.toBe(0)
    for (const text of reported) expect(result.stderr).toContain(text)
    expect(renderer.invocations).toEqual([])
    expect(existsSync(result.markerPath)).toBe(false)
  })

  it('gives up at the deadline when the DevTools endpoint never answers', async () => {
    const port = await listen(createServer(() => {}))
    const result = await runProbe(port, ['--import', `data:text/javascript,${encodeURIComponent(`
      const now = Date.now
      let skipped = 0
      Date.now = () => {
        const value = now() + skipped
        skipped = 19_000
        return value
      }
    `)}`])

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('did not expose a renderer page')
    expect(existsSync(result.markerPath)).toBe(false)
  })
})
