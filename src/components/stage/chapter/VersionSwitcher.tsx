import type { LocalizedText } from '../../../i18n/core'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { draftResourceUri } from '../../../shared/project-paths'
import { useEffect, useState, type KeyboardEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import { DRAFT_STATUS_INFO } from '../../../shared/draft-status'
import { sameProjectSessionContext } from '../../../shared/project-session-context'
import { sqliteTime } from '../../../shared/sqlite-time'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { useAnchoredLayer } from '../../ui/use-anchored-layer'
import { InkDialog } from '../InkDialog'
import { openDraftInChapterView, swapChapterTab } from './chapter-tab-routing'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

function versionName(draft: DraftMeta, text: LocalizedText): string {
  const [zh, en, ja] = DRAFT_STATUS_INFO[draft.status].label
  return text(`${zh} v${draft.version}`, `${en} v${draft.version}`, `${ja} v${draft.version}`)
}

export default function VersionSwitcher({ tab, current, label, title, disabled, whileSwitching, onSave }: {
  tab: EditorTab
  current: DraftMeta
  label: string
  title: string
  disabled: boolean
  whileSwitching: (run: () => Promise<void>) => Promise<void>
  onSave: () => Promise<void>
}) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const draftUnits = useDraftUnits()
  const project = useProjectStore(s => s.currentProject)
  const draftSession = useDraftStore(s => s.dataProjectSession)
  const chapterDrafts = useDraftStore(s => s.draftsByChapter[current.chapterNumber])
  const { open, layerId, anchorRef, triggerRef, layerRef, renderLayer, toggle, close } = useAnchoredLayer('end')
  const [showArchived, setShowArchived] = useState(current.status === 'archived')
  const [pending, setPending] = useState<DraftMeta | null>(null)
  const [busy, setBusy] = useState(false)

  const session = captureProjectSession(project)
  const drafts = session && sameProjectSessionContext(draftSession, session) && chapterDrafts ? chapterDrafts : [current]
  const sorted = [...drafts].sort((a, b) => b.version - a.version)
  const active = sorted.filter(draft => draft.status !== 'archived')
  const archived = sorted.filter(draft => draft.status === 'archived')
  const shown = showArchived ? [...active, ...archived] : active

  useEffect(() => {
    if (open) layerRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
  }, [open, layerRef])

  const swapTo = (draft: DraftMeta) => whileSwitching(async () => {
    const projectSession = captureProjectSession(useProjectStore.getState().currentProject)
    if (!projectSession) return
    await swapChapterTab(tab.id, () => openDraftInChapterView(draft, title, projectSession))
  })

  const choose = (draft: DraftMeta) => {
    close(true)
    const filePath = draftResourceUri(draft.id)
    if (filePath === tab.filePath) return
    const editor = useEditorStore.getState()
    const opened = editor.tabs.find(candidate => candidate.type === 'chapter' && candidate.projectKey === tab.projectKey && filePath === candidate.filePath)
    if (opened) {
      editor.setActiveTab(opened.id)
      return
    }
    const latest = editor.tabs.find(candidate => candidate.id === tab.id)
    if (latest?.dirty) setPending(draft)
    else void swapTo(draft)
  }

  const settle = async (save: boolean) => {
    const draft = pending
    if (!draft) return
    setBusy(true)
    await ignoreFailure('draft save or version switch failed', async () => {
      if (save) {
        await onSave()
        if (useEditorStore.getState().tabs.find(candidate => candidate.id === tab.id)?.dirty) return
      }
      setPending(null)
      await swapTo(draft)
    })
    setBusy(false)
  }

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(layerRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? items[(index + 1) % items.length]
      : event.key === 'ArrowUp' ? items[(index - 1 + items.length) % items.length] : undefined
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }

  const row = (draft: DraftMeta) => (
    <button
      key={draft.id}
      type="button"
      role="menuitemradio"
      aria-checked={draft.id === current.id}
      className="pi-menu-item stage-ch-version-item"
      tabIndex={-1}
      onClick={() => choose(draft)}
    >
      <span>{versionName(draft, text)}{draft.id === current.id && <span className="stage-ch-version-current">{text(' · 当前', ' · open', ' · 表示中')}</span>}</span>
      <small>
        {draft.wordCount !== undefined ? `${draftUnits.amount(draft.wordCount)} · ` : ''}
        {sqliteTime(draft.updatedAt ?? draft.createdAt).toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
      </small>
    </button>
  )

  return (
    <div className="pi-anchor" ref={anchorRef}>
      <Button
        ref={triggerRef}
        variant="secondary"
        size="sm"
        className="stage-ch-version"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? layerId : undefined}
        aria-label={text(`本章版本：${label}`, `Chapter versions: ${label}`, `この章のバージョン：${label}`)}
        disabled={disabled}
        onClick={toggle}
      >
        {label}<ChevronDown size={13} aria-hidden />
      </Button>
      {open && renderLayer(
        <div id={layerId} ref={layerRef} role="menu" aria-label={text('本章版本', 'Chapter versions', 'この章のバージョン')} className="pi-menu stage-ch-versions" onKeyDown={moveFocus}>
          <div className="pi-menu-label" aria-hidden>{text('本章版本', 'Chapter versions', 'この章のバージョン')}</div>
          {shown.map(row)}
          {archived.length > 0 && (
            <>
              <div role="separator" className="pi-menu-sep" />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showArchived}
                className="pi-menu-item"
                tabIndex={-1}
                onClick={() => setShowArchived(value => !value)}
              >
                {text(`显示已归档（${archived.length}）`, `Show archived (${archived.length})`, `アーカイブ済みを表示（${archived.length}件）`)}
              </button>
            </>
          )}
        </div>,
      )}
      <InkDialog
        open={pending !== null}
        onOpenChange={next => { if (!next && !busy) setPending(null) }}
        title={text('切换前保存修改？', 'Save changes before switching?', '切り替える前に変更を保存しますか？')}
        description={text(
          `「${label}」有未保存的修改。保存后再打开${pending ? versionName(pending, text) : ''}，或放弃这些修改。`,
          `“${label}” has unsaved changes. Save them before opening ${pending ? versionName(pending, text) : ''}, or discard them.`,
          `「${label}」に未保存の変更があります。${pending ? versionName(pending, text) : ''}を開く前に、変更を保存するか破棄してください。`,
        )}
        footer={(
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setPending(null)}>{text('继续编辑', 'Keep editing', '編集を続ける')}</Button>
            <Button variant="danger" disabled={busy} onClick={() => void settle(false)}>{text('放弃修改并切换', 'Discard and switch', '変更を破棄して切り替え')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void settle(true)}>{text('保存并切换', 'Save and switch', '保存して切り替え')}</Button>
          </>
        )}
      />
    </div>
  )
}
