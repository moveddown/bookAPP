import { describe, expect, it, vi } from 'vitest'
import { workflowMainProcessError } from '../../services/workflows/workflow-project-session'
import { note } from '../../shared/failure'
import { failureText, reasonOf, titledFailure, titledFallback } from '../app-errors'
import { shown } from './shown-locale'

const zh = shown('zh-CN')
const title = note('保存失败', 'Save failed.', '保存できませんでした。')
const ipcFailure = { code: 'IPC_HANDLER_FAILED' } as const

describe('只有标题的失败提示', () => {
  it.each([
    [zh, '保存失败：出了意外问题，暂时说不清原因。请再试一次。'],
    [shown('en-US'), 'Save failed. Something unexpected went wrong. Try again.'],
  ] as const)('说不清原因时在标题后给出重试提示（%s）', (locale, expected) => {
    expect(failureText(locale, titledFailure(title, ipcFailure))).toBe(expected)
  })

  it('没有原因时也给出重试提示', () => {
    expect(failureText(zh, titledFailure(title, undefined))).toBe('保存失败：出了意外问题，暂时说不清原因。请再试一次。')
  })

  it('中间层说不清时显示深层的具体原因', () => {
    const diskFull = note('磁盘已满。', 'The disk is full.', 'ディスクがいっぱいです。')
    expect(failureText(zh, titledFailure(title, { ...ipcFailure, because: { note: diskFull } }))).toBe('保存失败：磁盘已满。')
  })

  it('有专用文案的错误码显示自己的说明', () => {
    expect(failureText(zh, titledFailure(title, { code: 'PROJECT_NOT_OPEN' }))).toBe('保存失败：请先打开项目。')
  })

  it('没登记的码不进提示，记进控制台', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(failureText(zh, titledFailure(title, { code: 'TITLED_TEST_UNREGISTERED' }))).toBe('保存失败：出了意外问题，暂时说不清原因。请再试一次。')
      expect(warn.mock.calls.flat().join(' ')).toContain('TITLED_TEST_UNREGISTERED')
    } finally {
      warn.mockRestore()
    }
  })

  it('嵌套标题只在末尾给出一次重试提示', () => {
    const error = workflowMainProcessError(zh, ipcFailure, '保存副本失败', 'Could not save the copy.', 'コピーを保存できませんでした。')
    expect(failureText(zh, titledFailure(title, reasonOf(error)))).toBe('保存失败：保存副本失败：出了意外问题，暂时说不清原因。请再试一次。')
  })
})

describe('只有标题的兜底提示', () => {
  it.each([
    [zh, ipcFailure, '保存失败：出了意外问题，暂时说不清原因。请再试一次。'],
    [shown('en-US'), ipcFailure, 'Save failed. Something unexpected went wrong. Try again.'],
    [zh, { code: 'PROJECT_NOT_OPEN' }, '请先打开项目。'],
    [zh, undefined, '保存失败：出了意外问题，暂时说不清原因。请再试一次。'],
  ] as const)('按失败原因显示文案（%s，%o）', (locale, failure, expected) => {
    expect(failureText(locale, titledFallback(title, failure))).toBe(expected)
  })
})
