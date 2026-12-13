import { authorError, catalogNote, failureOr, resultFailure } from '../i18n/app-errors'
import { AuthorNote, authorOwned, type Failure } from '../shared/failure'
import { currentInterfaceLocale } from '../stores/locale-store'

export interface IpcMutationResult {
  success: boolean
  error?: string
  failure?: Failure
}

/**
 * 说不出原因时作者看到的动作名，三种界面语言各写一份：中文接在「没能」后，
 * 英文接在 Could not 后（小写动词短语），日文接在「に失敗しました」前（名词短语）。
 */
export type ActionName = readonly [zhCN: string, enUS: string, jaJP: string]

/**
 * IPC mutations report business failures as values rather than rejected
 * promises. Convert them to exceptions so workflows cannot continue after a
 * persistence operation failed.
 *
 * 抛出的错误带着这次失败，冻结了界面语言的调用方（导出、工作流）凭它按自己的语言重新说明。
 */
export function requireIpcSuccess<T extends IpcMutationResult>(
  result: T,
  unexplained: ActionName | AuthorNote,
): T {
  if (result.success) return result
  const failure = resultFailure(result)
  const note = AuthorNote.minted(unexplained) ? unexplained : catalogNote('error.actionFailed', {
    actionZh: authorOwned(unexplained[0]), actionEn: authorOwned(unexplained[1]), actionJa: authorOwned(unexplained[2]),
  })
  throw authorError(currentInterfaceLocale(), failureOr(note, failure))
}
