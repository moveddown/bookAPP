import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProjectData } from '../../shared/ipc-channels'
import { EMPTY_CARD, useCharacterStore, type CharacterCard } from '../character-store'
import { useEditorStore } from '../editor-store'
import { useProjectStore } from '../project-store'
import {
  CHARACTER_DRAFT_TAB,
  getProjectEditorDraft,
  parseProjectEditorDraftLedger,
} from '../project-editor-draft-ledger'

const { invoke, invokeWithProjectSession } = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeWithProjectSession: vi.fn(),
}))

vi.mock('../../services/ipc-client', () => ({
  ipc: { invoke, invokeWithProjectSession },
}))

const PROJECT_A = 'C:\\novels\\project-a'
const PROJECT_B = 'C:\\novels\\project-b'

function project(path: string): ProjectData {
  return {
    id: path === PROJECT_A ? 'a' : 'b',
    sessionLease: `lease-${path === PROJECT_A ? 'a' : 'b'}`,
    name: path === PROJECT_A ? 'A' : 'B',
    path,
    novelConfig: {
      genre: '玄幻',
      subGenre: '',
      targetAudience: '全龄',
      totalChapters: 10,
      wordsPerChapter: 3000,
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '',
      worldSetting: '',
      goldenFinger: '',
      protagonistProfile: '',
      globalGuidance: '',
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

function character(name: string, notes = ''): CharacterCard {
  return {
    characterId: `id:${name}`,
    name,
    role: 'protagonist',
    gender: '',
    age: '',
    appearance: '',
    personality: '',
    background: '',
    abilities: '',
    motivation: '',
    relationships: '',
    arc: '',
    notes,
  }
}

function rosterReadFromCards(cards: CharacterCard[]) {
  return {
    revision: 1, identityRevision: 1,
    status: cards.length > 0 ? 'ready' : 'empty',
    entries: cards.map(card => ({
      ...card,
      relationships: [],
      ...(card.relationships.trim() ? { legacyRelationshipNotes: card.relationships.trim() } : {}),
    })),
  }
}

function currentLedger() {
  return parseProjectEditorDraftLedger<CharacterCard[]>(
    useEditorStore.getState().draftLedgers[CHARACTER_DRAFT_TAB.id],
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}

beforeEach(() => {
  invoke.mockReset()
  invokeWithProjectSession.mockReset()
  invokeWithProjectSession.mockImplementation(async (
    _projectSession: unknown,
    channel: string,
    ...args: unknown[]
  ) => {
    const result = await invoke(channel, ...args)
    if (channel === 'db:character-roster-read' && Array.isArray(result)) {
      return rosterReadFromCards(result)
    }
    if (channel === 'db:character-roster-commit' && result?.success && !result.receipt) {
      const request = args[0] as { entries: unknown[]; expectedRevision: number }
      return {
        ...result,
        receipt: {
          revision: request.expectedRevision + 1,
          snapshot: { entries: request.entries },
        },
      }
    }
    return result
  })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: project(PROJECT_A), loading: false })
  useCharacterStore.getState().reset()
})

describe('character store project context', () => {
  it('preserves the canonical roles from the roster read when loading characters', async () => {
    const roles: CharacterCard['role'][] = ['protagonist', 'supporting', 'antagonist', 'minor']
    invoke.mockResolvedValueOnce(rosterReadFromCards(roles.map(role => ({ ...character(role), role }))))

    await useCharacterStore.getState().load(PROJECT_A)

    expect(invoke).toHaveBeenCalledWith('db:character-roster-read', PROJECT_A)
    expect(useCharacterStore.getState().characters.map(card => card.role)).toEqual(roles)
  })

  it('clears a draft that matches the persisted character on load', async () => {
    const persistedCharacter = { ...character('旧角色'), role: 'supporting' as const }
    useEditorStore.setState({
      draftLedgers: {
        [CHARACTER_DRAFT_TAB.id]: JSON.stringify({
          version: 1,
          projects: [{
            projectKey: PROJECT_A,
            baseValue: [persistedCharacter],
            draftValue: [persistedCharacter],
          }],
        }),
      },
    })
    invoke.mockResolvedValueOnce([persistedCharacter])

    await useCharacterStore.getState().load(PROJECT_A)

    expect(useCharacterStore.getState().characters).toEqual([persistedCharacter])
    expect(getProjectEditorDraft(currentLedger(), PROJECT_A)).toBeUndefined()
  })

  it('normalizes only the opened project draft and preserves another project opaque payload', async () => {
    const projectBOpaqueDraft = {
      projectKey: PROJECT_B,
      baseValue: { schema: 'legacy-b', cards: null },
      draftValue: ['opaque', { futureField: true }],
      metadata: { legacyRenames: [{ from: '旧名', to: '新名' }] },
    }
    useEditorStore.setState({
      draftLedgers: {
        [CHARACTER_DRAFT_TAB.id]: JSON.stringify({
          version: 1,
          projects: [
            {
              projectKey: PROJECT_A,
              baseValue: [{ name: 'A 草稿', role: 'supporting' }],
              draftValue: [{ name: 'A 草稿', role: 'supporting', notes: '本地修改' }],
            },
            projectBOpaqueDraft,
          ],
        }),
      },
    })
    invoke.mockResolvedValueOnce([character('A 草稿')])

    await useCharacterStore.getState().load(PROJECT_A)

    expect(useCharacterStore.getState().characters).toEqual([
      character('A 草稿'),
      { ...EMPTY_CARD, name: 'A 草稿', notes: '本地修改' },
    ])
    await expect(useCharacterStore.getState().saveAll(PROJECT_A)).rejects.toThrow('有角色和名单对不上，没有保存；之前的草稿仍保留。请重新生成角色。')
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:character-roster-commit')).toBe(false)
    const persistedLedger = JSON.parse(
      useEditorStore.getState().draftLedgers[CHARACTER_DRAFT_TAB.id],
    ) as { projects: unknown[] }
    expect(persistedLedger.projects).toContainEqual(projectBOpaqueDraft)
  })

  it('binds a normal load and every mutation to the same project path', async () => {
    invoke
      .mockResolvedValueOnce([character('A 角色')])
      .mockResolvedValueOnce({ success: true })

    await useCharacterStore.getState().load(PROJECT_A)
    expect(invoke).toHaveBeenNthCalledWith(1, 'db:character-roster-read', PROJECT_A)
    expect(useCharacterStore.getState()).toMatchObject({
      dataProjectKey: PROJECT_A,
      loadingProjectKey: null,
      lastError: null,
    })

    useCharacterStore.getState().updateField('id:A 角色', 'notes', 'A 本地修改')
    await expect(useCharacterStore.getState().saveAll(PROJECT_A)).resolves.toBeUndefined()
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      'db:character-roster-commit',
      expect.objectContaining({
        intent: 'manual_edit',
        expectedRevision: 1,
        entries: [expect.objectContaining({ name: 'A 角色', notes: 'A 本地修改' })],
      }),
      PROJECT_A,
    )
  })

  it('keeps reloaded remote fields through repeated saves of an avatar-only draft', async () => {
    const original = { ...character('A 角色'), age: '20' }
    const refreshed = { ...original, age: '31' }
    const session = { projectId: 'a', leaseId: 'lease-a', projectPath: PROJECT_A }
    invoke
      .mockResolvedValueOnce([original])
      .mockResolvedValueOnce([refreshed])
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })

    await useCharacterStore.getState().load(PROJECT_A, session)
    useCharacterStore.getState().stageAvatar('id:A 角色', {
      kind: 'image', base64: 'synthetic-avatar', mime: 'image/png',
    }, session)
    await useCharacterStore.getState().load(PROJECT_A, session)
    expect(useCharacterStore.getState().characters[0].age).toBe('31')

    await useCharacterStore.getState().saveAll(PROJECT_A, session)
    expect.soft(useCharacterStore.getState().characters[0].age).toBe('31')
    expect(useCharacterStore.getState().avatarDrafts).toEqual({})
    expect(invoke).toHaveBeenCalledWith('character-avatar:commit', 'id:A 角色', 'synthetic-avatar')
    await useCharacterStore.getState().saveAll(PROJECT_A, session)

    expect(invoke.mock.calls
      .filter(([channel]) => channel === 'db:character-roster-commit')
      .map(([, request]) => request.entries[0].age)).toEqual(['31', '31'])
    expect(useCharacterStore.getState().characters[0].age).toBe('31')
  })

  it('clears characters and relationships through one roster commit receipt', async () => {
    const linkedCharacter = {
      ...character('A 角色'),
      relationships: JSON.stringify([{ target: 'B 角色', relation: '盟友' }]),
    }
    invoke
      .mockResolvedValueOnce([linkedCharacter, character('B 角色')])
      .mockResolvedValueOnce({ success: true })

    await useCharacterStore.getState().load(PROJECT_A)
    await expect(useCharacterStore.getState().clearAllCharacters(PROJECT_A))
      .resolves.toBe(true)

    expect(invoke).toHaveBeenNthCalledWith(
      2,
      'db:character-roster-commit',
      expect.objectContaining({
        intent: 'manual_edit',
        expectedRevision: 1,
        entries: [],
      }),
      PROJECT_A,
    )
    expect(useCharacterStore.getState()).toMatchObject({
      characters: [],
      selectedId: null,
      rosterRevision: 2,
    })
  })

  it.each([
    ['beginProjectLoad', () => useCharacterStore.getState().beginProjectLoad(PROJECT_B)],
    ['reset', () => useCharacterStore.getState().reset()],
    ['load alone', () => {}],
  ])('does not carry the chosen effective chapter into the next project: %s', async (_, leaveProject) => {
    invoke
      .mockResolvedValueOnce([character('A 角色')])
      .mockResolvedValueOnce([character('B 角色')])
      .mockResolvedValueOnce({ success: true })

    await useCharacterStore.getState().load(PROJECT_A)
    useCharacterStore.getState().setStateEffectiveChapter(12)
    leaveProject()
    useProjectStore.setState({ currentProject: project(PROJECT_B) })
    await useCharacterStore.getState().load(PROJECT_B)
    await useCharacterStore.getState().saveAll(PROJECT_B)

    const [, request] = invoke.mock.calls.find(([channel]) => channel === 'db:character-roster-commit')!
    expect(request.entries[0].name).toBe('B 角色')
    expect(request).not.toHaveProperty('stateEffectiveChapter')
  })

  it('keeps A and B ledgers separate and blocks mutations while B data is not loaded', async () => {
    invoke
      .mockResolvedValueOnce([character('A 角色')])
      .mockResolvedValueOnce([character('B 角色')])

    await useCharacterStore.getState().load(PROJECT_A)
    useCharacterStore.getState().updateField('id:A 角色', 'notes', 'A 未保存')

    useCharacterStore.getState().beginProjectLoad(PROJECT_B)
    useProjectStore.setState({ currentProject: project(PROJECT_B) })

    expect(useCharacterStore.getState()).toMatchObject({
      characters: [],
      dataProjectKey: null,
      loadingProjectKey: PROJECT_B,
    })
    expect(useCharacterStore.getState().renameCharacter('id:A 角色', '错误改名')).toBe(false)
    await expect(useCharacterStore.getState().deleteCharacter('id:A 角色', PROJECT_B))
      .resolves.toBe(false)
    await expect(useCharacterStore.getState().saveAll(PROJECT_B))
      .rejects.toThrow(/切换项目/)
    expect(invoke).toHaveBeenCalledTimes(1)

    await useCharacterStore.getState().load(PROJECT_B)
    useCharacterStore.getState().updateField('id:B 角色', 'notes', 'B 未保存')

    const ledger = currentLedger()
    expect(getProjectEditorDraft(ledger, PROJECT_A)?.draftValue).toEqual([
      character('A 角色', 'A 未保存'),
    ])
    expect(getProjectEditorDraft(ledger, PROJECT_B)?.draftValue).toEqual([
      character('B 角色', 'B 未保存'),
    ])
  })

  it('does not let an A delete completion mutate B and waits before loading B', async () => {
    const deleteA = deferred<{ success: boolean }>()
    invoke
      .mockResolvedValueOnce([character('A 待删除'), character('A 保留')])
      .mockReturnValueOnce(deleteA.promise)
      .mockResolvedValueOnce([character('B 角色')])

    await useCharacterStore.getState().load(PROJECT_A)
    const deletion = useCharacterStore.getState().deleteCharacter('id:A 待删除', PROJECT_A)
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
    useCharacterStore.getState().beginProjectLoad(PROJECT_B)
    useProjectStore.setState({ currentProject: project(PROJECT_B) })
    const loadB = useCharacterStore.getState().load(PROJECT_B)

    expect(invoke).toHaveBeenCalledTimes(3)
    deleteA.resolve({ success: true })
    await Promise.all([expect(deletion).resolves.toBe(false), loadB])

    expect(invoke).toHaveBeenNthCalledWith(
      2,
      'db:character-roster-commit',
      expect.objectContaining({
        intent: 'manual_edit',
        entries: [expect.objectContaining({ name: 'A 保留' })],
      }),
      PROJECT_A,
    )
    expect(invoke).toHaveBeenNthCalledWith(3, 'db:character-roster-read', PROJECT_B)
    expect(useCharacterStore.getState()).toMatchObject({
      characters: [character('B 角色')],
      dataProjectKey: PROJECT_B,
      selectedId: 'id:B 角色',
    })
  })

  it('exposes a same-project read rejection without attaching stale data', async () => {
    invoke.mockRejectedValueOnce(new Error('项目上下文已切换，已拒绝跨项目读写'))

    await useCharacterStore.getState().load(PROJECT_A)

    expect(useCharacterStore.getState()).toMatchObject({
      characters: [],
      dataProjectKey: PROJECT_A,
      loaded: false,
      lastError: '出了意外问题，暂时说不清原因。请再试一次。',
    })
  })

  it('preserves an existing character draft ledger and blocks every write after reload fails', async () => {
    invoke.mockResolvedValueOnce([character('A 角色')])
    await useCharacterStore.getState().load(PROJECT_A)
    useCharacterStore.getState().updateField('id:A 角色', 'notes', '未保存草稿')
    const ledgerBeforeFailure = useEditorStore.getState().draftLedgers[CHARACTER_DRAFT_TAB.id]

    invoke.mockRejectedValueOnce(new Error('database busy'))
    await useCharacterStore.getState().load(PROJECT_A)

    useCharacterStore.getState().addCharacter()
    useCharacterStore.getState().updateField('id:A 角色', 'notes', '不应覆盖')
    expect(useCharacterStore.getState().renameCharacter('id:A 角色', '不应改名')).toBe(false)
    await expect(useCharacterStore.getState().deleteCharacter('id:A 角色', PROJECT_A))
      .resolves.toBe(false)
    await expect(useCharacterStore.getState().saveAll(PROJECT_A))
      .rejects.toThrow(/切换项目/)

    expect(useCharacterStore.getState()).toMatchObject({
      characters: [],
      dataProjectKey: PROJECT_A,
      loaded: false,
      loadingProjectKey: null,
      lastError: '出了意外问题，暂时说不清原因。请再试一次。',
    })
    expect(useEditorStore.getState().draftLedgers[CHARACTER_DRAFT_TAB.id])
      .toBe(ledgerBeforeFailure)
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})

describe('读名单期间选中角色', () => {
  it('重读名单期间点了另一位，读完选中的是那一位', async () => {
    invoke.mockResolvedValueOnce([character('甲'), character('乙')])
    await useCharacterStore.getState().load(PROJECT_A)
    let release!: (cards: CharacterCard[]) => void
    invoke.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const reload = useCharacterStore.getState().load(PROJECT_A)

    useCharacterStore.getState().setSelectedId('id:乙')
    release([character('甲'), character('乙')])
    await reload

    expect(useCharacterStore.getState()).toMatchObject({ selectedId: 'id:乙' })
  })

  it('连读两次名单、先发的那次后回来：名单是后一次读到的', async () => {
    let releaseOlder!: (cards: CharacterCard[]) => void
    invoke.mockReturnValueOnce(new Promise(resolve => { releaseOlder = resolve }))
    const older = useCharacterStore.getState().load(PROJECT_A)
    invoke.mockResolvedValueOnce([character('甲'), character('乙'), character('丙')])
    await useCharacterStore.getState().load(PROJECT_A)

    releaseOlder([character('甲')])
    await older

    expect(useCharacterStore.getState().characters.map(card => card.name)).toEqual(['甲', '乙', '丙'])
  })

  it('选中的人读完后已不在名单里，落到第一位，不报错', async () => {
    useCharacterStore.getState().beginProjectLoad(PROJECT_A)
    useCharacterStore.getState().setSelectedId('id:已删除')
    invoke.mockResolvedValueOnce([character('甲'), character('乙')])
    await useCharacterStore.getState().load(PROJECT_A)

    expect(useCharacterStore.getState()).toMatchObject({ selectedId: 'id:甲', lastError: null })
  })
})
