export type PromptKey = string & { readonly brand: 'PromptKey' }

export function parsePromptKey(value: unknown): PromptKey | null {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) ? value as PromptKey : null
}
