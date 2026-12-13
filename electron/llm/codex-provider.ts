import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { ModelProfile, TokenUsage } from '../../src/shared/ipc-channels'
import { isCodexError, type CodexError, type CodexStatus } from '../../src/shared/codex'
import type { ILLMProvider, LLMGenerateOptions, LLMResponse, LLMStreamOptions } from './provider.interface'

type Messages = Array<{ role: string; content: string }>
type Request = { model: ModelProfile; messages: Messages; opts: LLMGenerateOptions; chunk?: (s: string) => void }
type Result = CodexStatus & { content?: string; usage?: TokenUsage; error?: CodexError }
const verifiedModels = new Set<string>()

// The desktop app can ship a newer model catalog than the CLI on PATH.
const desktopCli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

export function codexExecutable(platform: NodeJS.Platform = process.platform, exists = existsSync): string {
  return platform === 'darwin' && exists(desktopCli) ? desktopCli : 'codex'
}

// Never inherit API credentials, endpoint overrides or Electron/Node startup flags.
function cliEnvironment() {
  const env: NodeJS.ProcessEnv = { APP_ROOT: '', VITE_PUBLIC: '', PATH: (process.env.PATH ?? '/usr/bin:/bin') + ':/opt/homebrew/bin:/usr/local/bin' }
  for (const key of ['HOME', 'USER', 'LANG', 'TMPDIR', 'CODEX_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

const args = ['app-server', '--listen', 'stdio://',
  ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2',
    'image_generation', 'view_image', 'code_mode', 'tool_search'].flatMap(flag => ['--disable', flag]),
  ...['model_provider="openai"', 'web_search="disabled"', 'project_doc_max_bytes=0',
    'approval_policy="never"', 'sandbox_mode="read-only"', 'memories.use_memories=false',
    'memories.generate_memories=false', 'analytics.enabled=false'].flatMap(setting => ['-c', setting]),
]

function classify(error: unknown): CodexError {
  const message = JSON.stringify(error) ?? ''
  if (/usage.?limit|quota|rate.?limit|429|credits|额度/iu.test(message)) return 'CODEX_LIMIT'
  if (/unauthorized|authentication|login|401|sign.in/iu.test(message)) return 'CODEX_LOGIN'
  return 'CODEX_INCOMPLETE'
}

interface CatalogModel {
  model: string
  hidden: boolean
  defaultReasoningEffort: string
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>
}

// CLI merges maps with user settings. An empty mcp_servers table does not
// clear inherited servers. Override each registration only for this thread.
function disabledServerConfig(servers: unknown): Record<string, false> | null {
  if (!Array.isArray(servers)) return null
  const config: Record<string, false> = {}
  for (const server of servers) {
    if (typeof server?.name !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(server.name)) return null
    config['mcp_servers.' + server.name + '.enabled'] = false
  }
  return config
}

function allServersDisabled(servers: unknown): boolean {
  return Array.isArray(servers) && servers.every(server =>
    server?.runtimeStatus === 'disabled' && server.tools && Object.keys(server.tools).length === 0
    && server.resources?.length === 0 && server.resourceTemplates?.length === 0)
}

// One private stdio session per request. Status checks stop before thread/start.
export class CodexProvider implements ILLMProvider {
  constructor(private readonly launch = () => spawn(codexExecutable(), args, {
    cwd: realpathSync(tmpdir()), env: cliEnvironment(), detached: true,
  }), private readonly timeout = 300_000) {}

  async status(): Promise<CodexStatus> {
    const { installed, chatgpt, models } = await this.session()
    return { installed, chatgpt, models, verified: [...verifiedModels] }
  }

  private session(request?: Request): Promise<Result> {
    const state: Result = { installed: false, chatgpt: false, models: [] }
    const signal = request?.opts.signal
    if (signal?.aborted) return Promise.resolve({ ...state, error: 'CODEX_INCOMPLETE' })
    return new Promise<Result>(resolve => {
      const child = this.launch()
      let finished = false
      let pending = ''
      let threadId = ''
      let turnId = ''
      let itemId = ''
      let streamable = false
      let text = ''
      let complete = false
      let expected = 0
      const sender = (method: string, params: object, id?: number) => {
        if (id) expected = id
        child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
      }
      const stop = (error?: CodexError) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (child.pid && child.exitCode === null && !child.signalCode) {
          // The CLI may be a launcher with its own native child on macOS.
          try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
        }
        resolve({ ...state, error })
      }
      const abort = () => stop('CODEX_INCOMPLETE')
      const timer = setTimeout(() => stop('CODEX_TIMEOUT'), request ? this.timeout : 20_000)
      signal?.addEventListener('abort', abort, { once: true })
      child.once('error', () => stop('CODEX_UNAVAILABLE'))
      child.once('close', () => stop('CODEX_INCOMPLETE'))
      child.stdin.on('error', abort)
      child.stdout.on('error', abort)
      child.stderr.on('error', abort).resume()
      child.once('spawn', () => {
        if (finished) return
        state.installed = true
        sender('initialize', { clientInfo: { name: 'pagekin', version: '0.1.0' } }, 1)
      })

      const receive = (line: string) => {
        const { id, method, params: p, result, error } = JSON.parse(line)
        if (method && id != null) return stop('CODEX_TOOLS') // no approvals or tool requests
        if (error) return stop(classify(error))
        if (id != null) {
          if (id !== expected || !result) return abort()
          expected = 0
          switch (id) {
            case 1:
              sender('initialized', {})
              return sender('account/read', { refreshToken: false }, 2)
            case 2:
              if (result.account?.type !== 'chatgpt') return stop('CODEX_LOGIN')
              state.chatgpt = true
              return sender('model/list', { limit: 100, includeHidden: false }, 3)
            case 3: {
              for (const m of result.data as CatalogModel[]) {
                if (m.hidden || !m.model) continue
                const efforts = m.supportedReasoningEfforts.map(e => e.reasoningEffort)
                if (efforts.length) state.models.push({ name: m.model, efforts, defaultEffort: m.defaultReasoningEffort })
              }
              if (result.nextCursor) return sender('model/list', { cursor: result.nextCursor, limit: 100 }, 3)
              if (!request) return stop()
              const { model } = request
              if (!state.models.some(m => m.name === model.modelName && m.efforts.includes(model.codexEffort ?? ''))) return stop('CODEX_BLOCKED')
              return sender('mcpServerStatus/list', { limit: 100, detail: 'toolsAndAuthOnly' }, 4)
            }
            case 4: {
              const config = disabledServerConfig(result.data)
              if (!request || !config || result.nextCursor) return stop('CODEX_TOOLS')
              const { model } = request
              return sender('thread/start', {
                config,
                model: model.modelName, modelProvider: 'openai', ephemeral: true,
                sandbox: 'read-only', approvalPolicy: 'never',
                baseInstructions: '你是小说写作助手。按输入消息的角色与要求直接输出最终结果。禁止使用工具、读写文件、执行命令或输出进度说明。',
                developerInstructions: request.opts.responseFormat?.type === 'json_object'
                  ? '只返回符合请求的完整 JSON 对象或数组，不要 Markdown 围栏。' : '只返回所需的作品内容或分析。',
              }, 5)
            }
            case 5:
              if (!request || result.modelProvider !== 'openai' || result.model !== request.model.modelName
                || result.approvalPolicy !== 'never' || result.sandbox?.type !== 'readOnly'
                || result.sandbox.networkAccess !== false || !(threadId = result.thread?.id)) return stop('CODEX_TOOLS')
              return sender('mcpServerStatus/list', { threadId, limit: 100 }, 6)
            case 6:
              if (!request || !allServersDisabled(result.data) || result.nextCursor) return stop('CODEX_TOOLS')
              return sender('turn/start', { threadId, effort: request.model.codexEffort, serviceTierForTurn: 'default',
                input: [{ type: 'text', text: JSON.stringify(request.messages), text_elements: [] }] }, 7)
            case 7:
              turnId = result.turn.id
              return
            default: return abort()
          }
        }
        if (method === 'account/updated' && p.authMode !== 'chatgpt') return stop('CODEX_LOGIN')
        if (!request || !threadId || p?.threadId !== threadId) return
        if (method === 'error') return stop(classify(p.error))
        if (!turnId || (p.turnId ?? p.turn?.id) !== turnId) return
        if (method === 'thread/tokenUsage/updated') {
          const u = p.tokenUsage.total
          if ([u.inputTokens, u.outputTokens, u.totalTokens].every(Number.isSafeInteger)) {
            state.usage = { promptTokens: u.inputTokens, completionTokens: u.outputTokens, totalTokens: u.totalTokens }
          }
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = p.item
          if (['userMessage', 'reasoning'].includes(item.type)) return
          if (item.type !== 'agentMessage') return stop('CODEX_TOOLS')
          if (item.phase === 'commentary') {
            if (item.id === itemId) {
              if (text) return abort()
              itemId = ''
            }
            return
          }
          if (item.phase === 'partial_answer' || complete || (itemId && item.id !== itemId)) return abort()
          itemId = item.id
          streamable = item.phase === 'final_answer'
          if (method === 'item/completed') {
            if (!item.text.startsWith(text)) return abort()
            const tail = item.text.slice(text.length)
            text = item.text
            complete = true
            if (tail) request.chunk?.(tail)
          }
        } else if (method === 'item/agentMessage/delta' && streamable && itemId && p.itemId === itemId) {
          if (complete || typeof p.delta !== 'string') return abort()
          text += p.delta
          request.chunk?.(p.delta)
        } else if (method === 'turn/completed') {
          if (p.turn.status !== 'completed' || p.turn.error) return stop(classify(p.turn.error))
          if (!complete || !text.trim() || signal?.aborted) return abort()
          if (request.opts.responseFormat?.type === 'json_object') {
            const parsed = JSON.parse(text)
            if (!parsed || typeof parsed !== 'object') return abort()
          }
          state.content = text
          verifiedModels.add(request.model.modelName)
          stop()
        }
      }
      child.stdout.setEncoding('utf8').on('data', (data: string) => {
        if (finished) return
        pending += data
        if (pending.length > 16_777_216) return abort()
        const lines = pending.split('\n')
        pending = lines.pop()!
        try {
          for (const line of lines) if (!finished && line.trim()) receive(line)
        } catch { abort() }
      })
    }).catch(() => ({ ...state, error: 'CODEX_UNAVAILABLE' as const }))
  }

  async generate(model: ModelProfile, messages: Messages, opts: LLMGenerateOptions): Promise<LLMResponse> {
    const result = await this.session({ model, messages, opts })
    if (result.error || !result.content || opts.signal?.aborted) return {
      success: false, content: '', finishReason: opts.signal?.aborted ? 'cancelled' : 'error', error: result.error,
    }
    return { success: true, content: result.content, usage: result.usage, finishReason: 'stop' }
  }

  async generateStream(model: ModelProfile, messages: Messages, opts: LLMStreamOptions) {
    const result = await this.session({ model, messages, opts, chunk: opts.onChunk })
    if (opts.signal.aborted) return
    if (!result.content || result.error) return opts.onError(isCodexError(result.error) ? result.error : 'CODEX_INCOMPLETE')
    if (result.usage) opts.onUsageEvidence?.({ usage: result.usage, reasoningTokens: null,
      accounting: 'unknown', totalIncludesReasoning: false, protocol: 'codex' })
    opts.onDone(result.content, result.usage, 'stop')
  }
}
