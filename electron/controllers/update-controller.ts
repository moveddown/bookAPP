import type {
  UpdateActionResponse,
  UpdateCheckResponse,
  UpdateReminderDelay,
  UpdateState,
} from '../services/update-service'
import { updateWireFailure } from '../../src/i18n/update-failure'

export interface UpdateIpcRegistrar {
  handle(channel: string, handler: (_event: unknown, ...args: unknown[]) => unknown): void
}

export interface UpdateServiceFacade {
  getState(): UpdateState
  checkManually(): Promise<UpdateCheckResponse>
  downloadUpdate(): Promise<UpdateActionResponse>
  openRelease(): Promise<UpdateActionResponse>
  deferReminder(days: UpdateReminderDelay): Promise<UpdateActionResponse>
  requestInstall(): Promise<UpdateActionResponse>
  subscribe(listener: (state: UpdateState) => void): () => void
}

export interface UpdateControllerDependencies {
  ipc: UpdateIpcRegistrar
  publish(state: UpdateState): void
}

function toRendererState(state: UpdateState): UpdateState {
  return {
    ...state,
    ...(state.error ? { error: { ...state.error } } : {}),
    ...(state.downloadProgress ? { downloadProgress: { ...state.downloadProgress } } : {}),
  }
}

function toWire<T extends UpdateActionResponse>({ error, ...rest }: T) {
  return error ? { ...rest, failure: updateWireFailure(error), retryable: error.retryable } : rest
}

export function registerUpdateController(
  service: UpdateServiceFacade,
  { ipc, publish }: UpdateControllerDependencies,
): () => void {
  ipc.handle('update:get-state', async () => service.getState())
  ipc.handle('update:check', async () => toWire(await service.checkManually()))
  ipc.handle('update:download', async () => toWire(await service.downloadUpdate()))
  ipc.handle('update:open-release', async () => toWire(await service.openRelease()))
  ipc.handle('update:defer-reminder', async (_event, days: unknown) => {
    const delay = typeof days === 'number' ? days : Number.NaN
    return toWire(await service.deferReminder(delay as UpdateReminderDelay))
  })
  ipc.handle('update:quit-and-install', async () => toWire(await service.requestInstall()))

  return service.subscribe((state) => publish(toRendererState(state)))
}
