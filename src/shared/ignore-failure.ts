export async function ignoreFailure<T>(reason: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run()
  } catch (error) {
    console.warn(`[ignored] ${reason}`, error)
    return undefined
  }
}

export function ignoreFailureSync<T>(reason: string, run: () => T): T | undefined {
  try {
    return run()
  } catch (error) {
    console.warn(`[ignored] ${reason}`, error)
    return undefined
  }
}

export function parseJsonOrUndefined(text: string, reason: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    console.warn(`[ignored] ${reason}`)
    return undefined
  }
}
