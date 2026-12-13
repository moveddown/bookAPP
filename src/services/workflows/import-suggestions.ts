import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type { NovelConfig } from '../../shared/ipc-channels'
import type { ProjectCoreData } from '../../../electron/repositories/project-core-repository'
import type { ImportFillField, ImportFillSuggestion } from '../../shared/import-fill-empty'
import { ipc } from '../ipc-client'
import { specificWriteFailure } from '../specific-write-failure'
import { authorError } from '../../i18n/app-errors'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore } from '../../stores/editor-store'
import { createProjectArchTabId, shouldSyncProjectArchTab } from '../../components/editor/arch-file-refresh-policy'
import { isProjectSessionCurrent } from '../../components/project-session-gate'
import { globalEventBus } from '../../shared/event-bus'

const SUGGESTION_STAGES = ['global', 'style'] as const

function normalized(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value
}

function suggestionsOf(effectReceipt: unknown): ImportFillSuggestion[] {
  const receipt = effectReceipt as { mode?: string; suggestions?: ImportFillSuggestion[] } | undefined
  return receipt?.mode === 'fill-empty' && Array.isArray(receipt.suggestions) ? receipt.suggestions : []
}

export async function loadPendingImportSuggestions(
  runId: string,
  session: ProjectSessionContext,
  projectPath: string,
): Promise<ImportFillSuggestion[]> {
  const receipts = await Promise.all(SUGGESTION_STAGES.map(stage => ipc.invokeWithProjectSession(
    session, 'db:import-run-effect-receipt-get', runId, stage, 'done', projectPath,
  )))
  const suggestions = receipts.flatMap(receipt => receipt?.state === 'committed' ? suggestionsOf(receipt.effectReceipt) : [])
  if (suggestions.length === 0) return []
  const core = await ipc.invokeWithProjectSession(session, 'db:project-core-get', projectPath)
  if (!core) return []
  return suggestions
    .map(item => ({ ...item, current: normalized(core[item.field]) as string | number }))
    .filter(item => item.current !== item.inferred)
}

export function configFieldsFromCore(core: ProjectCoreData): Partial<NovelConfig> {
  return {
    genre: core.genre,
    subGenre: core.subGenre,
    targetAudience: core.targetAudience,
    totalChapters: core.totalChapters,
    wordsPerChapter: core.wordsPerChapter,
    plotStructure: core.plotStructure as NovelConfig['plotStructure'],
    narrativePOV: core.narrativePov as NovelConfig['narrativePOV'],
    writingStyle: core.writingStyle,
    globalGuidance: core.globalGuidance,
    goldenFinger: core.goldenFinger,
    coreOutline: core.coreOutline,
    worldSetting: core.worldSetting,
    protagonistProfile: core.protagonistProfile,
  }
}

const ARCH_FIELDS = ['premise', 'worldbuilding', 'synopsis'] as const

function publishAdoptedArchitecture(core: ProjectCoreData, fields: ReadonlySet<string>, session: ProjectSessionContext, runId: string): void {
  const store = useEditorStore.getState()
  for (const field of ARCH_FIELDS) {
    if (!fields.has(field)) continue
    const tabId = createProjectArchTabId(session.projectPath, `ai-novel://core/${field}`)
    const tab = store.tabs.find(item => item.id === tabId)
    if (tab && shouldSyncProjectArchTab(tab, session.projectPath)) {
      const content = core[field] ?? ''
      store.syncTabContent(tabId, content)
      store.markTabSaved(tabId, content)
    }
    globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: `${field}.md`, projectPath: session.projectPath, projectSession: session, runId })
  }
}

export async function adoptImportSuggestions(
  items: readonly ImportFillSuggestion[],
  session: ProjectSessionContext,
  projectPath: string,
  runId: string,
): Promise<void> {
  const atClick = useProjectStore.getState().currentProject?.novelConfig
  const patch = Object.fromEntries(items.map(item => [item.field, item.inferred])) as Partial<Record<ImportFillField, string | number>>
  const result = await ipc.invokeWithProjectSession(session, 'db:project-core-update', patch as Partial<ProjectCoreData>, projectPath)
  if (!result.success) throw authorError(currentInterfaceLocale(), specificWriteFailure(result) ?? { code: 'PROJECT_CORE_UPDATE_FAILED' })
  const core = await ipc.invokeWithProjectSession(session, 'db:project-core-get', projectPath)
  if (core) {
    const keys = new Set<string>(items.map(item => item.field === 'narrativePov' ? 'narrativePOV' : item.field))
    const adopted = Object.entries(configFieldsFromCore(core)).filter(([key]) => keys.has(key)) as [keyof NovelConfig, unknown][]
    const now = useProjectStore.getState().currentProject?.novelConfig
    const editedSinceClick = ([key]: [keyof NovelConfig, unknown]) => JSON.stringify(now?.[key]) !== JSON.stringify(atClick?.[key])
    const publish = (entries: [keyof NovelConfig, unknown][], keep: 'none' | 'current') => {
      if (entries.length > 0) useProjectStore.getState().publishSavedNovelConfig(Object.fromEntries(entries), session, keep)
    }
    publish(adopted.filter(entry => !editedSinceClick(entry)), 'none')
    publish(adopted.filter(editedSinceClick), 'current')
    if (isProjectSessionCurrent(session)) publishAdoptedArchitecture(core, new Set(items.map(item => item.field)), session, runId)
  }
}
