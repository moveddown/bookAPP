export function errorStackFrames(error: Error, limit: number): string | undefined {
  let header: string, stack: unknown
  try {
    header = Error.prototype.toString.call(error)
    stack = error.stack
  } catch {
    return undefined
  }
  if (typeof stack !== 'string' || !stack.startsWith(`${header}\n`)) return undefined
  return stack.slice(header.length + 1).split('\n').slice(0, limit).join('\n')
}
