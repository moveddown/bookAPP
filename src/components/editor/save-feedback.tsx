import { useLocaleStore } from '../../stores/locale-store'

export type SaveOutcome = 'idle' | 'saved' | 'failed'

export function SaveFeedback({
  dirty,
  saving,
  outcome,
}: {
  dirty: boolean
  saving: boolean
  outcome: SaveOutcome
}) {
  const text = useLocaleStore(state => state.text)
  const label = saving
    ? text('保存中...', 'Saving...', '保存中…')
    : outcome === 'failed'
      ? text('保存失败', 'Save failed', '保存に失敗しました。')
      : dirty
        ? text('未保存', 'Unsaved', '未保存')
        : outcome === 'saved'
          ? text('已保存', 'Saved', '保存済み')
          : null
  if (!label) return null

  return (
    <span
      role={outcome === 'failed' ? 'alert' : 'status'}
      className="text-xs"
      style={{
        color: outcome === 'failed'
          ? 'var(--danger)'
          : dirty
            ? 'var(--warn)'
            : 'var(--ink-3)',
      }}
    >
      {label}
    </span>
  )
}
