interface Dispatcher {
  dispatch(options: object, handler: object): boolean
}

const globals = globalThis as unknown as Record<symbol, Dispatcher | undefined>
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.2')
const LEGACY_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1')

const waitForSlowModels: Dispatcher = {
  dispatch: (options, handler) => (globals[GLOBAL_DISPATCHER] ?? globals[LEGACY_GLOBAL_DISPATCHER])!
    .dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler),
}

export function modelFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, dispatcher: waitForSlowModels } as RequestInit)
}
