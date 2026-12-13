import { describe, expect, it } from 'vitest'
import type { GenerationRecoveryContext } from '../generation-owner-contract'
import { planningRecoverable } from '../planning-recovery'

const context = (extra: Partial<GenerationRecoveryContext>, text = '蓝图草稿') => ({ blueprintRecovery: { draft: text }, ...extra }) as GenerationRecoveryContext
const draft = (standing: 'open' | 'superseded' | 'dismissed') => ({ requestedRange: { from: 1, to: 2 }, createdAtMs: 1, standing })

describe('规划恢复稿是否还给作者（#608）', () => {
  it('只有还开着、续写没完成、也没原样写进正式大纲的才给', () => {
    expect(planningRecoverable(context({ planningDraft: draft('open') }))).toBe(true)
    expect(planningRecoverable(context({}))).toBe(true)
    expect(planningRecoverable(context({ planningDraft: draft('superseded') }))).toBe(false)
    expect(planningRecoverable(context({ planningDraft: draft('dismissed') }))).toBe(false)
    expect(planningRecoverable(context({ planningContinuation: { state: 'complete' } as never }))).toBe(false)
    expect(planningRecoverable({ plotOutlineRecovery: { inFormalOutline: true } } as never)).toBe(false)
    expect(planningRecoverable({} as GenerationRecoveryContext)).toBe(false)
  })
  it.each(['', ' \t\n'])('蓝图正文 %j 为空且没有已提交前缀时隐藏恢复稿（#1068）', text => {
    const planningDraft = draft('open')
    const planningContinuation = { state: 'ready', remainingRange: { from: 1, to: 2 } } as GenerationRecoveryContext['planningContinuation']
    expect(planningRecoverable(context({ planningDraft }, text))).toBe(false)
    expect(planningRecoverable(context({ planningContinuation }, text))).toBe(false)
    expect(planningRecoverable(context({ planningDraft, planningContinuation }, text))).toBe(false)
  })
  it('蓝图正文为空但已有提交前缀时保留续写入口（#1068）', () => {
    const planningContinuation = { state: 'ready', remainingRange: { from: 2, to: 2 } } as GenerationRecoveryContext['planningContinuation']
    expect(planningRecoverable(context({ planningDraft: draft('open'), planningContinuation }, ''))).toBe(true)
  })
})
