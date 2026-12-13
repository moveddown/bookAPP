import { create } from 'zustand'
import { ipc } from '../services/ipc-client'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { LatestRequestGate } from '../shared/latest-request-gate'
import {
  projectSessionContextFromProject,
  sameProjectPathKey,
  sameProjectSessionContext,
} from '../shared/project-session-context'
import type {
  CharacterData,
  CharacterStateData,
} from '../../electron/repositories/character-repository'
import type { CharacterStateTextField } from '../shared/character-roster'
import {
  characterCardFromRosterEntry,
  characterRosterEntriesFromCards,
} from '../services/character-roster-client'
import { randomUUID } from '../utils/id'
import { parseJsonOrUndefined } from '../shared/ignore-failure'
import { useEditorStore } from './editor-store'
import { useProjectStore } from './project-store'
import { currentInterfaceLocale } from './locale-store'
import { displayedErrorMessage, resultFailure, authorError, authorErrorOr } from '../i18n/app-errors'
import { note } from '../shared/failure'
import { workflowMainProcessError } from '../services/workflows/workflow-project-session'
import {
  CHARACTER_DRAFT_TAB,
  discardProjectEditorDraft,
  getProjectEditorDraft,
  parseProjectEditorDraftLedger,
  persistProjectEditorDraftLedger,
  rebaseProjectEditorDraft,
  recordProjectEditorEdit,
  settleProjectEditorSave,
} from './project-editor-draft-ledger'
import {
  getCharacterDraftRenames,
  mergeCharacterDraftWithRemote,
  setCharacterDraftRenames,
} from './character-rename-ledger'

export type CharacterCurrentState = CharacterStateData
export type CharacterCard = CharacterData
export type CharacterAvatarDraft = { kind: 'image'; base64: string; mime: string } | { kind: 'remove' }
export const characterAvatarChanges = new EventTarget()

export function characterSelectionKey(card: CharacterCard, index: number): string {
  return card.characterId ?? `unbound:${index}`
}

export const EMPTY_CARD: CharacterCard = {
  name: '', role: 'supporting', gender: '', age: '',
  appearance: '', personality: '', background: '', abilities: '',
  motivation: '', relationships: '', arc: '', notes: '',
}

export const EMPTY_STATE: CharacterCurrentState = {
  location: '', powerLevel: '', physicalState: '', mentalState: '',
  keyItems: '', recentEvents: '', updatedAtChapter: 0,
}

function textField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? record[key] : ''
}

function normalizeCharacterState(value: unknown): CharacterCurrentState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const state = value as Record<string, unknown>
  const provenance = state.provenance && typeof state.provenance === 'object' && !Array.isArray(state.provenance)
    ? state.provenance as CharacterCurrentState['provenance']
    : undefined
  return {
    location: textField(state, 'location'),
    powerLevel: textField(state, 'powerLevel'),
    physicalState: textField(state, 'physicalState'),
    mentalState: textField(state, 'mentalState'),
    keyItems: textField(state, 'keyItems'),
    recentEvents: textField(state, 'recentEvents'),
    updatedAtChapter: Number.isInteger(state.updatedAtChapter) && Number(state.updatedAtChapter) >= 0
      ? Number(state.updatedAtChapter)
      : 0,
    ...(provenance ? { provenance } : {}),
  }
}

export function readCharacterDraftLedger(
  projectKey: string,
  content = useEditorStore.getState().draftLedgers[CHARACTER_DRAFT_TAB.id],
) {
  const ledger = parseProjectEditorDraftLedger<unknown>(content)
  return {
    version: 1 as const,
    projects: ledger.projects.map(project => (
      project.projectKey === projectKey
        ? {
            ...project,
            baseValue: normalizeCharacterCards(project.baseValue),
            draftValue: normalizeCharacterCards(project.draftValue),
          }
        : project
    )),
  } as ReturnType<typeof parseProjectEditorDraftLedger<CharacterCard[]>>
}

function normalizeCharacterCards(value: unknown): CharacterCard[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((candidate) => {
    if (
      !candidate
      || typeof candidate !== 'object'
      || typeof (candidate as { name?: unknown }).name !== 'string'
    ) return []
    const card = candidate as Record<string, unknown>
    const currentState = normalizeCharacterState(card.currentState)
    const normalizedCard = {
      ...card,
      name: card.name as string,
      gender: textField(card, 'gender'),
      age: textField(card, 'age'),
      appearance: textField(card, 'appearance'),
      personality: textField(card, 'personality'),
      background: textField(card, 'background'),
      abilities: textField(card, 'abilities'),
      motivation: textField(card, 'motivation'),
      relationships: textField(card, 'relationships'),
      arc: textField(card, 'arc'),
      notes: textField(card, 'notes'),
    } as CharacterCard
    if (currentState) normalizedCard.currentState = currentState
    else delete normalizedCard.currentState
    return [normalizedCard]
  })
}

function persistCharacterDraftLedger(ledger: ReturnType<typeof readCharacterDraftLedger>) {
  const { dataProjectKey, characters, avatarDrafts } = useCharacterStore.getState()
  if (dataProjectKey && Object.keys(avatarDrafts).length && !getProjectEditorDraft(ledger, dataProjectKey)) {
    ledger = { ...ledger, projects: [...ledger.projects, { projectKey: dataProjectKey, baseValue: characters, draftValue: characters }] }
  }
  persistProjectEditorDraftLedger(useEditorStore.getState(), CHARACTER_DRAFT_TAB, ledger)
}

function currentCharacterProjectSession(
  expectedProjectPath?: string,
  expectedProjectSession?: ProjectSessionContext,
): ProjectSessionContext | null {
  const project = useProjectStore.getState().currentProject
  const projectSession = projectSessionContextFromProject(project)
  if (
    !project
    || !projectSession
    || (expectedProjectPath && !sameProjectPathKey(project.path, expectedProjectPath))
    || (expectedProjectSession && !sameProjectSessionContext(expectedProjectSession, projectSession))
  ) return null
  return projectSession
}

function isCharacterProjectSessionCurrent(projectSession: ProjectSessionContext): boolean {
  return sameProjectSessionContext(
    projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )
}

function valuesMatch(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function removeCharacterById(
  characters: readonly CharacterCard[],
  name: string,
): CharacterCard[] {
  const targetIndex = characters.findIndex((character, index) => characterSelectionKey(character, index) === name)
  return targetIndex < 0
    ? [...characters]
    : characters.filter((_, index) => index !== targetIndex).map(character => {
        try {
          const relationships: unknown = JSON.parse(character.relationships)
          if (Array.isArray(relationships)) return { ...character, relationships: JSON.stringify(relationships.filter(relation => relation?.targetCharacterId !== name)) }
        } catch { return character }
        return character
      })
}

interface SessionOperation<T> {
  projectSession: ProjectSessionContext
  promise: Promise<T>
  kind: 'save' | 'rename' | 'delete'
}

let characterSaveInFlight: SessionOperation<void> | null = null
let characterIdentityMutationInFlight: SessionOperation<unknown> | null = null
const characterReads = new LatestRequestGate()

interface CharacterState {
  characters: CharacterCard[]
  avatarDrafts: Record<string, CharacterAvatarDraft>
  stageAvatar: (characterId: string, draft: CharacterAvatarDraft | null, session: ProjectSessionContext) => void
  commitAvatarDrafts: (session: ProjectSessionContext) => Promise<void>
  currentDerivedFields: Record<string, CharacterStateTextField[]>
  stateEffectiveChapter: number | undefined
  setStateEffectiveChapter: (chapter: number | undefined) => void
  selectedId: string | null
  saving: boolean
  identityBusy: boolean
  loaded: boolean
  dataProjectKey: string | null
  dataProjectSession: ProjectSessionContext | null
  rosterRevision: number | null
  rosterLoads: number
  identityRevision: number | null
  loadingProjectKey: string | null
  loadingProjectSession: ProjectSessionContext | null
  lastError: string | null

  load: (projectPath?: string, expectedProjectSession?: ProjectSessionContext) => Promise<void>
  beginProjectLoad: (projectPath: string) => void
  reset: () => void
  setSelectedId: (id: string | null) => void
  setSelectedName: (name: string | null) => void
  addCharacter: () => void
  deleteCharacter: (
    name: string,
    projectPath?: string,
    expectedProjectSession?: ProjectSessionContext,
  ) => Promise<boolean>
  clearAllCharacters: (
    projectPath?: string,
    expectedProjectSession?: ProjectSessionContext,
  ) => Promise<boolean>
  renameCharacter: (name: string, newName: string) => boolean
  discardDraft: (projectPath: string, expectedProjectSession?: ProjectSessionContext) => void
  updateField: <K extends Exclude<keyof CharacterCard, 'name' | 'characterId'>>(
    name: string,
    key: K,
    value: CharacterCard[K],
  ) => void
  saveAll: (
    projectPath?: string,
    expectedProjectSession?: ProjectSessionContext,
    operationKind?: 'delete',
  ) => Promise<void>

}

export const useCharacterStore = create<CharacterState>()((set, get) => ({
  characters: [],
  avatarDrafts: {},
  stageAvatar: (characterId, draft, session) => {
    if (!isCharacterProjectSessionCurrent(session) || !sameProjectSessionContext(get().dataProjectSession, session)) return
    const avatarDrafts = { ...get().avatarDrafts }
    if (draft) avatarDrafts[characterId] = draft
    else delete avatarDrafts[characterId]
    set({ avatarDrafts })
    const ledger = readCharacterDraftLedger(session.projectPath)
    const current = getProjectEditorDraft(ledger, session.projectPath)
    persistCharacterDraftLedger(current ? settleProjectEditorSave(ledger, session.projectPath, current.baseValue, current.draftValue) : ledger)
  },
  commitAvatarDrafts: async session => {
    for (const [characterId, draft] of Object.entries(get().avatarDrafts)) {
      if (!isCharacterProjectSessionCurrent(session)) return
      let response
      try {
        response = draft.kind === 'image'
          ? await ipc.invokeWithProjectSession(session, 'character-avatar:commit', characterId, draft.base64)
          : await ipc.invokeWithProjectSession(session, 'character-avatar:remove', characterId)
      } catch (error) {
        throw authorError(currentInterfaceLocale(), { note: note('头像保存失败，档案其它内容已保存。', 'The avatar could not be saved. Other profile changes were saved.', 'アバターを保存できませんでした。プロフィールの他の変更は保存しました。') }, { cause: error })
      }
      if (!response.success) {
        throw authorErrorOr(currentInterfaceLocale(), resultFailure(response), note('头像保存失败，档案其它内容已保存。', 'The avatar could not be saved. Other profile changes were saved.', 'アバターを保存できませんでした。プロフィールの他の変更は保存しました。'))
      }
      characterAvatarChanges.dispatchEvent(new CustomEvent('changed', { detail: { context: session, characterId } }))
      if (isCharacterProjectSessionCurrent(session) && get().avatarDrafts[characterId] === draft) get().stageAvatar(characterId, null, session)
    }
  },
  currentDerivedFields: {},
  stateEffectiveChapter: undefined,
  setStateEffectiveChapter: chapter => set({ stateEffectiveChapter: chapter }),
  selectedId: null,
  saving: false,
  identityBusy: false,
  loaded: false,
  dataProjectKey: null,
  dataProjectSession: null,
  rosterRevision: null, identityRevision: null,
  rosterLoads: 0,
  loadingProjectKey: null,
  loadingProjectSession: null,
  lastError: null,

  load: async (projectPath, expectedProjectSession) => {
    const projectSession = currentCharacterProjectSession(projectPath, expectedProjectSession)
    if (!projectSession) return
    const requestedProjectKey = projectSession.projectPath
    const requestSequence = characterReads.begin()
    if (!sameProjectSessionContext(get().dataProjectSession, projectSession)) {
      set({
        avatarDrafts: {},
        characters: [],
        currentDerivedFields: {},
        stateEffectiveChapter: undefined,
        loaded: false,
        dataProjectKey: null,
        dataProjectSession: null,
        rosterRevision: null, identityRevision: null,
        loadingProjectKey: requestedProjectKey,
        loadingProjectSession: projectSession,
        lastError: null,
      })
    } else {
      set({
        loadingProjectKey: requestedProjectKey,
        loadingProjectSession: projectSession,
        lastError: null,
      })
    }
    const pendingIdentityMutation = characterIdentityMutationInFlight
    if (
      pendingIdentityMutation
      && sameProjectSessionContext(pendingIdentityMutation.projectSession, projectSession)
    ) {
      await Promise.allSettled([pendingIdentityMutation.promise])
      if (
        !isCharacterProjectSessionCurrent(projectSession)
        || !characterReads.isLatest(requestSequence)
      ) return
    }
    try {
      const roster = await ipc.invokeWithProjectSession(
        projectSession,
        'db:character-roster-read',
        requestedProjectKey,
      )
      if (
        !isCharacterProjectSessionCurrent(projectSession)
        || !characterReads.isLatest(requestSequence)
      ) return

      const draftLedger = readCharacterDraftLedger(requestedProjectKey)
      const cards = normalizeCharacterCards(roster.entries.map(characterCardFromRosterEntry))
      const renames = requestedProjectKey
        ? getCharacterDraftRenames(draftLedger, requestedProjectKey)
        : []
      const restored = requestedProjectKey
        ? rebaseProjectEditorDraft(
            draftLedger,
            requestedProjectKey,
            cards,
            (base, draft, remote) => (
              mergeCharacterDraftWithRemote(base, draft, remote, renames)
            ),
          )
        : { ledger: draftLedger, value: cards }
      if (
        !isCharacterProjectSessionCurrent(projectSession)
        || !characterReads.isLatest(requestSequence)
      ) return
      const visibleCards = normalizeCharacterCards(restored.value)

      const { selectedId } = get()
      const selected = visibleCards.find((card, index) => characterSelectionKey(card, index) === selectedId) ?? visibleCards[0]
      set({
        characters: visibleCards,
        currentDerivedFields: roster.currentDerivedFields ?? {},
        loaded: true,
        dataProjectKey: requestedProjectKey,
        dataProjectSession: projectSession,
        rosterRevision: roster.revision,
        identityRevision: roster.identityRevision ?? null,
        rosterLoads: get().rosterLoads + 1,
        loadingProjectKey: null,
        loadingProjectSession: null,
        lastError: null,
        selectedId: selected ? characterSelectionKey(selected, visibleCards.indexOf(selected)) : null,
      })
      if (requestedProjectKey && getProjectEditorDraft(draftLedger, requestedProjectKey)) {
        persistCharacterDraftLedger(restored.ledger)
      }
    } catch (error) {
      if (
        !isCharacterProjectSessionCurrent(projectSession)
        || !characterReads.isLatest(requestSequence)
      ) return
      set({
        characters: [],
        currentDerivedFields: {},
        selectedId: null,
        loaded: false,
        dataProjectKey: requestedProjectKey,
        dataProjectSession: projectSession,
        rosterRevision: null, identityRevision: null,
        loadingProjectKey: null,
        loadingProjectSession: null,
        lastError: displayedErrorMessage(currentInterfaceLocale(), error),
      })
    }
  },

  beginProjectLoad: (projectPath) => {
    characterReads.begin()
    set({
      avatarDrafts: {},
      characters: [],
      currentDerivedFields: {},
      stateEffectiveChapter: undefined,
      selectedId: null,
      saving: false,
      identityBusy: false,
      loaded: false,
      dataProjectKey: null,
      dataProjectSession: null,
      rosterRevision: null, identityRevision: null,
      loadingProjectKey: projectPath,
      loadingProjectSession: null,
      lastError: null,
    })
  },

  reset: () => {
    characterReads.begin()
    set({
      avatarDrafts: {},
      characters: [],
      currentDerivedFields: {},
      stateEffectiveChapter: undefined,
      selectedId: null,
      saving: false,
      identityBusy: false,
      loaded: false,
      dataProjectKey: null,
      dataProjectSession: null,
      rosterRevision: null, identityRevision: null,
      loadingProjectKey: null,
      loadingProjectSession: null,
      lastError: null,
    })
  },

  setSelectedId: (id) => {
    const projectSession = currentCharacterProjectSession()
    const state = get()
    if (!projectSession) return
    const card = state.characters.find((c, index) => characterSelectionKey(c, index) === id)
    const pending = !sameProjectSessionContext(state.dataProjectSession, projectSession)
      || state.loadingProjectSession !== null
      || state.lastError !== null
    set({ selectedId: card || pending ? id : null })
  },

  setSelectedName: name => {
    const matches = get().characters.filter(c => c.name === name)
    if (matches.length === 1 && matches[0].characterId) get().setSelectedId(matches[0].characterId)
    else get().setSelectedId(null)
  },

  addCharacter: () => {
    const projectSession = currentCharacterProjectSession()
    if (!projectSession) return
    if (
      characterIdentityMutationInFlight
      && sameProjectSessionContext(characterIdentityMutationInFlight.projectSession, projectSession)
    ) return
    const projectKey = projectSession.projectPath
    const state = get()
    if (
      !sameProjectSessionContext(state.dataProjectSession, projectSession)
      || state.loadingProjectSession !== null
      || state.lastError !== null
    ) return
    const before = get().characters
    const newCard: CharacterCard = {
      ...EMPTY_CARD,
      characterId: `draft:${randomUUID()}`,
      name: `新角色_${Math.random().toString(36).slice(2, 6)}`,
    }
    set((s) => ({
      characters: [...s.characters, newCard],
      selectedId: newCard.characterId!,
    }))
    persistCharacterDraftLedger(recordProjectEditorEdit(
      readCharacterDraftLedger(projectKey),
      projectKey,
      before,
      get().characters,
    ))
  },

  deleteCharacter: (name, projectPath, expectedProjectSession) => {
    const projectSession = currentCharacterProjectSession(projectPath, expectedProjectSession)
    if (!projectSession) return Promise.resolve(false)
    if (
      characterIdentityMutationInFlight
      && sameProjectSessionContext(characterIdentityMutationInFlight.projectSession, projectSession)
    ) return Promise.resolve(false)
    const projectKey = projectSession.projectPath
    if (
      !sameProjectSessionContext(get().dataProjectSession, projectSession)
      || get().loadingProjectSession !== null
      || get().lastError !== null
    ) return Promise.resolve(false)
    const { characters } = get()
    if (!characters.some((card, index) => characterSelectionKey(card, index) === name)) return Promise.resolve(false)
    const ledger = readCharacterDraftLedger(projectKey)
    const renames = getCharacterDraftRenames(ledger, projectKey)
    const remaining = removeCharacterById(characters, name)
    const selectedIndex = characters.findIndex((card, index) => characterSelectionKey(card, index) === get().selectedId)
    const removedIndex = characters.findIndex((card, index) => characterSelectionKey(card, index) === name)
    const selected = remaining[selectedIndex === removedIndex ? 0 : selectedIndex - Number(selectedIndex > removedIndex)] ?? remaining[0]
    const nextRenames = renames
    set({
      characters: remaining,
      avatarDrafts: Object.fromEntries(Object.entries(get().avatarDrafts).filter(([id]) => id !== name)),
      selectedId: selected ? characterSelectionKey(selected, remaining.indexOf(selected)) : null,
    })
    let nextLedger = recordProjectEditorEdit(ledger, projectKey, characters, remaining)
    nextLedger = setCharacterDraftRenames(nextLedger, projectKey, nextRenames)
    persistCharacterDraftLedger(nextLedger)

    return get().saveAll(projectKey, projectSession, 'delete')
      .then(() => isCharacterProjectSessionCurrent(projectSession))
      .catch(() => false)
  },

  clearAllCharacters: (projectPath, expectedProjectSession) => {
    const projectSession = currentCharacterProjectSession(projectPath, expectedProjectSession)
    if (!projectSession) return Promise.resolve(false)
    if (
      characterIdentityMutationInFlight
      && sameProjectSessionContext(characterIdentityMutationInFlight.projectSession, projectSession)
    ) return Promise.resolve(false)
    const projectKey = projectSession.projectPath
    const state = get()
    if (
      !sameProjectSessionContext(state.dataProjectSession, projectSession)
      || state.loadingProjectSession !== null
      || state.lastError !== null
    ) return Promise.resolve(false)
    const characters = state.characters
    if (characters.length === 0) return Promise.resolve(true)

    const ledger = readCharacterDraftLedger(projectKey)
    set({ characters: [], avatarDrafts: {}, selectedId: null })
    let nextLedger = recordProjectEditorEdit(ledger, projectKey, characters, [])
    nextLedger = setCharacterDraftRenames(nextLedger, projectKey, [])
    persistCharacterDraftLedger(nextLedger)

    return get().saveAll(projectKey, projectSession, 'delete')
      .then(() => isCharacterProjectSessionCurrent(projectSession))
      .catch(() => false)
  },

  renameCharacter: (name, newName) => {
    const projectSession = currentCharacterProjectSession()
    if (!projectSession) return false
    if (
      characterIdentityMutationInFlight
      && sameProjectSessionContext(characterIdentityMutationInFlight.projectSession, projectSession)
    ) return false
    const projectKey = projectSession.projectPath
    const state = get()
    if (
      !sameProjectSessionContext(state.dataProjectSession, projectSession)
      || state.loadingProjectSession !== null
      || state.lastError !== null
    ) return false
    const before = get().characters
    const targetIndex = before.findIndex((character, index) => characterSelectionKey(character, index) === name)
    if (targetIndex < 0) return false

    const ledger = readCharacterDraftLedger(projectKey)
    const nextRenames = getCharacterDraftRenames(ledger, projectKey)

    const characters = before.map((character, index) => (
      index === targetIndex ? { ...character, name: newName } : character
    ))
    set({ characters })

    let nextLedger = recordProjectEditorEdit(ledger, projectKey, before, characters)
    nextLedger = setCharacterDraftRenames(nextLedger, projectKey, nextRenames)
    persistCharacterDraftLedger(nextLedger)
    return true
  },

  discardDraft: (projectPath, expectedProjectSession) => {
    const ledger = readCharacterDraftLedger(projectPath)
    const projectDraft = getProjectEditorDraft(ledger, projectPath)
    if (!projectDraft) return
    const projectSession = currentCharacterProjectSession(projectPath, expectedProjectSession)

    if (
      projectSession
      && (
        !sameProjectSessionContext(get().dataProjectSession, projectSession)
        || get().loadingProjectSession !== null
        || get().lastError !== null
      )
    ) {
      return
    }
    if (
      projectSession
      && sameProjectSessionContext(get().dataProjectSession, projectSession)
    ) {
      const restored = projectDraft.baseValue
      const selected = restored.find((card, index) => characterSelectionKey(card, index) === get().selectedId) ?? restored[0]
      set({ characters: restored, avatarDrafts: {}, selectedId: selected ? characterSelectionKey(selected, restored.indexOf(selected)) : null })
    }

    persistCharacterDraftLedger(discardProjectEditorDraft(ledger, projectPath))
  },

  updateField: (name, key, value) => {
    if ((key as string) === 'characterId') return
    const projectSession = currentCharacterProjectSession()
    if (!projectSession) return
    const projectKey = projectSession.projectPath
    const state = get()
    if (
      !sameProjectSessionContext(state.dataProjectSession, projectSession)
      || state.lastError !== null
    ) return
    const before = get().characters
    set((s) => {
      const newChars = s.characters.map((c, index) =>
        characterSelectionKey(c, index) === name ? { ...c, [key]: value } : c
      )

      return { characters: newChars }
    })
    persistCharacterDraftLedger(recordProjectEditorEdit(
      readCharacterDraftLedger(projectKey),
      projectKey,
      before,
      get().characters,
    ))
  },

  saveAll: (projectPath, expectedProjectSession, operationKind) => {
    const projectSession = currentCharacterProjectSession(projectPath, expectedProjectSession)
    const projectKey = projectSession?.projectPath
    if (
      !projectSession
      || !projectKey
      || !sameProjectSessionContext(get().dataProjectSession, projectSession)
      || get().loadingProjectSession !== null
      || get().lastError !== null
      || get().rosterRevision === null
    ) {
      return Promise.reject(authorError(currentInterfaceLocale(), { note: note('角色数据仍在切换项目，已拒绝跨项目保存', 'Character data is still switching books, so the save was refused.', '登場人物のデータを切り替えている最中のため、保存を中止しました。') }))
    }
    if (
      characterSaveInFlight
      && sameProjectSessionContext(characterSaveInFlight.projectSession, projectSession)
    ) {
      if (characterSaveInFlight.kind === 'delete') {
        return Promise.reject(authorError(currentInterfaceLocale(), { note: note('正在删除角色，删完后再保存。', 'A character is being deleted. Wait for it to finish, then save.', '登場人物を削除しています。削除が終わってから保存してください。') }))
      }
      return characterSaveInFlight.promise
    }
    if (
      characterIdentityMutationInFlight
      && sameProjectSessionContext(characterIdentityMutationInFlight.projectSession, projectSession)
    ) {
      return Promise.reject(authorError(currentInterfaceLocale(), { note: note('角色正在改动，请稍后再保存。', 'Another character change is in progress. Save again in a moment.', '登場人物の情報を変更しています。しばらくしてから保存してください。') }))
    }
    const { characters, stateEffectiveChapter } = get()
    const expectedRevision = get().rosterRevision
    const expectedIdentityRevision = get().identityRevision
    if (expectedRevision === null) {
      return Promise.reject(authorError(currentInterfaceLocale(), { note: note('角色名单尚未完成安全读取，已拒绝保存', 'The cast has not finished loading, so the save was refused.', '登場人物一覧の読み込みが終わっていないため、保存できません。') }))
    }
    if (characters.some(c => !c.characterId) || new Set(characters.map(c => c.characterId)).size !== characters.length) return Promise.reject(authorError(currentInterfaceLocale(), { note: note('有角色和名单对不上，没有保存；之前的草稿仍保留。请重新生成角色。', "Some characters don't match the cast, so nothing was saved. The earlier draft is kept. Regenerate the characters.", '一部の登場人物が一覧と一致しないため、保存していません。以前の草稿は残っています。登場人物を生成し直してください。') }))
    set({ saving: true, identityBusy: true })
    const saveLedger = readCharacterDraftLedger(projectKey)
    const renames = getCharacterDraftRenames(saveLedger, projectKey)
    const savedCharacters = characters.map(character => ({
      ...character,
      name: character.name.trim(),
    }))
    const savedRenames = renames.map(rename => ({
      originalName: rename.originalName,
      newName: rename.newName.trim(),
    }))
    const saveKind: SessionOperation<void>['kind'] = operationKind
      ?? (savedRenames.length > 0 ? 'rename' : 'save')

    const save = async () => {
      const payload = {
        expectedRevision, expectedIdentityRevision: expectedIdentityRevision ?? undefined,
        schemaVersion: 1 as const, intent: 'manual_edit' as const,
        entries: characterRosterEntriesFromCards(savedCharacters),
        ...(stateEffectiveChapter === undefined ? {} : { stateEffectiveChapter }),
      }
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ projectSession, payload })))
      const operationId = `manual-character-save-${Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')}`
      if (!isCharacterProjectSessionCurrent(projectSession)) return
      const result = await ipc.invokeWithProjectSession(projectSession, 'db:character-roster-commit', { ...payload, operationId }, projectKey)
      if (!result.success || !result.receipt) {
        throw workflowMainProcessError(currentInterfaceLocale(), resultFailure(result), '角色卡保存失败', 'Could not save the character cards.', 'キャラクターカードを保存できませんでした。')
      }
      if (!isCharacterProjectSessionCurrent(projectSession)) return
      const savedRosterCards = result.receipt.snapshot.entries.map(characterCardFromRosterEntry)
      const ledger = readCharacterDraftLedger(projectKey)
      const currentProjectDraft = getProjectEditorDraft(ledger, projectKey)
      const projectSaveInputStillCurrent = (
        !currentProjectDraft || valuesMatch(currentProjectDraft.draftValue, characters)
      )
      const createdIds = new Map((result.receipt.created ?? []).map(item => [item.selectionKey, item.characterId]))
      const remapCreated = (card: CharacterCard): CharacterCard => {
        let relationships = card.relationships
        const parsed = parseJsonOrUndefined(relationships, 'character relationships are free-form text')
        if (Array.isArray(parsed)) relationships = JSON.stringify(parsed.map(value => value && typeof value === 'object'
          ? { ...value, ...(typeof value.targetCharacterId === 'string' ? { targetCharacterId: createdIds.get(value.targetCharacterId) ?? value.targetCharacterId } : {}) } : value))
        return { ...card, characterId: createdIds.get(card.characterId ?? '') ?? card.characterId, relationships }
      }
      const currentValue = projectSaveInputStillCurrent
        ? savedRosterCards
        : currentProjectDraft.draftValue.map(remapCreated)
      const remainingRenames: never[] = []
      let settledLedger = settleProjectEditorSave(
        ledger,
        projectKey,
        savedRosterCards,
        currentValue,
      )
      settledLedger = setCharacterDraftRenames(settledLedger, projectKey, remainingRenames)
      if (!isCharacterProjectSessionCurrent(projectSession)) return
      persistCharacterDraftLedger(settledLedger)

      if (
        projectSaveInputStillCurrent
        && valuesMatch(get().characters, characters)
      ) {
        const previousId = get().selectedId
        const selectedId = result.receipt.created?.find(item => item.selectionKey === previousId)?.characterId ?? previousId
        set({
          characters: savedRosterCards,
          selectedId, identityRevision: result.receipt.snapshot.identityRevision ?? null,
          rosterRevision: result.receipt.revision,
        })
      } else if (isCharacterProjectSessionCurrent(projectSession)) {
        set({ characters: currentValue, selectedId: createdIds.get(get().selectedId ?? '') ?? get().selectedId, rosterRevision: result.receipt.revision, identityRevision: result.receipt.snapshot.identityRevision ?? null })
      }
      await get().commitAvatarDrafts(projectSession)
    }
    const trackedSave = save().finally(() => {
      if (characterSaveInFlight?.promise === trackedSave) {
        characterSaveInFlight = null
      }
      if (characterIdentityMutationInFlight?.promise === trackedSave) {
        characterIdentityMutationInFlight = null
      }
      if (isCharacterProjectSessionCurrent(projectSession)) {
        set({ saving: false, identityBusy: false })
      }
    })
    characterSaveInFlight = { projectSession, promise: trackedSave, kind: saveKind }
    characterIdentityMutationInFlight = { projectSession, promise: trackedSave, kind: saveKind }
    return trackedSave
  },
}))
