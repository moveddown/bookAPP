import type {
  BlueprintCharacterSyncCompletionReceipt,
  BlueprintCharacterSyncOperation,
} from '../../../electron/repositories/blueprint-repository'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { resultFailure, authorError } from '../../i18n/app-errors'
import { copyLocale, errorLocaleForRun } from '../../i18n/core'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { ipc } from '../ipc-client'
import { syncBlueprintCharacterCandidates } from './blueprint-character-sync'
import { workflowMainProcessError } from './workflow-project-session'
import { note } from '../../shared/failure'
import { currentInterfaceLocale } from '../../stores/locale-store'

export type DirectoryCharacterSyncReceipt = BlueprintCharacterSyncCompletionReceipt

export async function listPendingDirectoryCharacterSyncs(
  expectedProjectPath: string,
  projectSession: ProjectSessionContext,
): Promise<BlueprintCharacterSyncOperation[]> {
  return ipc.invokeWithProjectSession(
    projectSession,
    'db:blueprint-character-sync-list-pending',
    expectedProjectPath,
  )
}

export async function retryDirectoryCharacterSync(
  operationId: string,
  expectedProjectPath: string,
  projectSession: ProjectSessionContext,
  interfaceLocale: ErrorDisplayLocale,
): Promise<DirectoryCharacterSyncReceipt> {
  const uiLocale = copyLocale(interfaceLocale)
  const operation = await ipc.invokeWithProjectSession(
    projectSession,
    'db:blueprint-character-sync-get',
    operationId,
    expectedProjectPath,
  )
  if (!operation) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('待重试的蓝图角色提议操作不存在', 'The pending blueprint character-proposal operation no longer exists.', '再試行するブループリントの人物提案が見つかりません。') })
  }
  if (operation.status === 'completed') {
    if (!operation.completionReceipt) {
      throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('蓝图角色提议完成操作缺少回执', 'The completed blueprint character-proposal operation has no receipt.', 'ブループリントの人物提案は処理済みですが、完了記録がありません。') })
    }
    return operation.completionReceipt
  }

  await syncBlueprintCharacterCandidates(
    operation.characterSyncInput,
    expectedProjectPath,
    projectSession,
    operation.operationId,
  )
  const completed = await ipc.invokeWithProjectSession(
    projectSession,
    'db:blueprint-character-sync-complete',
    operation.operationId,
    expectedProjectPath,
  )
  if (!completed.success || completed.operation?.status !== 'completed') {
    const failure = resultFailure(completed)
    const claimsRosterUnchanged = failure?.code === 'CHARACTER_ROSTER_WRITE_FAILED'
    throw workflowMainProcessError(
      interfaceLocale,
      claimsRosterUnchanged ? undefined : failure,
      '蓝图角色提议已保存，但回执未能持久化',
      'The blueprint character proposals were saved, but their receipt could not be stored.',
      'ブループリントの人物提案は保存済みですが、完了記録を保存できませんでした。',
    )
  }
  if (!completed.operation.completionReceipt) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('蓝图角色提议回执回读失败', 'Could not read back the blueprint character-proposal receipt.', 'ブループリントの人物提案の完了記録を読み込めませんでした。') })
  }
  return completed.operation.completionReceipt
}

export async function retryAllPendingDirectoryCharacterSyncs(
  expectedProjectPath: string,
  projectSession: ProjectSessionContext,
  interfaceLocale: ErrorDisplayLocale,
): Promise<DirectoryCharacterSyncReceipt[]> {
  const pending = await listPendingDirectoryCharacterSyncs(expectedProjectPath, projectSession)
  const receipts: DirectoryCharacterSyncReceipt[] = []
  for (const operation of pending) {
    receipts.push(await retryDirectoryCharacterSync(
      operation.operationId,
      expectedProjectPath,
      projectSession,
      interfaceLocale,
    ))
  }
  return receipts
}
