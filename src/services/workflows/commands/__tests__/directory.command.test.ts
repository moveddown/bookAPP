import { fixtureGenerationOutcome } from '../../../../../test/helpers/generation-outcome'
import { WORKFLOW_GENERATION_BUDGETS } from '../base-command'
import { TerminalProviderFailureError } from '../../../generation/generation-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useWorkflowStore, type StepCallbacks, type WorkflowContext } from '../../../../stores/workflow-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import {
  GenerationAttemptError,
  GenerationHarnessError,
  type GenerationAttemptReceipt,
  type GenerationOutcome,
  type GenerationSession,
  type GenerationTask,
} from '../../../generation/generation-harness'
import type { GenerationRuntime } from '../../../generation/generation-runtime'
import {
  DirectoryPartialCommitError,
  DirectoryPostCommitCancellationError,
  DirectoryPostCommitSyncError,
  GenerateDirectoryCommand,
  retryDirectoryCharacterSync,
} from '../directory.command'
import { listPendingDirectoryCharacterSyncs } from '../../directory-character-sync-recovery'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { expectEndedWith } from '../../../../stores/__tests__/run-failure-expect'

type Blueprint = {
  chapterNumber: number
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string[]
  newCharacterCandidates?: Array<{ name: string; role: 'protagonist' | 'antagonist' | 'supporting' | 'minor' }>
  suspenseHook: string
  userGuidance: string
  notes: string
  notesUpdatedAt: string
  relationshipHints: unknown
  startState?: string
  endState?: string
  mustAvoid?: string
  povCharacter?: string
}

const projectSnapshot = {
  expectedProjectPath: 'C:\\tmp\\vela-test',
  novelConfig: {
    totalChapters: 5,
    globalGuidance: '',
    genre: '玄幻',
  },
}

let authoritySequenceResult: Record<string, unknown>

function workflowContext(): WorkflowContext {
  return {
    runId: 'test-run',
    projectPath: projectSnapshot.expectedProjectPath,
    projectSession: {
      projectId: 'project-1',
      leaseId: 'lease-project-1',
      projectPath: projectSnapshot.expectedProjectPath,
    },
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'),
    data: { architecture: '故事前提'.repeat(30) },
    cancelled: false,
  }
}

function historicalDirectoryContext(): WorkflowContext {
  const context = workflowContext()
  context.data.directoryResumeHandle = { projectId: 'project-1', epoch: 'legacy-epoch', rootActionId: 'frozen-legacy-root', runId: 'frozen-legacy-run' }
  return context
}

function stepCallbacks(): StepCallbacks {
  return {
    log: vi.fn(),
    setProgress: vi.fn(),
    appendText: vi.fn(),
  }
}

function blueprint(chapterNumber: number, overrides: Partial<Blueprint> = {}): Blueprint {
  return {
    chapterNumber,
    title: `第${chapterNumber}章`,
    role: '发展',
    purpose: `推进第${chapterNumber}章`,
    keyEvents: `第${chapterNumber}章发生关键事件`,
    characters: [],
    relationshipHints: [],
    suspenseHook: `第${chapterNumber}章留下新的悬念`,
    userGuidance: '',
    notes: '',
    notesUpdatedAt: '',
    ...overrides,
  }
}

function modelBlueprint(chapterNumber: number, overrides: Partial<Blueprint> = {}): Record<string, unknown> {
  const candidate = blueprint(
    chapterNumber,
    { characters: ['主角'], ...overrides },
  )
  return {
    chapterNumber: candidate.chapterNumber,
    title: candidate.title,
    role: candidate.role,
    purpose: candidate.purpose,
    keyEvents: candidate.keyEvents,
    characters: candidate.characters,
    newCharacterCandidates: candidate.newCharacterCandidates,
    relationships: candidate.relationshipHints,
    suspenseHook: candidate.suspenseHook,
  }
}

function blueprintJson(chapterNumbers: readonly number[]): string {
  return JSON.stringify({ blueprints: chapterNumbers.map(chapterNumber => modelBlueprint(chapterNumber)) })
}

function directoryOutcome(
  content: string,
  attempt: number,
  finishReason: GenerationAttemptReceipt['finishReason'],
  purpose?: string,
): GenerationOutcome {
  return fixtureGenerationOutcome(content, {
    ...(purpose ? { purpose } : {}),
    model: {
      id: 'model-1',
      configurationRevision: 'revision-1',
      endpointFingerprint: 'endpoint-1',
    },
    capabilities: {
      contextWindowTokens: null,
      maxOutputTokens: 4096,
      reasoning: null,
      structuredOutput: true,
      usage: true,
      source: {
        contextWindowTokens: 'unknown',
        maxOutputTokens: 'legacy-profile',
        featureFlags: 'unknown',
      },
    },
    budget: Object.freeze({
      attempt,
      maxAttempts: 20,
      requestedOutputTokens: 4096,
      cumulativeRequestedOutputTokens: attempt * 4096,
      maxRequestedOutputTokens: 100_000,
      maxRequestedOutputTokensPerAttempt: 4096,
      deadlineAt: Number.MAX_SAFE_INTEGER,
    }),
    finishReason,
  })
}

function generationSession(
  complete: GenerationSession['complete'],
): GenerationSession {
  return {
    complete,
  }
}

function testRuntime(session: GenerationSession): GenerationRuntime & { close: ReturnType<typeof vi.fn> } {
  const close = vi.fn(async () => {})
  return {
    execute: operation => operation({
      session,
    }),
    close,
  }
}

function taskRange(task: GenerationTask): [number, number] {
  const prompt = task.messages.find(message => message.role === 'user')?.content ?? ''
  const match = /第(\d+)章到第(\d+)章/u.exec(prompt)
  const compactMatch = /targetChapterNumber"?\s*:\s*(\d+)/u.exec(prompt)
  if (!match && compactMatch) return [Number(compactMatch[1]), Number(compactMatch[1])]
  if (!match) throw new Error(`missing directory range in prompt: ${prompt}`)
  return [Number(match[1]), Number(match[2])]
}

function stubIpcInvoke(handler: (channel: string, ...args: unknown[]) => unknown) {
  const invoke = vi.fn((channel: string, ...args: unknown[]) => Promise.resolve(
    channel === 'prompt:load-global' ? { templates: [], diagnostics: [] }
      : channel === 'fs:check-exists' && String(args[0]).endsWith('/.ai-novel/prompts') ? false
        : channel === 'db:draft-authority-sequence' ? authoritySequenceResult
        : handler(channel, ...args),
  ))
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke,
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(),
    },
  })
  return invoke
}

function successfulCommitHandler(overrides: {
  snapshot?: readonly Blueprint[]
  stored?: readonly Blueprint[]
  other?: (channel: string, ...args: unknown[]) => unknown
} = {}) {
  const syncOperations = new Map<string, Record<string, unknown>>()
  return (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-commit-range') {
      const request = args[0] as {
        mode: 'full' | 'replace-range'
        operationId: string
        startChapter: number
        endChapter: number
        blueprints: Blueprint[]
      }
      const snapshot = overrides.snapshot ?? request.blueprints
      const characterSyncInput = snapshot.map(item => (
        item.characters.length === 1
          && item.characters[0] === '主角'
          && Array.isArray(item.relationshipHints)
          && item.relationshipHints.length === 0
          ? { ...item, characters: [] }
          : item
      ))
      const syncOperation = {
        operationId: `blueprint-sync-${request.operationId}`,
        blueprintCommitOperationId: request.operationId,
        blueprintCommitPayloadHash: 'a'.repeat(64),
        status: 'pending',
        startChapter: request.startChapter,
        endChapter: request.endChapter,
        characterSyncInput,
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      }
      syncOperations.set(syncOperation.operationId, syncOperation)
      return {
        success: true,
        receipt: {
          mode: request.mode,
          operationId: request.operationId,
          payloadHash: 'a'.repeat(64),
          idempotent: false,
          startChapter: request.startChapter,
          endChapter: request.endChapter,
          chapterNumbers: snapshot.map(item => item.chapterNumber),
          snapshot,
          characterSyncInput,
          characterSyncOperation: syncOperation,
        },
      }
    }
    if (channel === 'db:blueprint-character-sync-list-pending') {
      return [...syncOperations.values()].filter(operation => operation.status === 'pending')
    }
    if (channel === 'db:blueprint-character-sync-get') {
      return syncOperations.get(String(args[0])) ?? null
    }
    if (channel === 'db:blueprint-character-sync-complete') {
      const operationId = String(args[0])
      const operation = syncOperations.get(operationId)
      if (!operation) return { success: false, error: 'operation missing' }
      const completionReceipt = {
        blueprintCommitOperationId: operation.blueprintCommitOperationId,
        operationId,
        status: 'already-satisfied',
      }
      const completed = {
        ...operation,
        status: 'completed',
        completionReceipt,
        completedAt: '2026-01-01 00:01:00',
        updatedAt: '2026-01-01 00:01:00',
      }
      syncOperations.set(operationId, completed)
      return { success: true, operation: completed }
    }
    if (channel === 'db:blueprint-get-all') return [...(overrides.stored ?? [])]
    return overrides.other?.(channel, ...args) ?? { success: true }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  authoritySequenceResult = {
    status: 'empty',
    lastChapterNumber: 0,
    nextChapterNumber: 1,
    gaps: [],
    duplicateChapterNumbers: [],
    authorityFingerprint: 'f'.repeat(64),
  }
  useProjectStore.setState({
    currentProject: {
      id: 'project-1',
      name: '测试项目',
      path: projectSnapshot.expectedProjectPath,
      sessionLease: 'lease-project-1',
      novelConfig: {
        genre: '玄幻',
        subGenre: '',
        targetAudience: '男频',
        totalChapters: 5,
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
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useProjectStore.setState({ currentProject: null })
})

describe('GenerateDirectoryCommand', () => {
  it('uses finalized authority as the default append start when no explicit range is supplied', async () => {
    authoritySequenceResult = {
      status: 'continuous',
      lastChapterNumber: 9,
      nextChapterNumber: 10,
      gaps: [],
      duplicateChapterNumbers: [],
      authorityFingerprint: 'a'.repeat(64),
    }
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async () => directoryOutcome(blueprintJson([10]), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'append', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 10 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1])
      .toMatchObject({ startChapter: 10, endChapter: 10 })
  })

  it('appends after the last finalized chapter when a middle chapter was deleted (#564)', async () => {
    authoritySequenceResult = {
      status: 'gapped',
      lastChapterNumber: 9,
      nextChapterNumber: 10,
      gaps: [{ from: 4, to: 4, cause: 'deleted' }],
      duplicateChapterNumbers: [],
      authorityFingerprint: 'a'.repeat(64),
    }
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async () => directoryOutcome(blueprintJson([10]), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'append', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 10 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1])
      .toMatchObject({ startChapter: 10, endChapter: 10 })
  })

  it('fails before opening a runtime when one chapter has two finalized rows', async () => {
    authoritySequenceResult = {
      status: 'invalid',
      lastChapterNumber: 9,
      gaps: [],
      duplicateChapterNumbers: [4],
      authorityFingerprint: 'b'.repeat(64),
    }
    stubIpcInvoke(successfulCommitHandler())
    const createRuntime = vi.fn()
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      projectSnapshot,
      { createRuntime: createRuntime as never },
    )

    await expect(command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() }))
      .rejects.toThrow(/权威定稿的第 4 章存在重复记录/u)
    expect(createRuntime).not.toHaveBeenCalled()
  })

  it.each([
    ['author target', 900, false, 900, '630–1170'],
    ['compact fallback target', 1500, true, 1500, '1050–1950'],
    ['rounded author target', 919, false, 919, '643–1195'],
    ['existing default', undefined, false, 3000, '2100–3900'],
  ] as const)('puts the %s chapter capacity at the end of every production request', async (
    _label,
    wordsPerChapter,
    forceCompact,
    expectedTarget,
    expectedRange,
  ) => {
    stubIpcInvoke(successfulCommitHandler())
    const observedTasks: GenerationTask[] = []
    const session = generationSession(async task => {
      observedTasks.push(task)
      const compact = task.purpose.includes(':compact-single:')
      return directoryOutcome(JSON.stringify({
        blueprints: [modelBlueprint(1, {
          relationshipHints: forceCompact && !compact
            ? [{ from: '主角', to: '未声明角色', relation: '对手' }]
            : [],
        })],
      }), observedTasks.length, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      {
        ...projectSnapshot,
        novelConfig: {
          ...projectSnapshot.novelConfig,
          totalChapters: 1,
          wordsPerChapter,
        },
      },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(observedTasks).toHaveLength(forceCompact ? 2 : 1)
    for (const task of observedTasks) {
      const user = task.messages.find(message => message.role === 'user')?.content ?? ''
      expect(user).toContain(`每章正文目标约 ${expectedTarget} 字，可接受范围 ${expectedRange} 字`)
      expect(user).toContain('作者指定事件与字数目标均为权威事实，不得删除、改写或擅自调整')
      expect(user).toContain('只计一个语义事件')
      expect(user).toContain('不擅自增加独立事件')
      expect(user).toContain('不得把全部背景逐项演成场景')
      expect(user).toContain('容量冲突：…')
      expect(user.trim().endsWith('不写章节正文。')).toBe(true)
    }
    if (forceCompact) {
      const compactPrompt = observedTasks.at(-1)?.messages.find(message => message.role === 'user')?.content ?? ''
      expect(compactPrompt).toContain(`"targetWordsPerChapter":${expectedTarget}`)
    }
  })

  it('sends English blueprint instructions through the provider request for an English project', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const observedTasks: GenerationTask[] = []
    const session = generationSession(async task => {
      observedTasks.push(task)
      const prompt = task.messages.find(message => message.role === 'user')?.content ?? ''
      const diagnosticRebuild = prompt.includes('[Previous contract violation]')
      return directoryOutcome(JSON.stringify({
        blueprints: [modelBlueprint(1, {
          role: 'inciting incident',
          relationshipHints: diagnosticRebuild
            ? []
            : [{ from: '主角', to: 'Unknown character', relation: 'rival' }],
          suspenseHook: 'A sealed letter names the next suspect.',
        })],
      }), observedTasks.length, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      {
        ...projectSnapshot,
        novelConfig: {
          ...projectSnapshot.novelConfig,
          genre: '科幻',
          totalChapters: 1,
          wordsPerChapter: 919,
        },
      },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )
    const context = {
      ...workflowContext(),
      writingLanguage: 'en-US' as const,
      data: { architecture: 'The sign “夜航 Café” must remain byte-for-byte unchanged.' },
    }

    await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    const observedTask = observedTasks.at(-1)
    const system = observedTask?.messages.find(message => message.role === 'system')?.content ?? ''
    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(observedTasks).toHaveLength(2)
    for (const task of observedTasks) {
      expect(task.messages.find(message => message.role === 'user')?.content)
        .toContain('Target about 919 words per chapter, with an acceptable range of 643-1195')
    }
    expect(observedTasks.map(task => task.purpose)).toEqual([
      'chapter-blueprint-directory',
      'chapter-blueprint-directory:compact-single:chapter-1',
    ])
    expect(observedTask?.purpose).toBe('chapter-blueprint-directory:compact-single:chapter-1')
    expect(system).toContain('You are an experienced chapter architect')
    expect(system).toContain('[Immutable system contract]')
    expect(user).toContain('Build the complete chapter blueprint from only the bounded facts below.')
    expect(user).not.toContain('suspenseHookCharacters')
    expect(user).toContain('"role":"short structural label"')
    expect(user).toContain('code=relationship_endpoint_not_in_characters path=blueprints[0].relationships[0]')
    expect(user).not.toContain('actualCharacters')
    expect(user).toContain('Science fiction')
    expect(user).not.toContain('科幻')
    expect(user).toContain('The sign “夜航 Café” must remain byte-for-byte unchanged.')
    expect(user).not.toContain('【不可变蓝图 JSON 合同】')
  })

  it('keeps an English project in English when the actual blueprint request enters syntax repair', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const completeBlueprint = JSON.stringify({
      blueprints: [modelBlueprint(1, { title: 'Café 夜航' })],
    })
    const malformedBlueprint = completeBlueprint.slice(0, -2)
    let attempt = 0
    const session = generationSession(async task => {
      attempt += 1
      if (attempt === 1) {
        return directoryOutcome(malformedBlueprint, attempt, 'stop', task.purpose)
      }

      const system = task.messages.find(message => message.role === 'system')?.content ?? ''
      const user = task.messages.find(message => message.role === 'user')?.content ?? ''
      expect(user).toContain('[Supplemental writing skill: Blueprint craft]')
      expect(user).toContain('Preserve causal structure across chapters.')
      expect(task.purpose).toBe('chapter-blueprint-directory:structured-syntax-repair')
      expect(system).toContain('You repair JSON syntax')
      expect(system).not.toContain('你是结构化 JSON 语法修复器')
      expect(user).toContain(malformedBlueprint)
      expect(user).toContain('Café 夜航')
      return directoryOutcome(completeBlueprint, attempt, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )
    const context = {
      ...workflowContext(),
      writingLanguage: 'en-US' as const,
      writingSkills: Object.freeze({
        planning: Object.freeze({
          skillId: 'user:blueprint-craft', name: 'Blueprint craft', stage: 'planning' as const,
          source: 'user' as const, writingLanguage: 'en-US' as const,
          content: 'Preserve causal structure across chapters.', utf8Bytes: 42,
        }),
      }),
    }

    const result = await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    expect(result[0]?.title).toBe('Café 夜航')
    expect(attempt).toBe(2)
  })

  it('allows a new directory run while an older character sync remains independently retryable', async () => {
    const operation = {
      operationId: 'blueprint-sync-previous-run',
      blueprintCommitOperationId: 'previous-run',
      blueprintCommitPayloadHash: 'a'.repeat(64),
      status: 'pending',
      startChapter: 1,
      endChapter: 2,
      characterSyncInput: [blueprint(1, { characters: ['林岚'] })],
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    }
    const commitHandler = successfulCommitHandler()
    stubIpcInvoke((channel, ...args) => (
      channel === 'db:blueprint-character-sync-list-pending'
        ? [operation]
        : commitHandler(channel, ...args)
    ))
    const session = generationSession(async () => directoryOutcome(blueprintJson([1]), 1, 'stop'))
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(result).toHaveLength(1)
    expect(createRuntime).toHaveBeenCalledOnce()
  })

  it('keeps a larger logical range in one transaction while the executor makes ordered five-item batches', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const observedRanges: Array<[number, number]> = []
    let firstPrompt = ''
    const session = generationSession(async task => {
      if (!firstPrompt) firstPrompt = task.messages.find(message => message.role === 'user')?.content ?? ''
      const range = taskRange(task)
      observedRanges.push(range)
      const chapters = Array.from(
        { length: range[1] - range[0] + 1 },
        (_, index) => range[0] + index,
      )
      return directoryOutcome(blueprintJson(chapters), observedRanges.length, 'stop')
    })
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(result.map(item => item.chapterNumber)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(observedRanges).toEqual([[1, 5], [6, 7]])
    expect(firstPrompt).toContain('【不可变蓝图 JSON 合同】')
    for (const field of ['chapterNumber', 'title', 'role', 'purpose', 'keyEvents', 'characters', 'relationships', 'suspenseHook']) {
      expect(firstPrompt).toContain(field)
    }
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
    expect(createRuntime).toHaveBeenCalledWith({ budget: WORKFLOW_GENERATION_BUDGETS.structured }, expect.objectContaining({
      selection: expect.objectContaining({ operation: 'chapter-blueprint-directory', promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data' }),
    }))
  })

  it('resumes one frozen historical eleven-chapter append with the authoritative bounded cost plan', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const observedRanges: Array<[number, number]> = []
    const session = generationSession(async task => {
      const range = taskRange(task)
      observedRanges.push(range)
      const chapters = Array.from(
        { length: range[1] - range[0] + 1 },
        (_, index) => range[0] + index,
      )
      return directoryOutcome(blueprintJson(chapters), observedRanges.length, 'stop')
    })
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand(
      { mode: 'append', startChapter: 10, count: 11 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 20 } },
      { createRuntime },
    )

    const result = await command.execute({ step: {}, context: historicalDirectoryContext(), callbacks: stepCallbacks() })

    expect(result.map(item => item.chapterNumber))
      .toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    expect(observedRanges).toEqual([[10, 14], [15, 19], [20, 20]])
    expect(createRuntime).toHaveBeenCalledWith({ budget: WORKFLOW_GENERATION_BUDGETS.structured }, expect.objectContaining({
      selection: expect.objectContaining({ operation: 'chapter-blueprint-directory', promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data' }),
    }))
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
  })

  it('commits append generation as an exact replace-range operation', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async task => {
      const range = taskRange(task)
      return directoryOutcome(blueprintJson([range[0], range[1]]), 1, 'stop')
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'append', startChapter: 2, count: 2 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1])
      .toMatchObject({
        mode: 'replace-range',
        startChapter: 2,
        endChapter: 3,
        blueprints: [{ chapterNumber: 2 }, { chapterNumber: 3 }],
      })
  })

  it('AI 一次生成多章时产出衔接字段，下一批拿到上一章的终点和作者已填的内容，提交带上 AI 写的值', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler({ stored: [blueprint(6, { mustAvoid: '作者：本章不揭示信的来历' })] }))
    const prompts: string[] = []
    const session = generationSession(async task => {
      prompts.push(task.messages.find(message => message.role === 'user')?.content ?? '')
      const [from, to] = taskRange(task)
      const chapters = Array.from({ length: to - from + 1 }, (_, index) => from + index)
      return directoryOutcome(JSON.stringify({ blueprints: chapters.map(chapter => ({
        ...modelBlueprint(chapter),
        ...(chapter > 1 ? { startState: `第${chapter - 1}章结尾：主角站在第${chapter}座桥头` } : {}),
        endState: `第${chapter}章结尾：主角站在第${chapter + 1}座桥头`,
        mustAvoid: [`第${chapter}章不写反派`],
        povCharacter: '主角',
      })) }), prompts.length, 'stop')
    })
    const context = workflowContext()
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) expect(prompt).toContain('【章节衔接字段】')
    expect(prompts[0]).not.toContain('已经定下的衔接内容')
    expect(prompts[1]).toContain(JSON.stringify([
      { chapterNumber: 5, endState: '第5章结尾：主角站在第6座桥头' },
      { chapterNumber: 6, mustAvoid: '作者：本章不揭示信的来历' },
    ]))
    const committed = (invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1] as { blueprints: Blueprint[] }).blueprints
    expect(committed.map(item => item.chapterNumber)).toEqual([1, 2, 3, 4, 5, 6, 7])
    for (const [index, item] of committed.entries()) {
      expect(item).toMatchObject({ endState: `第${item.chapterNumber}章结尾：主角站在第${item.chapterNumber + 1}座桥头`, mustAvoid: item.chapterNumber === 6 ? '作者：本章不揭示信的来历' : `第${item.chapterNumber}章不写反派`, povCharacter: '主角' })
      if (index > 0) expect(item.startState).toBe(committed[index - 1]!.endState)
    }
  })

  it('作者定下了下一章的起点时，生成本批最后一章的终点之前就交给模型', async () => {
    stubIpcInvoke(successfulCommitHandler({ stored: [blueprint(6, { startState: '作者：第6章从渡口开场' })] }))
    const prompts: string[] = []
    const session = generationSession(async task => {
      prompts.push(task.messages.find(message => message.role === 'user')?.content ?? '')
      const [from, to] = taskRange(task)
      return directoryOutcome(blueprintJson(Array.from({ length: to - from + 1 }, (_, index) => from + index)), prompts.length, 'stop')
    })
    const context = workflowContext()
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    expect(prompts[0]).toContain(JSON.stringify([{ chapterNumber: 6, startState: '作者：第6章从渡口开场' }]))
  })

  it('后一批进语法修复时，修复提示词带着本次运行前一批刚生成的上一章终点', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const repairPrompts: string[] = []
    let batches = 0
    const generated = (from: number, to: number) => JSON.stringify({ blueprints: Array.from({ length: to - from + 1 }, (_, index) => ({
      ...modelBlueprint(from + index),
      endState: `本次运行：第${from + index}章停在渡口`,
    })) })
    const session = generationSession(async task => {
      const user = task.messages.find(message => message.role === 'user')?.content ?? ''
      if (task.purpose === 'chapter-blueprint-directory:structured-syntax-repair') {
        repairPrompts.push(user)
        return directoryOutcome(generated(6, 7), batches, 'stop', task.purpose)
      }
      batches += 1
      const [from, to] = taskRange(task)
      const content = generated(from, to)
      return directoryOutcome(from === 6 ? content.slice(0, -2) : content, batches, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(repairPrompts).toHaveLength(1)
    expect(repairPrompts[0]).toContain(JSON.stringify({ chapterNumber: 5, endState: '本次运行：第5章停在渡口' }))
  })

  it('生成第 1–5 章时把用到起点的第 6 章也交给运行作为生成来源', async () => {
    stubIpcInvoke(successfulCommitHandler({ stored: [blueprint(6, { startState: '作者：第6章从渡口开场' })] }))
    const session = generationSession(async task => {
      const [from, to] = taskRange(task)
      return directoryOutcome(blueprintJson(Array.from({ length: to - from + 1 }, (_, index) => from + index)), 1, 'stop')
    })
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 5 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(createRuntime).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      selection: expect.objectContaining({ selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6] }),
    }))
  })

  it('模型收到的已定衔接值与提交里保留的值，都是生成开始时库里存的那一份', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler({ stored: [
      blueprint(6, { title: '旧的第六章', endState: '作者：第6章停在渡口', povCharacter: '林岚' }),
      blueprint(7, { title: '旧的第七章' }),
    ] }))
    const prompts: string[] = []
    const session = generationSession(async task => {
      prompts.push(task.messages.find(message => message.role === 'user')?.content ?? '')
      const [from, to] = taskRange(task)
      return directoryOutcome(JSON.stringify({ blueprints: Array.from({ length: to - from + 1 }, (_, index) => ({
        ...modelBlueprint(from + index),
        endState: `AI：第${from + index}章的终点`,
      })) }), prompts.length, 'stop')
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context: workflowContext(), callbacks: stepCallbacks() })

    expect(prompts[1]).toContain(JSON.stringify({ chapterNumber: 6, endState: '作者：第6章停在渡口', povCharacter: '林岚' }))
    for (const prompt of prompts) expect(prompt).not.toMatch(/旧的第[六七]章/u)
    const committed = (invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1] as { blueprints: Blueprint[] }).blueprints
    expect(committed.find(item => item.chapterNumber === 6)).toMatchObject({ endState: '作者：第6章停在渡口', povCharacter: '林岚' })
    expect(committed.find(item => item.chapterNumber === 7)).toMatchObject({ endState: 'AI：第7章的终点' })
  })

  it('commits only the validated prefix when a later five-item semantic batch fails', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    let attempt = 0
    const session = generationSession(async () => {
      attempt += 1
      if (attempt === 1) {
        return directoryOutcome(blueprintJson([1, 2, 3, 4, 5]), attempt, 'stop')
      }
      throw new GenerationAttemptError(
        'PROVIDER_REQUEST_FAILED',
        '模型请求失败。',
        directoryOutcome('', attempt, 'error').receipt,
      )
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 7 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 7 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await expect(command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })).rejects.toThrow(/已保存第 1–5 章完整蓝图/u)

    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')).toHaveLength(1)
    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1]).toMatchObject({ mode: 'replace-range', startChapter: 1, endChapter: 5 })
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-upsert-many')
  })

  it.each([10, 50, 200])('keeps %s chapters on a frozen historical root without changing its finite budget', async count => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const ranges: Array<[number, number]> = []
    const session = generationSession(async task => {
      const range = taskRange(task)
      ranges.push(range)
      if (ranges.length > 32) throw new Error('ROOT_BUDGET_EXHAUSTED')
      return directoryOutcome(blueprintJson(Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i)), ranges.length, 'stop')
    })
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand({ mode: 'full', count }, { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: count } }, { createRuntime })
    const execution = command.execute({ step: {}, context: historicalDirectoryContext(), callbacks: stepCallbacks() })
    if (count === 200) {
      await expect(execution).rejects.toThrow()
      expect(ranges).toHaveLength(33)
      const commits = invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')
      expect(commits).toHaveLength(1)
      expect(commits[0][1]).toMatchObject({ mode: 'replace-range', startChapter: 1, endChapter: 160 })
    } else {
      expect((await execution).map(item => item.chapterNumber)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
      expect(ranges).toHaveLength(count / 5)
      expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')).toHaveLength(1)
    }
    expect(createRuntime).toHaveBeenCalledOnce()
    const covered = ranges.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i))
    expect(new Set(covered).size).toBe(covered.length)
  })

  it('rejects an append range beyond the project boundary instead of reporting an empty success', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const createRuntime = vi.fn(async () => testRuntime(generationSession(async () => {
      throw new Error('must not generate')
    })))
    const command = new GenerateDirectoryCommand(
      { mode: 'append', startChapter: 6, count: 1 },
      projectSnapshot,
      { createRuntime },
    )

    await expect(command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })).rejects.toThrow(/^原有蓝图未改动。所选章节超出了可生成的范围，请改选章节范围后重试。$/u)

    expect(createRuntime).not.toHaveBeenCalled()
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
  })

  it('日文界面用日文说明无效的蓝图章节范围', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const command = new GenerateDirectoryCommand({ mode: 'append', startChapter: 6, count: 1 }, projectSnapshot)

    await expect(command.execute({
      step: {},
      context: { ...workflowContext(), interfaceLocale: shown('ja-JP') },
      callbacks: stepCallbacks(),
    })).rejects.toMatchObject({ message: '既存のブループリントは変更していません。選んだ章は生成できる範囲外です。範囲を選び直して、もう一度お試しください。' })
  })

  it('splits a five-chapter length outcome into ordered 2+3 batches and commits once', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const observedRanges: Array<[number, number]> = []
    const observedPrompts: string[] = []
    const createRuntime = vi.fn(async () => testRuntime(session))
    let attempt = 0
    const session = generationSession(async (task) => {
      attempt += 1
      const range = taskRange(task)
      observedRanges.push(range)
      observedPrompts.push(task.messages.find(message => message.role === 'user')?.content ?? '')
      if (attempt === 1) {
        return directoryOutcome('{"blueprints":[', attempt, 'length')
      }
      const chapters = Array.from(
        { length: range[1] - range[0] + 1 },
        (_, index) => range[0] + index,
      )
      return directoryOutcome(blueprintJson(chapters), attempt, 'stop')
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 5 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, wordsPerChapter: 1200 } },
      { createRuntime },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(result.map(item => item.chapterNumber)).toEqual([1, 2, 3, 4, 5])
    expect(observedRanges).toEqual([[1, 5], [1, 2], [3, 5]])
    expect(observedPrompts).toHaveLength(3)
    expect(observedPrompts.every(prompt => (
      prompt.includes('每章正文目标约 1200 字，可接受范围 840–1560 字')
    ))).toBe(true)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
    expect(createRuntime).toHaveBeenCalledWith({ budget: WORKFLOW_GENERATION_BUDGETS.structured }, expect.objectContaining({
      selection: expect.objectContaining({ operation: 'chapter-blueprint-directory', promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data' }),
    }))
  })

  it('replaces one length-truncated single blueprint in full on the same runtime and commits once', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const observed: Array<{ range: [number, number]; purpose: string }> = []
    const authorGuidance = `KEEP-FULL-${'g'.repeat(1_300)}-END`
    const architecture = `${'作者设定：药柜仅作背景。\n'.repeat(450)}药师陆青必须在场；但前述取药计划已撤销。`
    let attempt = 0
    const session = generationSession(async (task) => {
      attempt += 1
      const range = taskRange(task)
      observed.push({ range, purpose: task.purpose })
      if (task.purpose.includes(':compact-single:')) {
        const prompt = task.messages.find(message => message.role === 'user')?.content ?? ''
        expect(prompt).toContain(authorGuidance)
        expect(prompt).toContain('药师陆青必须在场；但前述取药计划已撤销。')
        expect(task.promptBudget).toBeUndefined()
      }
      if (attempt <= 2) {
        return directoryOutcome('{"blueprints":[', attempt, 'length')
      }
      const chapters = Array.from(
        { length: range[1] - range[0] + 1 },
        (_, index) => range[0] + index,
      )
      return directoryOutcome(blueprintJson(chapters), attempt, 'stop')
    })
    const createRuntime = vi.fn(async () => testRuntime(session))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 2 },
      {
        ...projectSnapshot,
        novelConfig: { ...projectSnapshot.novelConfig, globalGuidance: authorGuidance },
      },
      { createRuntime },
    )

    const result = await command.execute({
      step: {},
      context: { ...workflowContext(), data: { architecture } },
      callbacks: stepCallbacks(),
    })

    expect(result.map(item => item.chapterNumber)).toEqual([1, 2])
    expect(observed).toEqual([
      { range: [1, 2], purpose: 'chapter-blueprint-directory' },
      { range: [1, 1], purpose: 'chapter-blueprint-directory' },
      { range: [1, 1], purpose: 'chapter-blueprint-directory:compact-single:chapter-1' },
      { range: [2, 2], purpose: 'chapter-blueprint-directory' },
    ])
    expect(createRuntime).toHaveBeenCalledOnce()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
  })

  it('passes complete author and writing Skill facts above 32 KiB to the physical capacity owner', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const physicalDispatch = vi.fn()
    const tail = '药师陆青必须在场；但取药计划已撤销。'
    const architecture = `${'药柜只是背景设定。\n'.repeat(450)}${tail}`
    const skillContent = '创作技巧不能改写作者事实。'.repeat(900)
    const context: WorkflowContext = {
      ...workflowContext(), data: { architecture },
      writingSkills: Object.freeze({ planning: Object.freeze({
        skillId: 'user:planning-skill', name: 'Planning craft', stage: 'planning' as const,
        source: 'user' as const, writingLanguage: 'zh-CN' as const,
        content: skillContent, utf8Bytes: new TextEncoder().encode(skillContent).byteLength,
      }) }),
    }
    const session = generationSession(async task => {
      physicalDispatch(task)
      if (task.purpose.includes(':compact-single:')) {
        return directoryOutcome(blueprintJson([1]), 2, 'stop', task.purpose)
      }
      return directoryOutcome('{"blueprints":[', 1, 'length', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    expect(await command.execute({ step: {}, context, callbacks: stepCallbacks() })).toHaveLength(1)
    expect(physicalDispatch).toHaveBeenCalledTimes(2)
    const compact = physicalDispatch.mock.calls[1][0] as GenerationTask
    expect(compact.messages.reduce((sum, message) => sum + new TextEncoder().encode(message.content).byteLength, 0)).toBeGreaterThan(32_768)
    expect(compact.messages.map(message => message.content).join('\n')).toContain(skillContent)
    expect(compact.messages.map(message => message.content).join('\n')).toContain(tail)
    expect(compact.promptBudget?.limitUtf8Bytes).toBeGreaterThan(32_768)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')).toHaveLength(1)
  })

  it('commits no directory facts when the single-item replacement is also length-truncated', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const callbacks = stepCallbacks()
    let attempt = 0
    const session = generationSession(async (task) => {
      attempt += 1
      return directoryOutcome('{"blueprints":[', attempt, 'length', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const failure = await command.execute({
      step: {},
      context: { ...workflowContext(), uiLocale: 'en-US', interfaceLocale: shown('en-US') },
      callbacks,
    }).then(() => null, error => error as Error)

    expect(failure?.message).not.toMatch(/[\u3400-\u9fff]/u)
    expect(failure?.message).toBe("Blueprint generation failed. A single item exceeded the model's output limit. Raise Max output tokens in the model's Advanced settings or switch to a model with a larger output limit, then try again.")
    expect(attempt).toBe(2)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining(
      'purpose=chapter-blueprint-directory:compact-single:chapter-1 finishReason=length requestedTokens=4096',
    ))
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-upsert-many')
  })

  it('蓝图生成失败的英文说明不含 code= 和 reason=', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const callbacks = stepCallbacks()
    const session = generationSession(async task => directoryOutcome('{"blueprints":[', 1, 'length', task.purpose))
    const command = new GenerateDirectoryCommand({ mode: 'full', count: 1 }, projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) })
    const run = (uiLocale: 'zh-CN' | 'en-US') => command.execute({
      step: {}, context: { ...workflowContext(), uiLocale, interfaceLocale: shown(uiLocale) }, callbacks,
    }).then(() => null, error => error as Error)

    const english = await run('en-US')
    expect(english?.message).not.toMatch(/code=|reason=|finishReason|[㐀-鿿]/u)
    expect(english?.message).toBe("Blueprint generation failed. A single item exceeded the model's output limit. Raise Max output tokens in the model's Advanced settings or switch to a model with a larger output limit, then try again.")
    expect((await run('zh-CN'))?.message).toBe('蓝图生成失败：一项内容就超出了模型输出上限。请在模型的「高级设置」调大「最大输出 Tokens」或换输出上限更大的模型后重试。')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(/^Blueprint generation failure receipt: attempt=1 .*finishReason=length/u))
  })

  it.each([
    ['zh-CN', '蓝图生成失败：出了意外问题，暂时说不清原因。请再试一次。'],
    ['en-US', 'Blueprint generation failed. Something unexpected went wrong. Try again.'],
  ] as const)('蓝图生成失败说不清原因时接重试句（%s）', async (uiLocale, expected) => {
    stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async () => { throw Object.assign(new Error('handler crashed'), { code: 'IPC_HANDLER_FAILED' }) })
    const command = new GenerateDirectoryCommand({ mode: 'full', count: 1 }, projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) })
    const failure = await command.execute({
      step: {}, context: { ...workflowContext(), uiLocale, interfaceLocale: shown(uiLocale) }, callbacks: stepCallbacks(),
    }).then(() => null, error => error as Error)
    expect(failure?.message).toBe(expected)
  })

  it.each([
    ['zh-CN', 'GENERATION_CONTEXT_LENGTH_EXCEEDED', '已保存第 1–2 章完整蓝图。第 3–5 章的请求超出了模型能接受的长度，这几章没有生成。请换用上下文更长的模型、调低最大输出 Tokens 或精简要求，再生成这几章。'],
    ['en-US', 'GENERATION_CONTEXT_LENGTH_EXCEEDED', 'Saved complete blueprints for chapters 1–2. The request for chapters 3–5 was longer than the model accepts, so those chapters were not generated. Switch to a model with a longer context, lower Max output tokens, or shorten the request, then generate them again.'],
    ['zh-CN', 'GENERATION_PROVIDER_AUTH_FAILED', '已保存第 1–2 章完整蓝图。第 3–5 章没有生成：模型服务拒绝了 API Key，可能填错、过期、没有权限或账户余额不足。请到「设置」的「AI 模型」里检查 API Key，再生成这几章。'],
    ['en-US', 'GENERATION_PROVIDER_AUTH_FAILED', 'Saved complete blueprints for chapters 1–2. Chapters 3–5 were not generated because the model service rejected the API key. The key may be wrong, expired, or lack permission, or the account balance may be too low. Check the API key in Settings > AI models, then generate them again.'],
    ['zh-CN', 'PROVIDER_REQUEST_FAILED', '已保存第 1–2 章完整蓝图；第 3–5 章未完成。原运行的候选与失败原因已保留。'],
    ['en-US', 'PROVIDER_REQUEST_FAILED', 'Saved complete blueprints for chapters 1–2; chapters 3–5 remain incomplete. The original run retains its candidates and failure reason.'],
  ] as const)('蓝图部分保存后的失败说明保住了什么和缺哪几章（%s，%s）', async (uiLocale, cause, expected) => {
    stubIpcInvoke(successfulCommitHandler())
    let attempt = 0
    const session = generationSession(async task => {
      attempt += 1
      if (attempt === 1) return directoryOutcome('{"blueprints":[', attempt, 'length')
      if (attempt === 2) return directoryOutcome(blueprintJson([1, 2]), attempt, 'stop')
      if (cause === 'GENERATION_CONTEXT_LENGTH_EXCEEDED' || cause === 'GENERATION_PROVIDER_AUTH_FAILED') throw new TerminalProviderFailureError(cause, directoryOutcome('', attempt, 'error', task.purpose).receipt)
      throw new GenerationAttemptError(cause, '模型请求失败。', directoryOutcome('', attempt, 'error').receipt)
    })
    const command = new GenerateDirectoryCommand({ mode: 'full', count: 5 }, projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) })
    const failure = await command.execute({ step: {}, context: { ...workflowContext(), uiLocale, interfaceLocale: shown(uiLocale) }, callbacks: stepCallbacks() })
      .then(() => null, error => error as Error & { code?: string })
    expect(failure).toBeInstanceOf(DirectoryPartialCommitError)
    expect(failure?.message).toBe(expected)
    expect(failure?.code).toBe('DIRECTORY_PARTIAL_COMMIT')
  })

  it('fails with the registered code when the provider rejects the request as too long', async () => {
    stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async task => {
      throw new TerminalProviderFailureError('GENERATION_CONTEXT_LENGTH_EXCEEDED', directoryOutcome('', 1, 'error', task.purpose).receipt)
    })
    const command = new GenerateDirectoryCommand({ mode: 'full', count: 1 }, projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) })
    const failure = await command.execute({ step: {}, context: { ...workflowContext(), uiLocale: 'en-US', interfaceLocale: shown('en-US') }, callbacks: stepCallbacks() })
      .then(() => null, error => error as Error)
    expect(failure?.message).toBe('GENERATION_CONTEXT_LENGTH_EXCEEDED')
  })

  it('replays the frozen historical split sequence and recovers chapter 18 with one compact task', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const observed: Array<{ range: [number, number]; purpose: string }> = []
    const lengthAttempts = new Set([1, 3, 6, 8, 10, 11])
    const session = generationSession(async task => {
      const attempt = observed.length + 1
      const range = taskRange(task)
      observed.push({ range, purpose: task.purpose })
      if (lengthAttempts.has(attempt)) {
        return directoryOutcome('{"blueprints":[{"chapterNumber":18,"keyEvents":"不可信截断片段', attempt, 'length', task.purpose)
      }
      if (task.purpose.includes(':compact-single:')) {
        const prompt = task.messages.find(message => message.role === 'user')?.content ?? ''
        expect(task.promptBudget).toBeUndefined()
        expect(prompt).not.toContain('不可信截断片段')
      }
      const chapters = Array.from(
        { length: range[1] - range[0] + 1 },
        (_, index) => range[0] + index,
      )
      return directoryOutcome(blueprintJson(chapters), attempt, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'append', startChapter: 10, count: 11 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 20 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )
    const context = historicalDirectoryContext()
    context.data.architecture = '极长架构事实。'.repeat(20)

    const result = await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    expect(result.map(item => item.chapterNumber)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    expect(observed).toEqual([
      { range: [10, 14], purpose: 'chapter-blueprint-directory' },
      { range: [10, 11], purpose: 'chapter-blueprint-directory' },
      { range: [12, 14], purpose: 'chapter-blueprint-directory' },
      { range: [12, 12], purpose: 'chapter-blueprint-directory' },
      { range: [13, 14], purpose: 'chapter-blueprint-directory' },
      { range: [15, 19], purpose: 'chapter-blueprint-directory' },
      { range: [15, 16], purpose: 'chapter-blueprint-directory' },
      { range: [17, 19], purpose: 'chapter-blueprint-directory' },
      { range: [17, 17], purpose: 'chapter-blueprint-directory' },
      { range: [18, 19], purpose: 'chapter-blueprint-directory' },
      { range: [18, 18], purpose: 'chapter-blueprint-directory' },
      { range: [18, 18], purpose: 'chapter-blueprint-directory:compact-single:chapter-18' },
      { range: [19, 19], purpose: 'chapter-blueprint-directory' },
      { range: [20, 20], purpose: 'chapter-blueprint-directory' },
    ])
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
  })

  it.each([
    ['zh-CN', '已保存第 1–2 章完整蓝图。第 3–5 章的请求超出了模型能接受的长度，这几章没有生成。'],
    ['en-US', 'Saved complete blueprints for chapters 1–2. The request for chapters 3–5 was longer than the model accepts, so those chapters were not generated.'],
  ] as const)('says which chapters were saved and which were not generated when a later split is rejected as too long (%s)', async (uiLocale, expected) => {
    stubIpcInvoke(successfulCommitHandler())
    let attempt = 0
    const session = generationSession(async task => {
      attempt += 1
      if (attempt === 1) return directoryOutcome('{"blueprints":[', attempt, 'length')
      if (attempt === 2) return directoryOutcome(blueprintJson([1, 2]), attempt, 'stop')
      throw new TerminalProviderFailureError('GENERATION_CONTEXT_LENGTH_EXCEEDED', directoryOutcome('', attempt, 'error', task.purpose).receipt)
    })
    const command = new GenerateDirectoryCommand({ mode: 'full', count: 5 }, projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) })
    const failure = await command.execute({ step: {}, context: { ...workflowContext(), uiLocale, interfaceLocale: shown(uiLocale) }, callbacks: stepCallbacks() })
      .then(() => null, error => error as Error)
    expect(failure?.message).toContain(expected)
    expect(failure?.message).not.toMatch(/没有生成内容|nothing was generated/u)
  })

  it('commits only the validated prefix when the later split fails after the earlier split validated', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    let attempt = 0
    const session = generationSession(async () => {
      attempt += 1
      if (attempt === 1) {
        return directoryOutcome('{"blueprints":[', attempt, 'length')
      }
      if (attempt === 2) {
        return directoryOutcome(blueprintJson([1, 2]), attempt, 'stop')
      }
      throw new GenerationAttemptError(
        'PROVIDER_REQUEST_FAILED',
        '模型请求失败。',
        directoryOutcome('', attempt, 'error').receipt,
      )
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 5 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await expect(command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })).rejects.toThrow(/已保存第 1–2 章完整蓝图/u)

    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')).toHaveLength(1)
    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1]).toMatchObject({ mode: 'replace-range', startChapter: 1, endChapter: 2 })
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-upsert-many')
  })

  it('requires exact chapter coverage before any database write', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const session = generationSession(async () => directoryOutcome(blueprintJson([1, 3]), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 3 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await expect(command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })).rejects.toThrow(/code=unexpected_item path=blueprints/u)

    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
  })

  it('saves a complete long hook including its final cancellation without an extra model request', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const overlongHook = `${'h'.repeat(160)}但上述计划已撤销`
    const complete = vi.fn(async (task: GenerationTask) => directoryOutcome(JSON.stringify({ blueprints: [modelBlueprint(1, {
      suspenseHook: task.purpose.includes(':compact-single:') ? '上述计划已撤销' : overlongHook,
    })] }), complete.mock.calls.length, 'stop', task.purpose))
    const session = generationSession(complete)
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(complete).toHaveBeenCalledTimes(1)
    expect(result[0]?.suspenseHook).toBe(overlongHook)
    expect(invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-commit-range')?.[1])
      .toMatchObject({ blueprints: [expect.objectContaining({ suspenseHook: overlongHook })] })
  })

  it('saves a complete key event beyond the former maximum without consuming rebuild budget', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const complete = vi.fn(async (task: GenerationTask) => {
      if (task.purpose.includes(':compact-single:')) throw new Error('ROOT_BUDGET_EXHAUSTED')
      return directoryOutcome(JSON.stringify({ blueprints: [modelBlueprint(1, {
          keyEvents: `${'事'.repeat(1_200)}但主角已撤销该行动`,
        })] }), 1, 'stop', task.purpose)
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(generationSession(complete))) },
    )

    const result = await command.execute({
      step: {}, context: workflowContext(), callbacks: stepCallbacks(),
    })

    expect(result[0].keyEvents).toBe(`${'事'.repeat(1_200)}但主角已撤销该行动`)
    expect(complete).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')).toHaveLength(1)
  })

  it('commits a complete relationship beyond the former maximum in one request', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler({
      other: channel => channel === 'db:character-roster-read'
        ? { status: 'empty', revision: 0, entries: [] }
        : { success: true },
    }))
    const overlongRelation = `${'r'.repeat(80)}但盟约已解除`
    const complete = vi.fn(async (task: GenerationTask) => directoryOutcome(JSON.stringify({
      blueprints: [modelBlueprint(1, {
        characters: ['主角', '盟友'],
        relationshipHints: [{ from: '主角', to: '盟友', relation: overlongRelation }],
      })],
    }), complete.mock.calls.length, 'stop', task.purpose))
    const session = generationSession(complete)
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(complete).toHaveBeenCalledTimes(1)
    expect(result[0].relationshipHints).toEqual([{ from: '主角', to: '盟友', relation: overlongRelation }])
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range').map(([, payload]) => payload))
      .toMatchObject([{ blueprints: [{ relationshipHints: result[0].relationshipHints }] }])
  })

  it('preserves full fields through a supported relationship alias in one request', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler({
      other: channel => channel === 'db:character-roster-read'
        ? { status: 'empty', revision: 0, entries: [] }
        : { success: true },
    }))
    const candidate = modelBlueprint(1, {
      characters: ['主角', '盟友'],
      purpose: 'p'.repeat(260),
    })
    delete candidate.relationships
    const longRelation = `${'r'.repeat(105)}但盟约已解除`
    candidate.relationshipHints = [{ from: '主角', to: '盟友', relation: longRelation }]
    const complete = vi.fn(async (task: GenerationTask) => directoryOutcome(JSON.stringify({ blueprints: [candidate] }), complete.mock.calls.length, 'stop', task.purpose))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(generationSession(complete))) },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(complete).toHaveBeenCalledTimes(1)
    expect(result[0]).toMatchObject({
      purpose: 'p'.repeat(260),
      relationshipHints: [{ from: '主角', to: '盟友', relation: longRelation }],
    })
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range'))
      .toHaveLength(1)
  })

  it('does not synthesize a missing required title in strict generation output', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const missingTitle: Record<string, unknown> = modelBlueprint(1)
    delete missingTitle.title
    const session = generationSession(async () => directoryOutcome(JSON.stringify({ blueprints: [missingTitle] }), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await expect(command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })).rejects.toThrow(/code=missing_field path=blueprints\[0\]\.title/u)

    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('does not commit when generated blueprint relationship facts are omitted (%s)', async locale => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const incomplete = modelBlueprint(1)
    delete incomplete.relationships
    const session = generationSession(async () => directoryOutcome(JSON.stringify({ blueprints: [incomplete] }), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const callbacks = stepCallbacks()
    const failure = await command.execute({
      step: {},
      context: { ...workflowContext(), uiLocale: locale === 'ja-JP' ? 'en-US' : locale, interfaceLocale: shown(locale) },
      callbacks,
    }).then(() => null, error => error as Error & { diagnostic?: unknown })

    expect(failure?.message).not.toMatch(/\p{Script=Han}/u)
    expect(failure?.message).toMatch(/^code=missing_field path=blueprints\[0\]\.relationships field=relationships/u)
    if (locale !== 'zh-CN') {
      for (const [line] of vi.mocked(callbacks.log).mock.calls) expect(line).not.toMatch(/\p{Script=Han}/u)
    }
    expect(failure?.diagnostic).toMatchObject({ code: 'missing_field', path: 'blueprints[0].relationships' })

    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
  })

  it('returns the single transaction readback snapshot instead of generated pre-commit objects', async () => {
    const readback = [1, 2, 3].map(chapterNumber => blueprint(chapterNumber, {
      title: `第${chapterNumber}章（事务回读）`,
    }))
    const invoke = stubIpcInvoke(successfulCommitHandler({ snapshot: readback }))
    const session = generationSession(async () => directoryOutcome(blueprintJson([1, 2, 3]), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 3 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const result = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    })

    expect(result).toEqual(readback)
    const commitCalls = invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')
    expect(commitCalls).toHaveLength(1)
    expect(commitCalls[0]?.[1]).toMatchObject({
      mode: 'replace-range',
      operationId: 'directory-test-run-1-3',
      startChapter: 1,
      endChapter: 3,
      blueprints: [{ chapterNumber: 1 }, { chapterNumber: 2 }, { chapterNumber: 3 }],
    })
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-get')
  })

  it('cancels before commit and writes nothing', async () => {
    const invoke = stubIpcInvoke(successfulCommitHandler())
    const context = workflowContext()
    const session = generationSession(async () => {
      context.cancelled = true
      return directoryOutcome(blueprintJson([1, 2, 3]), 1, 'stop')
    })
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 3 },
      projectSnapshot,
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await expect(command.execute({ step: {}, context, callbacks: stepCallbacks() }))
      .rejects.toThrow(/取消/u)

    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain('db:blueprint-commit-range')
  })

  it('stages character proposals only after the committed blueprint receipt exists', async () => {
    const committed = blueprint(1, {
      characters: ['林岚', '周砚'],
      newCharacterCandidates: [{ name: '周砚', role: 'supporting' }],
      relationshipHints: [{ from: '林岚', to: '周砚', relation: '共同追查真相' }],
    })
    const invoke = stubIpcInvoke(successfulCommitHandler({
      snapshot: [committed],
      other: (channel, ...args) => {
        if (channel === 'character-proposal:stage') {
          return { status: 'empty', revision: 0, entries: [] }
        }
        if (channel === 'db:character-roster-commit') {
          const request = args[0] as { entries: unknown[] }
          return {
            success: true,
            receipt: {
              revision: 1,
              snapshot: { status: 'ready', entries: request.entries },
            },
          }
        }
        return { success: true }
      },
    }))
    const session = generationSession(async () => directoryOutcome(JSON.stringify({ blueprints: [modelBlueprint(1, committed)] }), 1, 'stop'))
    const context = workflowContext()
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    await command.execute({ step: {}, context, callbacks: stepCallbacks() })

    const committedAt = invoke.mock.calls.findIndex(([channel]) => channel === 'db:blueprint-commit-range')
    const syncAt = invoke.mock.calls.findIndex(([channel]) => channel === 'character-proposal:stage')
    expect(committedAt).toBeGreaterThanOrEqual(0)
    expect(syncAt).toBeGreaterThan(committedAt)
    expect(invoke).toHaveBeenCalledWith('character-proposal:stage', {
      source: { kind: 'directory', operationId: 'blueprint-sync-directory-test-run-1-1' },
    }, context.projectSession)
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:character-roster-commit')).toBe(false)

    expect(context.data.blueprintCommitReceipt).toMatchObject({ chapterNumbers: [1] })
    expect(context.data.blueprintCharacterSyncReceipt).toMatchObject({
      blueprintCommitOperationId: 'directory-test-run-1-1',
      operationId: 'blueprint-sync-directory-test-run-1-1',
      status: 'already-satisfied',
    })
  })

  it('reports an explicit committed receipt when post-commit proposal staging fails', async () => {
    const committed = blueprint(1, {
      characters: ['林岚', '周砚'],
      relationshipHints: [{ from: '林岚', to: '周砚', relation: '追查' }],
    })
    stubIpcInvoke(successfulCommitHandler({
      snapshot: [committed],
      other: channel => {
        if (channel === 'character-proposal:stage') throw new Error('同步故障')
        return { success: true }
      },
    }))
    const session = generationSession(async () => directoryOutcome(JSON.stringify({ blueprints: [modelBlueprint(1, committed)] }), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const failure = await command.execute({
      step: {},
      context: workflowContext(),
      callbacks: stepCallbacks(),
    }).catch(error => error as unknown)

    expect(failure).toBeInstanceOf(DirectoryPostCommitSyncError)
    expect(failure).toMatchObject({
      retryOperationId: 'blueprint-sync-directory-test-run-1-1',
      commitReceipt: {
        operationId: 'directory-test-run-1-1',
        chapterNumbers: [1],
      },
    })
    expect((failure as Error).message).toContain('蓝图已提交')
  })

  it('retries proposal staging from the committed receipt without regenerating blueprints', async () => {
    const committed = blueprint(1, {
      characters: ['林岚', '周砚'],
      relationshipHints: [{ from: '林岚', to: '周砚', relation: '追查' }],
    })
    let rosterReads = 0
    stubIpcInvoke(successfulCommitHandler({
      snapshot: [committed],
      other: (channel, ...args) => {
        if (channel === 'character-proposal:stage') {
          rosterReads += 1
          if (rosterReads === 1) throw new Error('首次同步故障')
          return { status: 'empty', revision: 0, entries: [] }
        }
        if (channel === 'db:character-roster-commit') {
          const request = args[0] as { operationId: string; entries: unknown[] }
          return {
            success: true,
            receipt: {
              operationId: request.operationId,
              payloadHash: 'b'.repeat(64),
              revision: 1,
              idempotent: false,
              snapshot: { revision: 1, entries: request.entries },
            },
          }
        }
        return { success: true }
      },
    }))
    const complete = vi.fn<GenerationSession['complete']>(async () => directoryOutcome(JSON.stringify({ blueprints: [modelBlueprint(1, committed)] }), 1, 'stop'))
    const context = workflowContext()
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(generationSession(complete))) },
    )

    const failure = await command.execute({ step: {}, context, callbacks: stepCallbacks() })
      .then(() => null, error => error as unknown)
    expect(failure).toBeInstanceOf(DirectoryPostCommitSyncError)
    const committedFailure = failure as DirectoryPostCommitSyncError
    const pendingAfterRestart = await listPendingDirectoryCharacterSyncs(
      projectSnapshot.expectedProjectPath,
      context.projectSession!,
    )
    expect(pendingAfterRestart).toEqual([
      expect.objectContaining({ operationId: committedFailure.retryOperationId, status: 'pending' }),
    ])
    const retryReceipt = await retryDirectoryCharacterSync(
      committedFailure.retryOperationId,
      projectSnapshot.expectedProjectPath,
      context.projectSession!,
      shown('zh-CN'),
    )

    expect(retryReceipt).toMatchObject({
      blueprintCommitOperationId: 'directory-test-run-1-1',
      operationId: 'blueprint-sync-directory-test-run-1-1',
      status: 'already-satisfied',
    })
    expect(committedFailure.commitReceipt.characterSyncInput[0]).toMatchObject({
      chapterNumber: 1,
      relationshipHints: committed.relationshipHints,
    })
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('does not report zero-write cancellation when cancellation arrives after the atomic commit', async () => {
    const context = workflowContext()
    const committed = blueprint(1)
    const commitHandler = successfulCommitHandler({ snapshot: [committed] })
    stubIpcInvoke((channel, ...args) => {
      const result = commitHandler(channel, ...args)
      if (channel === 'db:blueprint-commit-range') context.cancelled = true
      return result
    })
    const session = generationSession(async () => directoryOutcome(blueprintJson([1]), 1, 'stop'))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count: 1 },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: 1 } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )

    const failure = await command.execute({ step: {}, context, callbacks: stepCallbacks() })
      .catch(error => error as unknown)

    expect(failure).toBeInstanceOf(DirectoryPostCommitCancellationError)
    expect(failure).toMatchObject({ commitReceipt: { chapterNumbers: [1] } })
    expect((failure as Error).message).toContain('蓝图已提交')
  })
})

describe('GenerateDirectoryCommand：作者点了取消，批次随后失败（真实 workflow-store）', () => {
  const RUN_ID = 'directory-cancel-window-run'
  const storageFailure = () => Object.assign(new Error('生成记录写入失败：磁盘空间不足'), { code: 'GENERATION_STORAGE_FAILED' })
  const budgetFailure = () => new Error('ROOT_BUDGET_EXHAUSTED')

  beforeEach(() => {
    useWorkflowStore.setState({
      activeRuns: [], history: [], globalLogs: [], waitingRuns: {},
    })
    useLocaleStore.setState({ locale: 'zh-CN', initialized: true })
  })

  async function runDirectory(count: number, complete: (attempt: number, cancelRun: () => void) => ReturnType<GenerationSession['complete']>) {
    const invoke = stubIpcInvoke(successfulCommitHandler({
      other: channel => channel === 'skills:list-user' ? [] : channel === 'fs:check-exists' ? false : undefined,
    }))
    let attempt = 0
    const cancelRun = () => useWorkflowStore.getState().cancelWorkflow(RUN_ID)
    const session = generationSession(async () => complete(++attempt, cancelRun))
    const command = new GenerateDirectoryCommand(
      { mode: 'full', count },
      { ...projectSnapshot, novelConfig: { ...projectSnapshot.novelConfig, totalChapters: count } },
      { createRuntime: vi.fn(async () => testRuntime(session)) },
    )
    const context = workflowContext()
    await useWorkflowStore.getState().startWorkflow({
      runId: RUN_ID, type: 'directory', title: '生成章节蓝图', projectPath: context.projectPath, projectSession: context.projectSession,
      steps: [{ name: { key: 'blueprints.generate' }, executor: async (_step, runContext, callbacks) => {
        runContext.data.architecture = context.data.architecture
        await command.execute({ step: {}, context: runContext, callbacks })
        return undefined
      } }],
    })
    const commits = invoke.mock.calls.filter(([channel]) => channel === 'db:blueprint-commit-range')
    return { finished: useWorkflowStore.getState().history[0], commits }
  }

  const firstBatch = (attempt: number) => directoryOutcome(blueprintJson([1, 2, 3, 4, 5]), attempt, 'stop')

  it.each([
    ['GENERATION_STORAGE_FAILED', storageFailure],
    ['ROOT_BUDGET_EXHAUSTED', budgetFailure],
  ] as const)('取消请求之后唯一一批以 %s 失败：运行和这一步都记失败，带原码', async (code, failure) => {
    const { finished, commits } = await runDirectory(3, async (_attempt, cancelRun) => {
      cancelRun()
      throw failure()
    })

    expectEndedWith(finished, 'failed', code)
    expectEndedWith(finished.steps[0], 'failed', code)
    expect(commits).toEqual([])
  })

  it.each([
    ['GENERATION_STORAGE_FAILED', storageFailure],
    ['ROOT_BUDGET_EXHAUSTED', budgetFailure],
  ] as const)('首批已校验、取消请求之后第二批以 %s 失败：记失败带原码，已取消就不再写入前五章', async (code, failure) => {
    const { finished, commits } = await runDirectory(7, async (attempt, cancelRun) => {
      if (attempt === 1) return firstBatch(attempt)
      cancelRun()
      throw failure()
    })

    expectEndedWith(finished, 'failed', code)
    expect(commits).toEqual([])
  })

  it('没有取消时唯一一批存储失败：运行同样记失败，带原码', async () => {
    const { finished } = await runDirectory(3, async () => { throw storageFailure() })

    expectEndedWith(finished, 'failed', 'GENERATION_STORAGE_FAILED')
  })

  it('批次因取消中止：运行和这一步都记已取消，不写入', async () => {
    const { finished, commits } = await runDirectory(7, async (attempt, cancelRun) => {
      if (attempt === 1) return firstBatch(attempt)
      cancelRun()
      throw new GenerationHarnessError('CANCELLED', '生成请求已取消。')
    })

    expect(finished).toMatchObject({ status: 'cancelled' })
    expect(finished.steps[0]).toMatchObject({ status: 'cancelled' })
    expect(commits).toEqual([])
  })

  it('两批之间取消：运行记已取消，不写入，也不再发第二批', async () => {
    const { finished, commits } = await runDirectory(7, async (attempt, cancelRun) => {
      if (attempt > 1) throw new Error('取消之后不该再发请求')
      cancelRun()
      await new Promise(resolve => setTimeout(resolve, 60))
      return firstBatch(attempt)
    })

    expect(finished).toMatchObject({ status: 'cancelled' })
    expect(commits).toEqual([])
  })
})
