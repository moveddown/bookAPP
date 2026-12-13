import type { LocalizedText } from '../../i18n/core'
import { authorError, displayedErrorMessage, resultFailure, titledFallback } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import { currentInterfaceLocale } from '../../stores/locale-store'
import type { ModelProviderResourceId } from '../../shared/model-provider-resources'
import { ipc } from '../../services/ipc-client'
import { alertError } from '../ui/AlertDialog'

export async function openModelProviderResource(resource: ModelProviderResourceId, text: LocalizedText) {
  try {
    const result = await ipc.invoke('model-provider-resource:open', resource)
    if (!result.success) throw authorError(currentInterfaceLocale(), titledFallback(note('无法打开服务商页面', 'Unable to open provider page.', 'プロバイダーのページを開けませんでした。'), resultFailure(result)))
  } catch (error) {
    alertError(displayedErrorMessage(currentInterfaceLocale(), error), { title: text('打开链接失败', 'Unable to open link', 'リンクを開けませんでした。') })
  }
}
