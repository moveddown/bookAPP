import { ignoreFailure } from '../../src/shared/ignore-failure'
import { parseProviderContextLength } from '../../src/shared/provider-context-length'

export const PROVIDER_FAILURE_CODES = ['LLM_CONTEXT_LENGTH_EXCEEDED', 'LLM_AUTH_FAILED', 'LLM_REQUEST_FAILED'] as const
export type ProviderFailureCode = typeof PROVIDER_FAILURE_CODES[number]

export async function providerFailureCode(response: Response, options: { signal: AbortSignal; onContextWindow?: (tokens: number) => void }): Promise<ProviderFailureCode> {
  if (response.status !== 400) {
    const cancellation = response.body?.cancel()
    if (cancellation) void ignoreFailure('Failed to discard provider error response body', () => cancellation)
    return response.status === 401 || response.status === 403 ? 'LLM_AUTH_FAILED' : 'LLM_REQUEST_FAILED'
  }
  let body = ''
  try { body = await response.text() }
  catch (error) {
    if (options.signal.aborted) throw error
  }
  const { exceeded, windowTokens } = parseProviderContextLength(body)
  if (windowTokens !== null) options.onContextWindow?.(windowTokens)
  return exceeded ? 'LLM_CONTEXT_LENGTH_EXCEEDED' : 'LLM_REQUEST_FAILED'
}
