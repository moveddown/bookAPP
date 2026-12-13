import { ChevronDown } from 'lucide-react'
import { pluralEn } from '../../shared/plural-en'
import type { EditorTab } from '../../stores/editor-store'
import { useLocaleStore } from '../../stores/locale-store'
import { DangerConfirm } from '../ui/DangerConfirm'
import { Menu } from '../ui/Menu'
import { commandLabel } from './shortcut-keys'
import { stageTabName } from './stage-text'
import { discardAndCloseTabs, requestCloseTab } from './tab-close'

export function CloseTabsConfirm({ pending, onSettled }: { pending: readonly string[] | null; onSettled: () => void }) {
  const text = useLocaleStore(s => s.text)
  const count = pending?.length ?? 0
  return (
    <DangerConfirm
      open={pending !== null}
      onOpenChange={open => { if (!open) onSettled() }}
      title={text('放弃未保存的修改？', 'Discard unsaved changes?', '未保存の変更を破棄しますか？')}
      consequence={text(`有 ${count} 个标签有未保存的修改，关闭后这些修改会丢失。没有修改的标签已经关上。`,
        `${count} ${pluralEn(count, 'tab')} ${pluralEn(count, 'has', 'have')} unsaved changes. Closing discards them. Tabs without changes are already closed.`,
        `${count}個のタブに未保存の変更があり、閉じると失われます。変更のないタブは閉じました。`)}
      recoverability={text(`丢弃后无法恢复。想保留就选「继续编辑」，再按 ${commandLabel('s')} 保存。`, `This cannot be undone. Choose “Keep editing” and press ${commandLabel('s')} to keep them.`, `破棄した変更は復元できません。残すには「編集を続ける」を選び、${commandLabel('s')}で保存してください。`)}
      confirmLabel={text('放弃并关闭', 'Discard and close', '変更を破棄して閉じる')}
      cancelLabel={text('继续编辑', 'Keep editing', '編集を続ける')}
      onConfirm={() => {
        if (pending) discardAndCloseTabs(pending)
        onSettled()
      }}
    />
  )
}

export default function StageTabMenu({ tabs, activeTabId, onSelect, onCloseMany }: {
  tabs: readonly EditorTab[]
  activeTabId: string | null
  onSelect: (tabId: string) => void
  onCloseMany: (tabIds: readonly string[]) => void
}) {
  const text = useLocaleStore(s => s.text)
  const index = tabs.findIndex(tab => tab.id === activeTabId)
  const ids = (list: readonly EditorTab[]) => list.map(tab => tab.id)

  return (
    <div className="stage-tab-menu">
      <Menu
        label={text('标签操作', 'Tab actions', 'タブの操作')}
        icon={<ChevronDown size={14} aria-hidden />}
        align="end"
        groups={[
          { id: 'open', label: text('已打开的页面', 'Open pages', '開いているページ'), items: tabs.map(tab => ({
            id: tab.id,
            label: tab.id === activeTabId ? text(`${stageTabName(tab, text)}（当前）`, `${stageTabName(tab, text)} (current)`, `${stageTabName(tab, text)}（現在）`) : stageTabName(tab, text),
            onSelect: () => onSelect(tab.id),
          })) },
          { id: 'close', items: [
            { id: 'close-active', label: text('关闭当前标签', 'Close this tab', '現在のタブを閉じる'), disabled: index < 0, onSelect: () => { if (activeTabId) requestCloseTab(activeTabId) } },
            { id: 'close-others', label: text('关闭其他标签', 'Close other tabs', '他のタブを閉じる'), disabled: tabs.length < 2, onSelect: () => onCloseMany(ids(tabs.filter(tab => tab.id !== activeTabId))) },
            { id: 'close-right', label: text('关闭右侧标签', 'Close tabs to the right', '右側のタブを閉じる'), disabled: index < 0 || index === tabs.length - 1, onSelect: () => onCloseMany(ids(tabs.slice(index + 1))) },
            { id: 'close-all', label: text('关闭全部标签', 'Close all tabs', 'すべてのタブを閉じる'), onSelect: () => onCloseMany(ids(tabs)) },
          ] },
        ]}
      />
    </div>
  )
}
