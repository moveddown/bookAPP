import { describe, expect, it, vi } from 'vitest'

import { PROVIDER_FAILURE_CODES, type ProviderFailureCode } from '../../llm/provider-context-length'
import { providerStreamFailureCode } from '../main-generation-owner'
import { GENERATION_FAILURE_CODES, isTerminalProviderFailure, type GenerationFailureCode } from '../../../src/shared/generation-contract'
import { registeredErrorCode } from '../../../src/i18n/app-errors'
import { describeFinalizationStepError, planFinalizationRetry } from '../../../src/shared/finalization-step-error'
import { withRetry } from '../../../src/services/workflows/workflow-utils'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

const PROVIDER_TO_GENERATION: Record<ProviderFailureCode, GenerationFailureCode> = {
  LLM_CONTEXT_LENGTH_EXCEEDED: 'GENERATION_CONTEXT_LENGTH_EXCEEDED',
  LLM_AUTH_FAILED: 'GENERATION_PROVIDER_AUTH_FAILED',
  LLM_REQUEST_FAILED: 'GENERATION_PROVIDER_FAILED',
}

const POST_PROCESS_ATTEMPTS: Record<GenerationFailureCode, number> = {
  GENERATION_PROVIDER_FAILED: 3,
  NETWORK_ERROR: 3,
  GENERATION_CONTEXT_LENGTH_EXCEEDED: 3,
  CODEX_UNAVAILABLE: 1,
  CODEX_LOGIN: 1,
  CODEX_LIMIT: 1,
  CODEX_TIMEOUT: 1,
  CODEX_INCOMPLETE: 1,
  CODEX_BLOCKED: 1,
  CODEX_TOOLS: 1,
  GENERATION_PROVIDER_AUTH_FAILED: 1,
  ROOT_BUDGET_EXHAUSTED: 3,
  GENERATION_STORAGE_FAILED: 3,
}

const MANUAL_RETRY: Record<GenerationFailureCode, boolean> = {
  GENERATION_PROVIDER_FAILED: true,
  NETWORK_ERROR: true,
  GENERATION_CONTEXT_LENGTH_EXCEEDED: false,
  CODEX_UNAVAILABLE: true,
  CODEX_LOGIN: true,
  CODEX_LIMIT: true,
  CODEX_TIMEOUT: true,
  CODEX_INCOMPLETE: true,
  CODEX_BLOCKED: true,
  CODEX_TOOLS: true,
  GENERATION_PROVIDER_AUTH_FAILED: true,
  ROOT_BUDGET_EXHAUSTED: false,
  GENERATION_STORAGE_FAILED: false,
}

describe('生成失败码穷举', () => {
  it.each([...PROVIDER_FAILURE_CODES])('服务商失败码 %s 映射到登记的生成失败码', code => {
    expect(PROVIDER_TO_GENERATION[code]).toBeDefined()
    expect(providerStreamFailureCode(code)).toBe(PROVIDER_TO_GENERATION[code])
  })

  it.each([...GENERATION_FAILURE_CODES])('生成失败码 %s 有自己的文案登记', code => {
    expect(registeredErrorCode(new Error(code))).toBe(code)
  })

  it.each([...GENERATION_FAILURE_CODES])('生成失败码 %s 的定稿后处理重试归类是显式的', async code => {
    expect(POST_PROCESS_ATTEMPTS[code]).toBeDefined()
    expect(MANUAL_RETRY[code]).toBeDefined()
    const fn = vi.fn(async () => { throw new Error(code) })
    const result = await withRetry(fn, 2, '步骤', { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }, undefined, shown('zh-CN'))
    expect(result).toMatchObject({ ok: false, attempts: POST_PROCESS_ATTEMPTS[code] })
    expect(planFinalizationRetry({ chapter_notes: { ok: false, error: code } }).rows.has('chapter_notes')).toBe(MANUAL_RETRY[code])
  })

  it.each(GENERATION_FAILURE_CODES.filter(isTerminalProviderFailure))('终止类失败码 %s 在定稿步骤表里有专门说明', code => {
    expect(describeFinalizationStepError(code, zh => zh)).toBeDefined()
  })
})
