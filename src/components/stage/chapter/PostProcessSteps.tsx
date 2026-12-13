import type { LocalizedText } from '../../../i18n/core'
import { RefreshCw } from 'lucide-react'
import { finalizationStepErrorMessage, getChapterFinalizeScope } from '../../../services/workflows/workflow-utils'
import { planFinalizationRetry } from '../../../shared/finalization-step-error'
import { postProcessStepName } from '../../../shared/run-step-names'
import type { ErrorDisplayLocale } from '../../../i18n/types'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { usePostProcessStatus } from '../../ui/use-post-process-status'

function stepDetail(presentation: 'success' | 'pending' | 'failed' | 'retired', error: string | undefined, text: LocalizedText, locale: ErrorDisplayLocale): string {
  if (presentation === 'success') return text('完成', 'Done', '完了')
  if (presentation === 'retired') return text('这一步来自旧版本，现在的定稿流程已不再运行它，无需处理。', 'This step is from an earlier version and is no longer part of finalization. Nothing to do here.', 'このステップは旧バージョンのもので、現在の定稿では実行されません。対応は不要です。')
  if (presentation === 'pending') return text('处理中', 'In progress', '処理中')
  return error ? finalizationStepErrorMessage(locale, error, text) : text('失败', 'Failed', '失敗')
}

export default function PostProcessSteps({ chapterNumber, publication, busy, onRetryStep, onRetryFailed, onRetryPublication }: {
  chapterNumber: number
  publication: 'pending' | 'published' | undefined
  busy: boolean
  onRetryStep: (stepKey: string) => void
  onRetryFailed: () => void
  onRetryPublication: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const { status, loading, steps } = usePostProcessStatus(getChapterFinalizeScope(chapterNumber), busy)
  if (loading && !publication) return null

  const plan = planFinalizationRetry(status?.steps ?? {})
  const rows = [
    ...(publication ? [{
      key: 'publication',
      label: text('正文文件', 'Manuscript file', '本文ファイル'),
      presentation: publication === 'published' ? 'success' as const : 'failed' as const,
      detail: publication === 'published'
        ? text('已写入项目目录', 'Written to the project folder', 'プロジェクトフォルダーに書き込みました。')
        : text('定稿已提交，正文文件还没写入', 'Finalization is committed; the manuscript file is not written yet', '定稿は保存済みですが、本文ファイルはまだ書き込まれていません。'),
      retry: onRetryPublication,
      retryable: true,
      retryLabel: text('重新写入正文', 'Write again', '本文を再度書き込む'),
    }] : []),
    ...steps.map(({ key, step, presentation: shown }) => {
      const presentation = plan.retired.has(key) ? 'retired' as const : shown
      return {
        key,
        label: postProcessStepName(locale, key, step),
        presentation,
        detail: stepDetail(presentation, step.error, text, locale),
        retry: () => onRetryStep(key),
        retryable: plan.rows.has(key),
        retryLabel: text('重试', 'Retry', '再試行'),
      }
    }),
  ]
  if (rows.length === 0) return null
  const done = rows.filter(row => row.presentation === 'success').length
  const total = rows.filter(row => row.presentation !== 'retired').length
  const cardRetry = steps.some(row => row.presentation === 'failed' && plan.card.includes(row.key))

  return (
    <section className="stage-ch-post" aria-label={text('定稿后处理', 'Post-finalization steps', '定稿後処理')}>
      <div className="stage-ch-post-head">
        <h2 className="stage-ch-post-title">
          {text('定稿后处理', 'After finalization', '定稿後処理')}
          <small>{text(`${done} / ${total} 完成`, `${done} / ${total} done`, `${done} / ${total} 完了`)}</small>
        </h2>
        {cardRetry && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={onRetryFailed}>
            <RefreshCw size={13} aria-hidden />{text('重试失败步骤', 'Retry failed steps', '失敗したステップを再試行')}
          </Button>
        )}
      </div>
      <ol className="stage-ch-post-steps">
        {rows.map(row => (
          <li key={row.key} className="stage-ch-post-step" data-state={row.presentation}>
            <b>{row.label}</b>
            <span className="stage-ch-post-detail">{row.detail}</span>
            {row.presentation === 'failed' && row.retryable && (
              <Button variant="text" size="sm" disabled={busy} onClick={row.retry}>{row.retryLabel}</Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
