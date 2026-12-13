import { useEffect, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { X } from 'lucide-react'
import type { EditorTab } from '../../stores/editor-store'
import { useLocaleStore } from '../../stores/locale-store'
import { stageTabName } from './stage-text'
import { useTabDrag } from './use-tab-drag'

interface StageTabsProps {
  tabs: readonly EditorTab[]
  activeTabId: string | null
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
  onMove: (tabId: string, index: number) => void
  tabDomId: (tabId: string) => string
  panelId: string
}

export default function StageTabs({ tabs, activeTabId, onSelect, onClose, onMove, tabDomId, panelId }: StageTabsProps) {
  const text = useLocaleStore(s => s.text)
  const { strip, revealActive, labelHandlers } = useTabDrag({ tabIds: tabs.map(tab => tab.id), onSelect, onMove })

  useEffect(() => revealActive(), [activeTabId, revealActive])

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.ctrlKey && event.shiftKey && (event.key === 'PageUp' || event.key === 'PageDown')) {
      event.preventDefault()
      const moved = event.currentTarget.parentElement
      flushSync(() => onMove(tabs[index].id, event.key === 'PageUp' ? index - 1 : index + 1))
      moved?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return
    }
    const target = event.key === 'ArrowRight' ? tabs[(index + 1) % tabs.length]
      : event.key === 'ArrowLeft' ? tabs[(index - 1 + tabs.length) % tabs.length]
        : event.key === 'Home' ? tabs[0]
          : event.key === 'End' ? tabs.at(-1)
            : undefined
    if (target) {
      event.preventDefault()
      onSelect(target.id)
      strip.current?.querySelector<HTMLElement>(`#${CSS.escape(tabDomId(target.id))}`)?.focus()
    } else if (event.key === 'Delete') {
      event.preventDefault()
      onClose(tabs[index].id)
    }
  }

  return (
    <div className="stage-tabs" role="tablist" aria-label={text('已打开的页面', 'Open pages', '開いているページ')} ref={strip}>
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId
        const name = stageTabName(tab, text)
        return (
          <div key={tab.id} className="stage-tab" role="presentation" data-active={active || undefined} data-dirty={tab.dirty || undefined}>
            <button
              type="button"
              role="tab"
              id={tabDomId(tab.id)}
              className="stage-tab-label"
              aria-selected={active}
              aria-controls={active ? panelId : undefined}
              tabIndex={active ? 0 : -1}
              {...labelHandlers(tab.id)}
              onKeyDown={event => onKeyDown(event, index)}
            >
              {name}
            </button>
            <button
              type="button"
              className="stage-tab-close"
              tabIndex={-1}
              aria-label={tab.dirty
                ? text(`关闭「${name}」，有未保存的修改`, `Close “${name}” (unsaved changes)`, `「${name}」を閉じる（未保存の変更あり）`)
                : text(`关闭「${name}」`, `Close “${name}”`, `「${name}」を閉じる`)}
              onClick={() => onClose(tab.id)}
            >
              <span className="stage-tab-dirty" aria-hidden="true" />
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
