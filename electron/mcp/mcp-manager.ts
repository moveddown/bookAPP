import { parseJsonOrUndefined } from '../../src/shared/ignore-failure'
import { spawn, type ChildProcess } from 'child_process'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { isDeepStrictEqual } from 'node:util'
import { VELA_HOME } from '../utils/config-utils'
import { assertGlobalDataReady } from '../services/app-data-locator'
import type {
  MCPConfigLoadResult,
  MCPConnectionStatus,
  MCPResourceDescription,
  MCPServerStatus,
  MCPServerSummary,
  MCPToolDescription,
} from '../../src/shared/ipc-channels'

export interface MCPServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
}

export interface MCPConfig {
  mcpServers: Record<string, {
    command?: string
    args?: string[]
    env?: Record<string, string>
    url?: string
  }>
}

export interface MCPToolDesc extends MCPToolDescription {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  serverId: string
}

export interface MCPResourceDesc extends MCPResourceDescription {
  uri: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
}

interface MCPServerRuntime {
  config: MCPServerConfig
  status: MCPConnectionStatus
  process?: ChildProcess
  tools: MCPToolDesc[]
  resources: MCPResourceDesc[]
  error?: string
  buffer: string
  nextRequestId: number
  pendingRequests: Map<number, {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
  }>
}

class MCPManagerImpl {
  private servers: Map<string, MCPServerRuntime> = new Map()
  private loadedConfigs: Map<string, MCPServerConfig> = new Map()

  private onStatusChange?: (serverId: string, status: MCPConnectionStatus, error?: string) => void
  private onToolsChange?: (tools: MCPToolDesc[]) => void

  setCallbacks(callbacks: {
    onStatusChange?: (serverId: string, status: MCPConnectionStatus, error?: string) => void
    onToolsChange?: (tools: MCPToolDesc[]) => void
  }) {
    this.onStatusChange = callbacks.onStatusChange
    this.onToolsChange = callbacks.onToolsChange
  }

  getDefaultConfigPath(): string {
    assertGlobalDataReady()
    return join(VELA_HOME, 'mcp_config.json')
  }

  async loadConfig(): Promise<MCPConfigLoadResult> {
    const path = this.getDefaultConfigPath()
    this.loadedConfigs.clear()
    const revoke = async (result: MCPConfigLoadResult): Promise<MCPConfigLoadResult> => {
      await this.disconnectAll()
      return result
    }
    try {
      const raw = await readFile(path, 'utf-8')
      const parsed: unknown = JSON.parse(raw)

      if (
        !parsed
        || typeof parsed !== 'object'
        || !('mcpServers' in parsed)
        || !parsed.mcpServers
        || typeof parsed.mcpServers !== 'object'
        || Array.isArray(parsed.mcpServers)
      ) {
        return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
      }

      const servers: MCPServerSummary[] = []
      const trustedConfigs = new Map<string, MCPServerConfig>()
      for (const [id, value] of Object.entries(parsed.mcpServers)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const cfg = value as MCPConfig['mcpServers'][string]
        if (
          (cfg.command !== undefined && typeof cfg.command !== 'string')
          || (cfg.args !== undefined && (!Array.isArray(cfg.args) || cfg.args.some(arg => typeof arg !== 'string')))
          || (cfg.env !== undefined && (
            !cfg.env
            || typeof cfg.env !== 'object'
            || Array.isArray(cfg.env)
            || Object.values(cfg.env).some(entry => typeof entry !== 'string')
          ))
          || (cfg.url !== undefined && typeof cfg.url !== 'string')
        ) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const hasCommand = typeof cfg.command === 'string' && cfg.command.trim().length > 0
        const hasUrl = typeof cfg.url === 'string' && cfg.url.trim().length > 0
        if (hasCommand === hasUrl) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const trustedConfig: MCPServerConfig = {
          id,
          name: id,
          transport: hasUrl ? 'sse' : 'stdio',
          command: cfg.command,
          args: cfg.args,
          env: cfg.env,
          url: cfg.url,
        }
        trustedConfigs.set(id, trustedConfig)
        servers.push({ id, name: id, transport: trustedConfig.transport })
      }
      for (const [id, runtime] of this.servers) {
        const trustedConfig = trustedConfigs.get(id)
        if (!trustedConfig || !isDeepStrictEqual(runtime.config, trustedConfig)) {
          await this.disconnect(id)
        }
      }
      this.loadedConfigs = trustedConfigs
      return { status: 'loaded', servers }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return revoke({ status: 'missing', servers: [] })
      }
      return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
    }
  }

  async connect(serverId: string): Promise<void> {
    const config = this.loadedConfigs.get(serverId)
    if (!config) throw new Error('MCP_SERVER_NOT_CONFIGURED')
    if (this.servers.has(config.id)) {
      await this.disconnect(config.id)
    }

    const runtime: MCPServerRuntime = {
      config,
      status: 'connecting',
      tools: [],
      resources: [],
      buffer: '',
      nextRequestId: 1,
      pendingRequests: new Map(),
    }
    this.servers.set(config.id, runtime)
    this.notifyStatusChange(config.id, 'connecting')

    try {
      if (config.transport === 'stdio') {
        await this.connectStdio(runtime)
      } else {
        throw new Error('MCP_SSE_UNSUPPORTED')
      }

      await this.initializeSession(runtime)

      await this.discoverTools(runtime)

      await this.discoverResources(runtime)

      runtime.status = 'connected'
      this.notifyStatusChange(config.id, 'connected')
      this.notifyToolsChange()
    } catch {
      runtime.process?.kill()
      runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_CONNECT_FAILED')))
      runtime.pendingRequests.clear()
      runtime.status = 'error'
      runtime.error = 'MCP_CONNECT_FAILED'
      this.notifyStatusChange(config.id, 'error', runtime.error)
      throw new Error(runtime.error)
    }
  }

  private async connectStdio(runtime: MCPServerRuntime): Promise<void> {
    const { command, args = [], env } = runtime.config
    if (!command) {
      throw new Error('MCP_STDIO_COMMAND_REQUIRED')
    }

    const proc = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    runtime.process = proc

    proc.stdout?.on('data', (data: Buffer) => {
      runtime.buffer += data.toString()
      this.processBuffer(runtime)
    })

    proc.stderr?.on('data', (data: Buffer) => {
      console.warn(`[MCP:${runtime.config.id}] stderr:`, data.toString())
    })

    proc.on('exit', (code) => {
      console.log(`[MCP:${runtime.config.id}] 进程退出，code=${code}`)
      if (runtime.status === 'error') return
      runtime.status = 'disconnected'
      this.notifyStatusChange(runtime.config.id, 'disconnected')
    })

    proc.on('error', () => {
      if (runtime.status === 'connecting') {
        runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_CONNECT_FAILED')))
        runtime.pendingRequests.clear()
        return
      }
      runtime.status = 'error'
      runtime.error = 'MCP_CONNECT_FAILED'
      this.notifyStatusChange(runtime.config.id, 'error', runtime.error)
    })
  }

  private processBuffer(runtime: MCPServerRuntime): void {
    const lines = runtime.buffer.split('\n')
    runtime.buffer = lines.pop() ?? ''

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue

      const msg = parseJsonOrUndefined(trimmed, `MCP server ${runtime.config.id} wrote a non-JSON stdout line`)
      if (msg && typeof msg === 'object') this.handleMessage(runtime, msg as Record<string, unknown>)
    }
  }

  private handleMessage(runtime: MCPServerRuntime, msg: Record<string, unknown>): void {
    if ('id' in msg && msg.id != null) {
      const pending = runtime.pendingRequests.get(msg.id as number)
      if (pending) {
        runtime.pendingRequests.delete(msg.id as number)
        if ('error' in msg) {
          const err = msg.error as { message?: unknown }
          pending.reject(new Error(typeof err?.message === 'string' ? err.message : 'MCP error'))
        } else {
          pending.resolve(msg.result)
        }
      }
    }
  }

  private sendRequest(runtime: MCPServerRuntime, method: string, params?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = runtime.nextRequestId++
      runtime.pendingRequests.set(id, { resolve, reject })

      const msg = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params: params ?? {},
      })

      runtime.process?.stdin?.write(msg + '\n')

      setTimeout(() => {
        if (runtime.pendingRequests.has(id)) {
          runtime.pendingRequests.delete(id)
          console.warn(`[MCP:${runtime.config.id}] request timed out`, { method })
          reject(new Error('MCP_REQUEST_TIMEOUT'))
        }
      }, 10000)
    })
  }

  private async initializeSession(runtime: MCPServerRuntime): Promise<void> {
    await this.sendRequest(runtime, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'vela',
        version: '1.0.0',
      },
    })

    const msg = JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    })
    runtime.process?.stdin?.write(msg + '\n')
  }

  private async discoverTools(runtime: MCPServerRuntime): Promise<void> {
    try {
      const result = await this.sendRequest(runtime, 'tools/list') as { tools?: MCPToolDesc[] }
      runtime.tools = (result?.tools ?? []).map(t => ({
        ...t,
        serverId: runtime.config.id,
      }))
    } catch {
      runtime.tools = []
    }
  }

  private async discoverResources(runtime: MCPServerRuntime): Promise<void> {
    try {
      const result = await this.sendRequest(runtime, 'resources/list') as { resources?: MCPResourceDesc[] }
      runtime.resources = (result?.resources ?? []).map(r => ({
        ...r,
        serverId: runtime.config.id,
      }))
    } catch {
      runtime.resources = []
    }
  }

  async callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<{
    success: boolean
    content: string
    error?: string
  }> {
    const runtime = this.servers.get(serverId)
    if (!runtime || runtime.status !== 'connected') {
      return { success: false, content: '', error: 'MCP_SERVER_NOT_CONNECTED' }
    }

    try {
      const result = await this.sendRequest(runtime, 'tools/call', {
        name: toolName,
        arguments: args,
      }) as { content?: Array<{ type: string; text?: string }> }

      const textParts = (result?.content ?? [])
        .filter(c => c.type === 'text')
        .map(c => c.text ?? '')
        .join('\n')

      return { success: true, content: textParts }
    } catch (error) {
      return { success: false, content: '', error: String(error) }
    }
  }

  async disconnect(serverId: string): Promise<void> {
    const runtime = this.servers.get(serverId)
    if (!runtime) return

    runtime.process?.kill()
    runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_SERVER_NOT_CONNECTED')))
    runtime.pendingRequests.clear()
    this.servers.delete(serverId)
    this.notifyStatusChange(serverId, 'disconnected')
    this.notifyToolsChange()
  }

  async disconnectAll(): Promise<void> {
    for (const id of this.servers.keys()) {
      await this.disconnect(id)
    }
  }

  getAllTools(): MCPToolDesc[] {
    const tools: MCPToolDesc[] = []
    for (const runtime of this.servers.values()) {
      if (runtime.status === 'connected') {
        tools.push(...runtime.tools)
      }
    }
    return tools
  }

  getAllResources(): MCPResourceDesc[] {
    const resources: MCPResourceDesc[] = []
    for (const runtime of this.servers.values()) {
      if (runtime.status === 'connected') {
        resources.push(...runtime.resources)
      }
    }
    return resources
  }

  getServersStatus(): MCPServerStatus[] {
    return Array.from(this.servers.values()).map(r => ({
      id: r.config.id,
      name: r.config.name,
      status: r.status,
      toolCount: r.tools.length,
      error: r.error,
    }))
  }

  private notifyStatusChange(serverId: string, status: MCPConnectionStatus, error?: string) {
    this.onStatusChange?.(serverId, status, error)
  }

  private notifyToolsChange() {
    this.onToolsChange?.(this.getAllTools())
  }
}

export const mcpManager = new MCPManagerImpl()
