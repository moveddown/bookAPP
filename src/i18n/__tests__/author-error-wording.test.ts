import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { catalogNote, displayedErrorMessage, failureText, importFailureRecord, wireFailure } from '../app-errors'
import { SUPPORTED_LOCALES } from '../types'
import { enUS } from '../messages/en-US'
import { jaJP } from '../messages/ja-JP'
import { zhCN } from '../messages/zh-CN'
import { note } from '../../shared/failure'
import { shown } from './shown-locale'
import { REPO_ROOT, repoSourceFiles } from '../../../test/helpers/repo-source-files'

const INTERNAL_TERMS = /身份|结构化|UTF-8 字节|持久检查点|资源只读|識別情報|構造化|\bidentit(?:y|ies)\b|\bstructured\b/iu
const LITERAL = String.raw`(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\x60(?:[^\x60\\]|\\.)*\x60)`
const NOTE_CALL = new RegExp(String.raw`\bnote\(\s*(${LITERAL})\s*,\s*(${LITERAL})\s*,\s*(${LITERAL})`, 'gu')

const sourceFiles = (directory: string) => repoSourceFiles(directory)
  .filter(path => /\.tsx?$/u.test(path) && !path.includes('/__tests__/') && !/\.test\.tsx?$/u.test(path))

describe('作者看到的报错不露码、不用内部用词', () => {
  it('作者可见的说明（note 三语与报错目录）不出现「身份」「结构化」等内部用词', () => {
    const notes = ['src', 'electron'].flatMap(sourceFiles).flatMap(path =>
      [...readFileSync(join(REPO_ROOT, path), 'utf8').matchAll(NOTE_CALL)].flatMap(match => match.slice(1, 4).map(copy => `${path}: ${copy}`)))
    const catalog = [zhCN, enUS, jaJP].flatMap(messages => Object.entries(messages)
      .filter(([key]) => key.startsWith('error.')).map(([key, copy]) => `${key}: ${copy}`))
    expect(notes.length).toBeGreaterThan(500)
    expect([...notes, ...catalog].filter(copy => INTERNAL_TERMS.test(copy.slice(copy.indexOf(': ') + 2)))).toEqual([])
  })

  it('日文导入报错沿用作者原稿、取り込み、登場人物一覧和人物の提案', () => {
    expect.soft(Object.values(jaJP).join('\n')).not.toContain('著者原稿')
    expect.soft(jaJP['error.blueprintClearImportRunning']).toBe('取り込みがまだブループリントを推定しています。止まってから消去してください。')
    expect.soft(jaJP['error.importRosterUnsafe']).toBe('登場人物一覧を安全に取り込めません。先に旧プロジェクトの修復を終えるか、データの不整合を解消してください。')
    expect(jaJP['error.importBlueprintSyncFailed']).toBe('第 {start}–{end} 章の取り込みブループリントは確定しましたが、人物の提案の同期に失敗しました。同期の記録を使って安全にやり直せます。ブループリントを作り直す必要はありません。')
  })

  it.each([
    ['zh-CN', '项目目录已删除'], ['en-US', 'The project folder was deleted'], ['ja-JP', 'プロジェクトのフォルダーは削除しました'],
  ] as const)('%s 的绑定清理与最近项目列表更新都失败时，删除结果只说明一次', (locale, deleted) => {
    const message = failureText(shown(locale), { code: 'PROJECT_DELETE_BINDING_AND_RECENT_LIST_FAILED' })
    expect(message.split(deleted)).toHaveLength(2)
  })

  it('AI 生成的小说配置写进作品后作品被切换：说明已保存，不退回成通用说明', () => {
    const error = new Error('GENERATION_CONFIG_COMMIT_FAILED')
    expect(displayedErrorMessage(shown('zh-CN'), error)).toBe('AI 生成的小说配置已保存。保存时作品被切换了，请重新打开该作品查看。')
    for (const locale of SUPPORTED_LOCALES) {
      expect(displayedErrorMessage(shown(locale), error)).not.toBe(displayedErrorMessage(shown(locale), new Error('UNKNOWN_CODE_SAMPLE')))
    }
  })

  it('修订稿合并不了时用作者的话说，不出现「身份」「资源」', () => {
    const shownText = (locale: (typeof SUPPORTED_LOCALES)[number]) => failureText(shown(locale), { note: catalogNote('error.mergeTargetUnresolved') })
    expect(shownText('zh-CN')).toBe('没能合并修订稿：草稿只读，或找不到对应的草稿和修订稿。')
    expect(shownText('en-US')).toBe('Could not merge the revision: the draft is read-only, or its draft or revision could not be found.')
    expect(shownText('ja-JP')).toBe('改稿を統合できませんでした。草稿が読み取り専用か、対応する草稿と改稿が見つかりません。')
  })

  it('旧版存下的「没能{action}」记录升级后读出来，不露没替换的占位符', () => {
    const stored = wireFailure(importFailureRecord({ code: 'IMPORT_RUN_FAILED', note: { key: 'error.actionFailed', params: { action: '保存故事架构' } } }))
    for (const locale of SUPPORTED_LOCALES) {
      expect(failureText(shown(locale), stored)).not.toMatch(/[{}]/u)
    }
  })

  it('中文说明后面接原因时不出现「。：」', () => {
    const failure = { note: note('情节大纲没能保存。', 'The plot outline could not be saved.', 'プロットの大筋を保存できませんでした。'), because: { note: note('磁盘已满。', 'The disk is full.', 'ディスクがいっぱいです。') } }
    expect(failureText(shown('zh-CN'), failure)).toBe('情节大纲没能保存：磁盘已满。')
    expect(failureText(shown('en-US'), failure)).toBe('The plot outline could not be saved. The disk is full.')
  })
})
