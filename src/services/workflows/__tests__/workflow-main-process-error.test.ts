import { describe, expect, it, vi } from 'vitest'

import type { WorkflowContext } from '../../../stores/workflow-store'
import { workflowMainProcessError } from '../workflow-project-session'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { failureOf, type Failure } from '../../../shared/failure'

const fail = (uiLocale: WorkflowContext['uiLocale'], error: Failure | undefined) =>
  workflowMainProcessError(shown(uiLocale), error, '定稿事务未提交', 'The finalization transaction was not committed.', '定稿を確定できませんでした。')

describe('workflow failures carrying a main-process error (#466)', () => {
  it('登记过的错误码按界面语言解释', () => {
    expect(fail('en-US', { code: 'PROJECT_NOT_OPEN' }).message).toBe('The finalization transaction was not committed. Open a project first.')
    expect(fail('zh-CN', { code: 'PROJECT_NOT_OPEN' }).message).toBe('定稿事务未提交：请先打开项目。')
  })

  it('带名字的错误类转来的会话失效码同样按界面语言解释（#474）', () => {
    const stale = failureOf('ProjectSessionStaleError: PROJECT_SESSION_STALE')
    expect(fail('en-US', stale).message).toBe('The finalization transaction was not committed. The project was switched or reopened, and this action belonged to the earlier session, so it was rejected. Repeat it in the project that is open now.')
    expect(fail('zh-CN', stale).message).toBe('定稿事务未提交：项目已切换或重新打开，这次操作属于之前打开的项目，已拒绝执行。请在当前打开的项目里重新操作。')
  })

  it('未登记的错误码不进说明，保留在 code 上（#787）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const locale of ['zh-CN', 'en-US'] as const) {
        const failure = fail(locale, failureOf('PortableProjectArchiveError: WORKFLOW_UNREGISTERED_TEST_CODE'))
        expect(failure.message).toBe(locale === 'zh-CN' ? '定稿事务未提交：出了意外问题，暂时说不清原因。请再试一次。' : 'The finalization transaction was not committed. Something unexpected went wrong. Try again.')
        expect(failure).toHaveProperty('code', 'WORKFLOW_UNREGISTERED_TEST_CODE')
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('日文界面：概述与已登记码的原因用日文连续显示', () => {
    expect(workflowMainProcessError(shown('ja-JP'), { code: 'PROJECT_NOT_OPEN' }, '定稿事务未提交', 'The finalization transaction was not committed.', '定稿を確定できませんでした。').message)
      .toBe('定稿を確定できませんでした。先にプロジェクトを開いてください。')
  })

  it('日文界面：写了日文概述时概述也用日文', () => {
    expect(workflowMainProcessError(shown('ja-JP'), { code: 'PROJECT_NOT_OPEN' }, '第 {n} 章未提交', 'Chapter {n} was not committed.', '第 {n} 章は確定されませんでした。', { n: 2 }).message)
      .toBe('第 2 章は確定されませんでした。先にプロジェクトを開いてください。')
  })

  it('主进程没给原因时在说明后给出重试提示', () => {
    expect(fail('en-US', undefined).message).toBe('The finalization transaction was not committed. Something unexpected went wrong. Try again.')
    expect(fail('zh-CN', undefined).message).toBe('定稿事务未提交：出了意外问题，暂时说不清原因。请再试一次。')
  })
})
