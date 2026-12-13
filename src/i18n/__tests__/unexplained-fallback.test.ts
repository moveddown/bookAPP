import { describe, expect, it } from 'vitest'
import { authorError, authorErrorOr, displayedErrorMessage, failureText } from '../app-errors'
import { translate } from '../core'
import { note } from '../../shared/failure'
import { shown } from './shown-locale'

const zh = shown('zh-CN')
const failure = { code: 'IPC_HANDLER_FAILED' } as const
const fallback = note('草稿没能保存。', 'The draft was not saved.', '草稿を保存できませんでした。')

describe('调用点的失败说明', () => {
  it('通用失败显示调用点的说明，保留原码', () => {
    expect(authorErrorOr(zh, failure, fallback)).toMatchObject({ message: '草稿没能保存。', code: failure.code })
  })

  it('失败自带说明或专用文案时优先显示', () => {
    const reason = note('草稿已锁定。', 'The draft is locked.', '草稿はロックされています。')
    expect(authorErrorOr(zh, { ...failure, note: reason }, fallback).message).toBe('草稿已锁定。')
    expect(authorErrorOr(zh, { code: 'PROJECT_NOT_OPEN' }, fallback).message).toBe('请先打开项目。')
  })

  it.each([new Error(failure.code), authorError(zh, failure)])('%s 只在调用点有说明时替换通用句', error => {
    expect(displayedErrorMessage(zh, error)).toBe(translate(zh, 'error.ipcHandlerFailed'))
    expect(displayedErrorMessage(zh, error, '草稿没能保存。')).toBe('草稿没能保存。')
  })

  it('显示失败时用调用点的说明替换通用句', () => {
    expect(failureText(zh, failure, { fallback })).toBe('草稿没能保存。')
  })

  it('具体说明后不再接通用原因', () => {
    expect(failureText(zh, { note: fallback, because: failure })).toBe('草稿没能保存。')
    expect(failureText(zh, { note: fallback, because: { ...failure, because: { note: note('磁盘已满。', 'The disk is full.', 'ディスクがいっぱいです。') } } })).toBe('草稿没能保存：磁盘已满。')
  })
})
