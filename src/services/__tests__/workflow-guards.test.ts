import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { failureText } from '../../i18n/app-errors'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import {
  type GuardResult,
  guardArchitectureGeneration,
  guardChapterWriting,
  guardCharacterRegeneration,
  guardDirectoryGeneration,
  guardRepairPostProcess,
} from '../workflow-guards'
import { ipc } from '../ipc-client'

vi.mock('../ipc-client', () => ({
  ipc: {
    invokeWithProjectSession: vi.fn(),
  },
}))

function displayed(guard: GuardResult) {
  return { ...guard, message: guard.note && failureText(currentInterfaceLocale(), { note: guard.note }) }
}

const projectPath = 'C:/novels/guard-directory'
const projectSession: ProjectSessionContext = {
  projectId: 'guard-directory',
  leaseId: 'lease-guard-directory',
  projectPath,
}
const project = {
  id: projectSession.projectId,
  sessionLease: projectSession.leaseId,
  path: projectPath,
  name: 'Guard Directory',
  novelConfig: {},
}
let currentProject: typeof project | null = project

vi.mock('../../stores/project-store', () => ({
  useProjectStore: {
    getState: vi.fn(() => ({ currentProject })),
    subscribe: vi.fn(() => () => {}),
  },
}))

afterEach(() => {
  currentProject = project
  project.novelConfig = {}
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
})

describe('architecture workflow guard locale', () => {
  it('returns a missing-project guard in English', () => {
    currentProject = null
    useLocaleStore.setState({ locale: 'en-US' })

    const result = displayed(guardArchitectureGeneration(projectPath, projectSession))

    expect(result).toMatchObject({ ok: false, message: 'Open or create a project first.' })
  })

  it('returns a missing-config guard in English', () => {
    useLocaleStore.setState({ locale: 'en-US' })

    const result = displayed(guardArchitectureGeneration(projectPath, projectSession))

    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining('Fill in the core outline or protagonist profile'),
    })
    expect(result.message).not.toMatch(/[\u4e00-\u9fff]/u)
  })
})

describe('directory workflow guard', () => {
  beforeEach(() => {
    vi.mocked(ipc.invokeWithProjectSession).mockReset()
    vi.mocked(ipc.invokeWithProjectSession).mockImplementation((async (
      _session: ProjectSessionContext,
      channel: string,
    ) => {
      if (channel === 'db:project-core-get') {
        return {
          premise: 'p'.repeat(60),
          charactersArch: '',
          worldbuilding: 'w'.repeat(60),
          synopsis: 's'.repeat(60),
        }
      }
      if (channel === 'db:character-get-all') return []
      throw new Error(`Unexpected channel: ${channel}`)
    }) as never)
  })

  it('hard-blocks an empty character roster before optional architecture warnings', async () => {
    expect(displayed(await guardDirectoryGeneration(projectPath, projectSession))).toMatchObject({
      ok: false,
      message: expect.stringContaining('角色卡不存在'),
    })
    expect(vi.mocked(ipc.invokeWithProjectSession).mock.calls.map(([, channel]) => channel))
      .toEqual(['db:project-core-get', 'db:character-get-all'])
  })

  it.each([
    {
      label: 'story premise',
      core: null,
      expected: 'There is no story premise yet',
    },
    {
      label: 'character roster',
      core: {
        premise: 'p'.repeat(60),
        charactersArch: '',
        worldbuilding: 'w'.repeat(60),
        synopsis: 's'.repeat(60),
      },
      expected: 'No character cards exist',
    },
  ])('returns a missing-$label guard in English', async ({ core, expected }) => {
    useLocaleStore.setState({ locale: 'en-US' })
    vi.mocked(ipc.invokeWithProjectSession).mockImplementation((async (
      _session: ProjectSessionContext,
      channel: string,
    ) => {
      if (channel === 'db:project-core-get') return core
      if (channel === 'db:character-get-all') return []
      throw new Error(`Unexpected channel: ${channel}`)
    }) as never)

    const result = displayed(await guardDirectoryGeneration(projectPath, projectSession))

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining(expected) })
    expect(result.message).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('lists missing sections in the language active after the character check returns', async () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    let finish!: (value: unknown) => void
    vi.mocked(ipc.invokeWithProjectSession).mockImplementation(((_session: ProjectSessionContext, channel: string) => {
      if (channel === 'db:project-core-get') return Promise.resolve({ premise: 'p'.repeat(60), charactersArch: '', worldbuilding: '', synopsis: 's'.repeat(60) })
      if (channel === 'db:character-get-all') return new Promise(resolve => { finish = resolve })
      throw new Error(`Unexpected channel: ${channel}`)
    }) as never)

    const pending = guardDirectoryGeneration(projectPath, projectSession)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    useLocaleStore.setState({ locale: 'en-US' })
    finish([{ id: 1 }])
    const result = displayed(await pending)

    expect(result).toMatchObject({ ok: true, message: expect.stringContaining('Worldbuilding') })
    expect(result.message).not.toMatch(/\p{Script=Han}/u)
  })
})

describe('chapter workflow guard locale', () => {
  it('returns the missing-blueprint guard in the frozen English locale', async () => {
    vi.mocked(ipc.invokeWithProjectSession).mockResolvedValueOnce([])
    useLocaleStore.setState({ locale: 'en-US' })

    expect(displayed(await guardChapterWriting(1, projectPath, projectSession))).toMatchObject({
      ok: false,
      message: expect.stringContaining('No chapter blueprints have been generated'),
    })
  })
})

describe('character regeneration guard locale', () => {
  it('returns both character-regeneration failures in English', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    currentProject = null
    expect(displayed(await guardCharacterRegeneration())).toMatchObject({
      ok: false,
      message: 'Open or create a project first.',
    })

    currentProject = project
    vi.mocked(ipc.invokeWithProjectSession).mockResolvedValueOnce([{ chapterNumber: 1 }])
    const blocked = displayed(await guardCharacterRegeneration(projectSession))

    expect(blocked).toMatchObject({
      ok: false,
      message: expect.stringContaining('Character cards cannot be regenerated while chapter blueprints exist'),
    })
    expect(blocked.message).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('reads the interface language when the blueprint check returns, not when it started', async () => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    currentProject = project
    let finish!: (value: unknown) => void
    vi.mocked(ipc.invokeWithProjectSession).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }) as never)
    const pending = guardCharacterRegeneration(projectSession)
    useLocaleStore.setState({ locale: 'en-US' })
    finish([{ chapterNumber: 1 }])

    expect(displayed(await pending)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Character cards cannot be regenerated while chapter blueprints exist'),
    })
  })
})

describe('repair post-processing guard', () => {
  type Step = { stepKey: string; ok: boolean }
  function chapterTwoRun(steps: Step[] | null) {
    vi.mocked(ipc.invokeWithProjectSession).mockImplementation((async (_session: unknown, channel: unknown) => {
      switch (channel) {
        case 'db:draft-get-max-finalized-chapter': return 3
        case 'db:post-process-get-latest-run':
          return steps && { id: 'run-2', triggerSourceType: 'chapter_finalize', triggerSourceId: 'finalization:f2', sourceLabel: '', allCriticalPassed: true, createdAt: '', updatedAt: '' }
        case 'db:post-process-get-steps':
          return steps!.map(step => ({ ...step, label: step.stepKey, critical: false, errorMsg: step.ok ? '' : 'FINALIZATION_GENERATION_INCOMPLETE', lastAttemptAt: '', attemptCount: 1 }))
        default: throw new Error(`unexpected IPC: ${String(channel)}`)
      }
    }) as never)
  }
  afterEach(() => vi.mocked(ipc.invokeWithProjectSession).mockReset())

  it('lets an earlier chapter repair a step that did not finish, for example after the chapter was reopened and replaced', async () => {
    chapterTwoRun([{ stepKey: 'kb_import', ok: true }, { stepKey: 'chapter_notes', ok: true }, { stepKey: 'character_cards', ok: false }])

    await expect(guardRepairPostProcess(2, projectPath, projectSession)).resolves.toEqual({ ok: true })
  })

  it('lets an earlier chapter whose current final was never post-processed run it', async () => {
    chapterTwoRun(null)

    await expect(guardRepairPostProcess(2, projectPath, projectSession)).resolves.toEqual({ ok: true })
  })

  it('refuses an earlier chapter whose post-processing all succeeded, in the interface language', async () => {
    chapterTwoRun([{ stepKey: 'kb_import', ok: true }, { stepKey: 'chapter_notes', ok: true }, { stepKey: 'character_cards', ok: true }])

    expect(displayed(await guardRepairPostProcess(2, projectPath, projectSession))).toMatchObject({
      ok: false, message: '第 2 章的定稿后处理已经全部完成，没有需要修复的步骤。',
    })
    useLocaleStore.setState({ locale: 'en-US' })
    const english = displayed(await guardRepairPostProcess(2, projectPath, projectSession))
    expect(english).toMatchObject({ ok: false, message: expect.stringContaining('Chapter 2') })
    expect(english.message).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('still lets the latest finalized chapter repair', async () => {
    chapterTwoRun([{ stepKey: 'kb_import', ok: true }])

    await expect(guardRepairPostProcess(3, projectPath, projectSession)).resolves.toEqual({ ok: true })
  })
})

describe('写第 3 章前第 2 章没准备好时，提示指向现在能点到的入口（#663）', () => {
  function chapterTwo(state: 'not-finalized' | 'post-process-failed') {
    vi.mocked(ipc.invokeWithProjectSession).mockImplementation((async (_session: unknown, channel: unknown) => {
      switch (channel) {
        case 'db:blueprint-get-all': return [{ chapterNumber: 3 }]
        case 'db:character-get-all': return [{ id: 1 }]
        case 'db:draft-get-finalized': return state === 'not-finalized' ? null : { id: 2 }
        case 'db:post-process-get-latest-run':
          return { id: 'run-2', sourceLabel: '', allCriticalPassed: false, createdAt: '', updatedAt: '' }
        case 'db:post-process-get-steps':
          return [{ stepKey: 'chapter_notes', label: '章节要点', critical: true, ok: false, errorMsg: 'failed', lastAttemptAt: '', attemptCount: 1 }]
        default: throw new Error(`unexpected IPC: ${String(channel)}`)
      }
    }) as never)
  }
  afterEach(() => vi.mocked(ipc.invokeWithProjectSession).mockReset())

  it.each(['not-finalized', 'post-process-failed'] as const)('%s：中文提示让作者去「正文」打开第 2 章，不提已删除的草稿箱', async state => {
    chapterTwo(state)
    const result = displayed(await guardChapterWriting(3, projectPath, projectSession))

    expect(result.ok).toBe(false)
    expect(result.message).toContain('「正文」打开第 2 章')
    expect(result.message).not.toContain('草稿箱')
    if (state === 'post-process-failed') expect(result.message).toContain('「定稿后处理」')
  })

  it('日文界面：提示与失败的后处理步骤名均为日文', async () => {
    chapterTwo('post-process-failed')
    useLocaleStore.setState({ locale: 'en-US', interfaceLocale: 'ja-JP' })
    const result = displayed(await guardChapterWriting(3, projectPath, projectSession))

    expect(result.message).toBe('第2章は定稿済みですが、次の処理が完了していません。\n• 章のプロット要点\n\n「本文」で第2章を開き、「定稿後処理」で失敗したステップを確認してください。')
  })

  it('批量运行占着第 2 章、第 2 章关键步骤已记失败：照旧说失败，不说还在整理', async () => {
    chapterTwo('post-process-failed')
    const { useWorkflowStore } = await import('../../stores/workflow-store')
    useWorkflowStore.setState({ activeRuns: [{ id: 'batch', projectPath, resourceKeys: ['chapter:2', 'chapter:3'], title: '批量自动定稿', status: 'running' } as never] })
    try {
      const result = displayed(await guardChapterWriting(3, projectPath, projectSession))

      expect(result.message).toContain('「定稿后处理」')
      expect(result.message).not.toContain('后台还在整理')
      expect(result.pending).toBeUndefined()
    } finally {
      useWorkflowStore.setState({ activeRuns: [] })
    }
  })

  it.each(['not-finalized', 'post-process-failed'] as const)('%s: the English message points to Manuscript, not the removed Drafts entry', async state => {
    chapterTwo(state)
    useLocaleStore.setState({ locale: 'en-US' })
    const result = displayed(await guardChapterWriting(3, projectPath, projectSession))

    expect(result.ok).toBe(false)
    expect(result.message).toContain('Open Chapter 2 in Manuscript')
    expect(result.message).not.toMatch(/\bDrafts\b/u)
    if (state === 'post-process-failed') expect(result.message).toContain('After finalization')
  })
})
