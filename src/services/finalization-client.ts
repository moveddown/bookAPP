import type { FinalizationIpcResult } from '../../electron/services/finalization-service'
import { authorError, receivedIpcResult } from '../i18n/app-errors'
import { note } from '../shared/failure'
import { getActiveProjectSessionContext, sameProjectSessionContext } from '../shared/project-session-context'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import type { FinalizationSnapshot } from './finalization-snapshot'
import { currentInterfaceLocale } from '../stores/locale-store'

interface AiNovelInvokeApi {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
}

function getAiNovelApi(): AiNovelInvokeApi {
  const api = (window as unknown as { aiNovelAPI?: AiNovelInvokeApi }).aiNovelAPI
  // i18n-exempt: 只在 Electron 以外（单元测试、纯浏览器调试）出现，作者用的桌面应用总有 aiNovelAPI
  // i18n-exempt: 只在 Electron 以外（单元测试、纯浏览器调试）出现，作者用的桌面应用总有 aiNovelAPI
  if (!api) throw new Error('不在 Electron 环境中，无法提交定稿')
  return api
}

export async function commitFinalizationSnapshot(
  snapshot: FinalizationSnapshot,
): Promise<FinalizationIpcResult> {
  const currentSession = getActiveProjectSessionContext()
  if (!sameProjectSessionContext(snapshot.projectSession, currentSession)) {
    throw authorError(currentInterfaceLocale(), { note: note('项目会话已变化，已拒绝提交旧定稿快照', 'The book session changed, so the earlier finalization was not submitted.', 'プロジェクトのセッションが切り替わったため、以前の定稿データを送信しませんでした。') })
  }
  return receivedIpcResult(await getAiNovelApi().invoke(
    'finalization:commit',
    snapshot,
    snapshot.projectSession,
  ) as FinalizationIpcResult)
}

export async function retryFinalizationPublication(
  finalizationId: string,
  projectSession: ProjectSessionContext,
): Promise<FinalizationIpcResult> {
  const currentSession = getActiveProjectSessionContext()
  if (!sameProjectSessionContext(projectSession, currentSession)) {
    throw authorError(currentInterfaceLocale(), { note: note('项目会话已变化，已拒绝实体稿重试', 'The book session changed, so the manuscript file was not written again.', 'プロジェクトのセッションが切り替わったため、原稿ファイルへの反映を再試行できませんでした。') })
  }
  return receivedIpcResult(await getAiNovelApi().invoke(
    'finalization:retry',
    finalizationId,
    projectSession,
  ) as FinalizationIpcResult)
}
