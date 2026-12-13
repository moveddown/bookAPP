const RETRY_DELAYS_MS = [10, 25, 50, 100, 200] as const
const BUSY_CODES: ReadonlySet<string> = new Set(['EACCES', 'EBUSY', 'EPERM'])

function waitSynchronously(milliseconds: number) {
  const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  Atomics.wait(signal, 0, 0, milliseconds)
}

export function isWindowsFileBusyError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && BUSY_CODES.has(code)
}

export function retryWhileWindowsFileBusy<T>(operation: () => T): T {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return operation()
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt]
      if (process.platform !== 'win32' || delay === undefined || !isWindowsFileBusyError(error)) throw error
      waitSynchronously(delay)
    }
  }
}
