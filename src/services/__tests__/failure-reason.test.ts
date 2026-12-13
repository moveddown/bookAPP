import { expect, it } from 'vitest'

import { failureOr, failureText } from '../../i18n/app-errors'
import { shown } from '../../i18n/__tests__/shown-locale'
import { codeOf, failureCode, note } from '../../shared/failure'

const SAVE = note('草稿保存失败', 'Could not save the draft', '下書きを保存できませんでした。')

it('原因说不清时保留这一处的说明', () => {
  const zh = shown('zh-CN'); const en = shown('en-US')
  const unregistered = failureCode('SQLITE_FULL')!
  expect(failureText(zh, failureOr(SAVE, { code: unregistered }))).toBe('草稿保存失败')
  expect(failureText(en, failureOr(SAVE, { code: unregistered }))).toBe('Could not save the draft')
  expect(failureText(zh, failureOr(SAVE, { code: failureCode('PROJECT_NOT_OPEN')! }))).toBe('请先打开项目。')
  expect(failureText(zh, failureOr(SAVE, undefined))).toBe('草稿保存失败')
})

it('只有通用文案的码显示草稿保存说明，并保留原码', () => {
  for (const code of ['IPC_HANDLER_FAILED', 'PROJECT_OPERATION_FAILED'] as const) {
    const failure = failureOr(SAVE, { code })
    expect(failureText(shown('zh-CN'), failure)).toBe('草稿保存失败')
    expect(codeOf(failure)).toBe(code)
  }
})
