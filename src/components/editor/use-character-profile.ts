import { useEffect, useRef, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { registerEditorExitSaveHandler, useEditorStore } from '../../stores/editor-store'
import { CHARACTER_DRAFT_TAB, getProjectEditorDraft, parseProjectEditorDraftLedger } from '../../stores/project-editor-draft-ledger'
import { useWorkflowStore } from '../../stores/workflow-store'
import { useCharacterStore, characterSelectionKey, readCharacterDraftLedger, type CharacterCard } from '../../stores/character-store'
import { rosterStateChanged } from './character-state-fields'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { formatRelationshipsForEditor } from '../../shared/relationship-presentation'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../project-session-gate'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type { SaveOutcome } from './save-feedback'
import { displayedErrorMessage } from '../../i18n/app-errors'

export function useCharacterProfile(projectKey: string) {
  const currentProject = useProjectStore(s => s.currentProject)
  const addLog = useWorkflowStore(s => s.addLog)
  const characters = useCharacterStore(s => s.characters)
  const dataProjectKey = useCharacterStore(s => s.dataProjectKey)
  const loadingProjectKey = useCharacterStore(s => s.loadingProjectKey)
  const lastError = useCharacterStore(s => s.lastError)
  const selectedId = useCharacterStore(s => s.selectedId)
  const saving = useCharacterStore(s => s.saving)
  const dirty = useEditorStore(state => state.tabs.some(
    tab => tab.type === 'character' && tab.projectKey === projectKey && tab.dirty,
  ) || Boolean(getProjectEditorDraft(
    parseProjectEditorDraftLedger(state.draftLedgers[CHARACTER_DRAFT_TAB.id]), projectKey,
  )))
  const stateDirty = useEditorStore(state => {
    const draft = getProjectEditorDraft(readCharacterDraftLedger(projectKey, state.draftLedgers[CHARACTER_DRAFT_TAB.id]), projectKey)
    return draft !== undefined && rosterStateChanged(draft.baseValue, draft.draftValue)
  })
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome>('idle')
  const [saveError, setSaveError] = useState('')
  const setStateEffectiveChapter = useCharacterStore(s => s.setStateEffectiveChapter)
  const identityBusy = useCharacterStore(s => s.identityBusy)
  const renameCharacter = useCharacterStore(s => s.renameCharacter)
  const updateField = useCharacterStore(s => s.updateField)
  const deleteCharacter = useCharacterStore(s => s.deleteCharacter)
  const clearAllCharacters = useCharacterStore(s => s.clearAllCharacters)
  const saveAll = useCharacterStore(s => s.saveAll)
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const projectMatches = currentProject?.path === projectKey
  const dataReady = Boolean(
    projectMatches
    && dataProjectKey === projectKey
    && loadingProjectKey === null
    && lastError === null,
  )

  const selectedCard = dataReady
    ? characters.find((c, index) => characterSelectionKey(c, index) === selectedId) || null
    : null
  const relationshipEditorText = selectedCard
    ? formatRelationshipsForEditor(selectedCard.relationships, { locale, identities: characters })
    : ''

  const beginDelete = (scope: 'selected' | 'all') => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return null
    if (scope === 'selected') return selectedCard && projectMatches ? projectSession : null
    return dataReady && characters.length > 0 ? projectSession : null
  }

  const deleteSelected = async (projectSession: ProjectSessionContext) => {
    if (!isProjectSessionCurrent(projectSession)) return
    const deleted = await deleteCharacter(selectedId!, projectKey)
    if (!isProjectSessionCurrent(projectSession)) return
    if (!deleted) {
      addLog(
        'error',
        text(
          '角色删除失败：项目可能已切换，请刷新后重试',
          'Could not delete the character. The project may have changed; refresh and try again.',
          '人物を削除できませんでした。プロジェクトが切り替わった可能性があるため、更新して再試行してください。',
        ),
      )
    }
  }

  const handleSave = async (propagateFailure = false) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectMatches || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    setSaveOutcome('idle')
    setSaveError('')
    try {
      await saveAll(projectKey)
      if (!isProjectSessionCurrent(projectSession)) return
      addLog('info', text(`已保存 ${characters.length} 个角色卡`, `Saved ${characters.length} character cards`, `人物カードを${characters.length}件保存しました。`))
      const stillDirty = useEditorStore.getState().tabs.some(
        tab => tab.type === 'character' && tab.projectKey === projectKey && tab.dirty,
      )
      setSaveOutcome(stillDirty ? 'idle' : 'saved')
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) {
        setSaveOutcome('failed')
        const reason = displayedErrorMessage(currentInterfaceLocale(), error)
        setSaveError(reason)
        addLog('error', text(`角色卡保存失败：${reason}`, `Could not save character cards. ${reason}`, `人物カードを保存できませんでした：${reason}`))
      }
      if (propagateFailure) throw error
    }
  }

  const exitSaveRef = useRef(handleSave)
  useEffect(() => {
    exitSaveRef.current = handleSave
  })
  useEffect(() => {
    registerEditorExitSaveHandler({
      type: 'character',
      projectKey,
      save: () => exitSaveRef.current(true),
    })
  }, [projectKey])

  const deleteAll = async (projectSession: ProjectSessionContext) => {
    if (!isProjectSessionCurrent(projectSession)) return
    const cleared = await clearAllCharacters(projectKey, projectSession)
    if (!isProjectSessionCurrent(projectSession)) return
    addLog(
      cleared ? 'info' : 'error',
      cleared
        ? text('已删除全部角色及关系', 'Deleted all characters and relationships', 'すべての人物と関係を削除しました。')
        : text('删除全部角色失败，请刷新后重试', 'Could not delete all characters. Refresh and try again.', 'すべての人物を削除できませんでした。更新して再試行してください。'),
    )
  }

  const updateCurrentField = <K extends Exclude<keyof CharacterCard, 'name' | 'characterId'>>(
    name: string,
    key: K,
    value: CharacterCard[K],
  ) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    setSaveOutcome('idle')
    updateField(name, key, value)
  }

  const renameCurrentCharacter = (name: string, nextName: string) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    setSaveOutcome('idle')
    renameCharacter(name, nextName)
  }

  return {
    currentProject,
    projectMatches,
    dataReady,
    characters,
    selectedId,
    selectedCard,
    relationshipEditorText,
    lastError,
    saving,
    dirty,
    stateDirty,
    identityBusy,
    saveOutcome,
    saveError,
    handleSave,
    beginDelete,
    deleteSelected,
    deleteAll,
    updateCurrentField,
    renameCurrentCharacter,
    setStateEffectiveChapter,
  }
}
