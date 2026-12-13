import type { LocalizedText } from '../../i18n/core'
import { useEditorStore } from '../editor-store'
import { useLocaleStore } from '../locale-store'
import { openBuiltinEditor } from '../open-builtin-editor'
import { useProjectStore } from '../project-store'
import type { ResourcePage, WorkStage } from './navigation-intents'

const PAGE_TABS: Partial<Record<WorkStage | ResourcePage, (text: LocalizedText) => void>> = {
  architecture: text => openBuiltinEditor('world-building-editor', text('故事架构', 'Story architecture', '物語の構成'), 'world-building'),
  blueprint: text => openBuiltinEditor('chapter-card-editor', text('章节蓝图', 'Chapter blueprint', '章のブループリント'), 'chapter-card'),
  plot: text => openBuiltinEditor('narrative-thread-editor', text('剧情树与叙事线索', 'Plot tree & narrative threads', 'プロットツリーと物語の伏線'), 'narrative-thread', 'plot-tree'),
  history: text => openBuiltinEditor('version-history', text('版本历史', 'Version history', 'バージョン履歴'), 'version-history'),
  setup: text => {
    const projectKey = useProjectStore.getState().currentProject?.path
    if (projectKey) useEditorStore.getState().openFile({ id: 'config', name: text('小说配置', 'Novel configuration', '作品設定'), type: 'config', projectKey })
  },
}

export function openPageTab(page: WorkStage | ResourcePage): void {
  PAGE_TABS[page]?.(useLocaleStore.getState().text)
}
