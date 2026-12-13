export interface CodexStatus {
  installed: boolean
  chatgpt: boolean
  models: Array<{ name: string; efforts: string[]; defaultEffort: string }>
  verified?: string[]
}

export const CODEX_ERRORS = [
  'CODEX_UNAVAILABLE', 'CODEX_LOGIN', 'CODEX_LIMIT', 'CODEX_TIMEOUT',
  'CODEX_INCOMPLETE', 'CODEX_BLOCKED', 'CODEX_TOOLS',
] as const
export type CodexError = typeof CODEX_ERRORS[number]

export function isCodexError(value: unknown): value is CodexError {
  return (CODEX_ERRORS as readonly unknown[]).includes(value)
}

// A stage can run before or after another stage in the same author action.
export function subscriptionActive(models: readonly { id: string; protocol?: string; provider?: string }[],
  config: { defaultModelId?: unknown; stageModelIds?: unknown }): boolean {
  const ids = new Set([config.defaultModelId, ...Object.values(config.stageModelIds ?? {})]
    .map(id => typeof id === 'string' ? id.trim() : null))
  return models.some(m => ids.has(m.id) && (m.provider === 'codex' || m.protocol === 'codex'))
}
