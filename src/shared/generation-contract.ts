import { CODEX_ERRORS } from './codex'
import { hashAuthorText, isContentHash, sameProjectEpoch, type FrozenInputFingerprint, type ProjectEpoch } from './source-ref'

export interface GenerationTransportDiagnostics {
  startedAt: number
  elapsedMs: number
  firstResponseMs: number | null
  lastResponseMs: number | null
  lastOutputMs: number | null
  httpStatus?: number
  phase: 'request' | 'response' | 'stream' | 'complete'
  endReason?: 'completed' | 'cancelled' | 'failed'
  errorName?: string
  errorCode?: string
  causeCode?: string
  visibleEvents: number
  reasoningEvents: number
}

export function safeTransportError(error: unknown): Pick<GenerationTransportDiagnostics, 'errorName' | 'errorCode' | 'causeCode'> {
  const codes = new Set(['UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
    'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ABORT_ERR', 'ERR_STREAM_PREMATURE_CLOSE'])
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const cause = record.cause && typeof record.cause === 'object' ? record.cause as Record<string, unknown> : {}
  return {
    ...(['Error', 'TypeError', 'AbortError', 'TimeoutError', 'SocketError', 'BodyTimeoutError', 'HeadersTimeoutError', 'ConnectTimeoutError'].includes(String(record.name)) ? { errorName: String(record.name) } : {}),
    ...(typeof record.code === 'string' && codes.has(record.code) ? { errorCode: record.code } : {}),
    ...(typeof cause.code === 'string' && codes.has(cause.code) ? { causeCode: cause.code } : {}),
  }
}

export interface RootAction extends ProjectEpoch {
  rootActionId: string; operation: string; uiActionNonce: string; frozenInputHash: string
  status: 'active' | 'paused' | 'cancelled' | 'sealed'
}
export interface GenerationRun extends ProjectEpoch {
  runId: string; rootActionId: string; fingerprint: FrozenInputFingerprint
  activeElapsedMs: number; status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
}
export interface PhysicalAttempt {
  attemptId: string; reservationId: string; rootActionId: string
  status: 'reserved' | 'dispatch-marked' | 'settled' | 'unknown' | 'cancelled-before-dispatch'
  reservedTokens: number
  requestedOutputTokens: number
  actualTokens?: number
}
export interface RootBudget {
  maxPhysicalRequests: number; maxTokenLiability: number; maxOutputPerRequest: number
  maxActiveElapsedMs: number
}
export interface ProviderUsagePolicy {
  estimatorVersion: string; safetyMarginTokens: number
  reasoning: 'included-in-completion' | 'separately-billed' | 'unknown'
  canBoundTotalLiability: boolean
}
export interface VisibleArtifact extends ProjectEpoch {
  artifactId: string; attemptId: string; rootActionId: string
  revision: number; text: string; textHash: string; fingerprint: FrozenInputFingerprint
}
export function rootActionIdempotencyKey(action: RootAction): string {
  if (![action.projectId, action.epoch, action.operation, action.uiActionNonce, action.rootActionId].every(value => Boolean(value.trim()))
    || !isContentHash(action.frozenInputHash)) throw new Error('INVALID_ROOT_ACTION')
  return JSON.stringify([action.projectId, action.operation, action.uiActionNonce, action.frozenInputHash])
}
export function tokenLiability(attempt: PhysicalAttempt): number {
  return attempt.status === 'cancelled-before-dispatch' ? 0
    : attempt.status === 'settled' && attempt.actualTokens !== undefined ? attempt.actualTokens : attempt.reservedTokens
}
export function assertReservation(root: RootAction, policy: RootBudget, attempts: readonly PhysicalAttempt[], next: PhysicalAttempt, elapsedMs: number): void {
  rootActionIdempotencyKey(root)
  const integers = [policy.maxPhysicalRequests, policy.maxTokenLiability, policy.maxOutputPerRequest, policy.maxActiveElapsedMs, next.reservedTokens, next.requestedOutputTokens]
  if (integers.some(value => !Number.isSafeInteger(value) || value <= 0) || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0) throw new Error('INVALID_BUDGET')
  if (root.status !== 'active' || next.rootActionId !== root.rootActionId || !next.attemptId || !next.reservationId || next.status !== 'reserved') throw new Error('INVALID_RESERVATION')
  if (next.requestedOutputTokens > policy.maxOutputPerRequest || next.reservedTokens < next.requestedOutputTokens) throw new Error('INVALID_OUTPUT_RESERVATION')
  if (attempts.some(item => item.rootActionId !== root.rootActionId || item.attemptId === next.attemptId || item.reservationId === next.reservationId)) throw new Error('RESERVATION_CONFLICT')
  if (attempts.some(item => !Number.isSafeInteger(item.reservedTokens) || item.reservedTokens <= 0
    || item.actualTokens !== undefined && (!Number.isSafeInteger(item.actualTokens) || item.actualTokens < 0))) throw new Error('INVALID_LEDGER')
  if (new Set(attempts.map(item => item.attemptId)).size !== attempts.length
    || new Set(attempts.map(item => item.reservationId)).size !== attempts.length
    || attempts.some(item => !['reserved', 'dispatch-marked', 'settled', 'unknown', 'cancelled-before-dispatch'].includes(item.status))) throw new Error('INVALID_LEDGER')
  if (rootBudgetExhausted(policy, attempts, elapsedMs)) throw new Error('ROOT_BUDGET_EXHAUSTED')
}
export function rootBudgetExhausted(policy: RootBudget, attempts: readonly PhysicalAttempt[], elapsedMs: number): boolean {
  return attempts.filter(item => item.status !== 'cancelled-before-dispatch').length >= policy.maxPhysicalRequests
    || elapsedMs >= policy.maxActiveElapsedMs
}
export function assertAttemptTransition(before: PhysicalAttempt['status'], after: PhysicalAttempt['status']): void {
  if (!(before === 'reserved' && ['dispatch-marked', 'cancelled-before-dispatch'].includes(after)
    || before === 'dispatch-marked' && ['settled', 'unknown'].includes(after))) throw new Error('INVALID_ATTEMPT_TRANSITION')
}
export async function assertVisibleSnapshot(previous: VisibleArtifact, next: VisibleArtifact, expectedRevision: number): Promise<void> {
  if (![previous.artifactId, previous.attemptId, previous.rootActionId].every(id => Boolean(id.trim()))
    || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || !Number.isSafeInteger(next.revision) || !Number.isSafeInteger(previous.revision)
    || !sameProjectEpoch(previous, next) || previous.artifactId !== next.artifactId || previous.attemptId !== next.attemptId
    || previous.rootActionId !== next.rootActionId || previous.revision !== expectedRevision || next.revision !== expectedRevision + 1
    || !next.text.startsWith(previous.text) || !isContentHash(next.textHash)
    || await hashAuthorText(previous.text) !== previous.textHash || await hashAuthorText(next.text) !== next.textHash
    || JSON.stringify(previous.fingerprint) !== JSON.stringify(next.fingerprint)) throw new Error('ARTIFACT_SNAPSHOT_CONFLICT')
}

export const TERMINAL_PROVIDER_FAILURE_CODES = [...CODEX_ERRORS, 'GENERATION_CONTEXT_LENGTH_EXCEEDED', 'GENERATION_PROVIDER_AUTH_FAILED'] as const
export type TerminalProviderFailureCode = typeof TERMINAL_PROVIDER_FAILURE_CODES[number]

export const GENERATION_FAILURE_CODES = ['GENERATION_PROVIDER_FAILED', 'NETWORK_ERROR', ...TERMINAL_PROVIDER_FAILURE_CODES,
  'ROOT_BUDGET_EXHAUSTED', 'GENERATION_STORAGE_FAILED'] as const
export type GenerationFailureCode = typeof GENERATION_FAILURE_CODES[number]

export function isTerminalProviderFailure(code: unknown): code is TerminalProviderFailureCode {
  return (TERMINAL_PROVIDER_FAILURE_CODES as readonly unknown[]).includes(code)
}
