import { ipcMain, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { IPC_HANDLER_FAILED, publicWireFailure, registeredErrorCode, registeredErrorMessage } from '../../src/i18n/app-errors'

export type IpcHandler<Args extends unknown[] = unknown[]> = (event: IpcMainInvokeEvent, ...args: Args) => unknown

export function publicIpcError(error: unknown): Error {
  const message = registeredErrorMessage(error)
  if (!message) return new Error(IPC_HANDLER_FAILED)
  return error instanceof Error && error.message === message ? error : new Error(message)
}

type FailureFields = { error?: unknown; errorCode?: unknown; failure?: unknown }

function isFailure(value: unknown): value is { success: false } & FailureFields {
  return typeof value === 'object' && value !== null && (value as { success?: unknown }).success === false
}

function publicLegacyFields({ error, errorCode }: FailureFields): FailureFields | undefined {
  if (error === undefined && errorCode === undefined) return undefined
  if (registeredErrorCode(errorCode) || registeredErrorCode(error)) return undefined
  return {
    ...(error === undefined ? {} : { error: IPC_HANDLER_FAILED }),
    ...(errorCode === undefined ? {} : { errorCode: IPC_HANDLER_FAILED }),
  }
}

export function publicIpcResult<T>(value: T): T {
  if (!isFailure(value)) return value
  const legacy = publicLegacyFields(value)
  const failure = 'failure' in value ? publicWireFailure(value.failure) : undefined
  if (!legacy && failure === value.failure) return value
  return { ...value, ...legacy, ...(failure ? { failure } : {}) }
}

let registeringThroughHandle = false

export function handle<Args extends unknown[]>(channel: string, handler: IpcHandler<Args>): void {
  registeringThroughHandle = true
  try {
    ipcMain.handle(channel, sanitized(channel, handler))
  } finally {
    registeringThroughHandle = false
  }
}

function sanitized<Args extends unknown[]>(channel: string, handler: IpcHandler<Args>): IpcHandler {
  return async (event, ...args) => {
    let value: unknown
    try {
      value = await handler(event, ...(args as Args))
    } catch (error) {
      const shown = publicIpcError(error)
      if (shown.message === IPC_HANDLER_FAILED) console.error(`[AI Novel IPC] ${channel} 抛出未登记的错误:`, error)
      throw shown
    }
    const shown = publicIpcResult(value)
    if (shown !== value) console.error(`[AI Novel IPC] ${channel} 返回未登记的失败:`, value)
    return shown
  }
}

type Register = (channel: string, handler: IpcHandler) => void

export function guardIpcRegistration(
  ipc: Pick<IpcMain, 'handle' | 'handleOnce'>,
  onUnlisted: (channel: string, handler: IpcHandler, register: Register) => void,
): void {
  for (const method of ['handle', 'handleOnce'] as const) {
    const register: Register = ipc[method].bind(ipc)
    ipc[method] = (channel: string, handler: IpcHandler) => {
      if (registeringThroughHandle) register(channel, handler)
      else onUnlisted(channel, handler, register)
    }
  }
}

export function rejectUnlistedIpc(packaged: boolean): (channel: string, handler: IpcHandler, register: Register) => void {
  return (channel, handler, register) => {
    const message = `IPC 通道 ${channel} 没有经 electron/ipc/handle.ts 的 handle() 注册：新通道改用 handle()。`
    console.error(`[AI Novel IPC] ${message}`)
    if (!packaged) throw new Error(message)
    register(channel, sanitized(channel, handler))
  }
}
