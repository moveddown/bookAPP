import { IPC_HANDLER_FAILED, registeredErrorCode } from '../../src/i18n/app-errors'
import { failureCode, type WireFailure } from '../../src/shared/failure'
import { handle } from '../ipc/handle'
import { mcpManager } from './mcp-manager'

function mcpFailure(error: unknown): WireFailure {
  const code = failureCode(registeredErrorCode(error))
  if (!code) console.error('[MCP] 操作失败:', error)
  return { code: code ?? IPC_HANDLER_FAILED }
}

export function registerMCPHandlers(): void {
  handle('mcp:load-config', async () => {
    try {
      const result = await mcpManager.loadConfig()
      if (result.status === 'error') return { success: false, status: result.status, servers: result.servers, failure: mcpFailure(result.error) }
      return { success: true, ...result }
    } catch {
      return { success: false, status: 'error' as const, servers: [], failure: { code: 'MCP_CONFIG_INVALID' } }
    }
  })

  handle('mcp:connect', async (_event, serverId: string) => {
    try {
      await mcpManager.connect(serverId)
      return { success: true }
    } catch {
      return { success: false, failure: { code: 'MCP_CONNECT_FAILED' } }
    }
  })

  handle('mcp:disconnect', async (_event, serverId: string) => {
    try {
      await mcpManager.disconnect(serverId)
      return { success: true }
    } catch (error) {
      return { success: false, failure: mcpFailure(error) }
    }
  })

  handle('mcp:disconnect-all', async () => {
    try {
      await mcpManager.disconnectAll()
      return { success: true }
    } catch (error) {
      return { success: false, failure: mcpFailure(error) }
    }
  })

  handle('mcp:list-tools', async () => {
    return mcpManager.getAllTools()
  })

  handle('mcp:list-resources', async () => {
    return mcpManager.getAllResources()
  })

  handle('mcp:call-tool', async (_event, serverId: string, toolName: string, args: Record<string, unknown>) => {
    const { success, content, error } = await mcpManager.callTool(serverId, toolName, args)
    return success ? { success, content } : { success, content, failure: mcpFailure(error) }
  })

  handle('mcp:get-servers-status', async () => {
    return mcpManager.getServersStatus()
  })

  handle('mcp:get-config-path', async () => {
    return mcpManager.getDefaultConfigPath()
  })

  console.log('[MCP] IPC 处理器已注册')
}
