import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProjectData } from '../../../shared/ipc-channels'
import type { BlueprintData } from '../../../../electron/repositories/blueprint-repository'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { blueprintWritePrefill, chapterWriteFormFromPrefill } from '../../chapter-write-launch'
import { getAutoNextChapterPrefill } from '../../auto-next-chapter'
import { createChapterInfoFromDialogInput } from '../chapter-creation-parameters'
import { launchCreativeWorkflow } from '../creative-workflow-launcher'
import type { ChapterInfo } from '../chapter-workflow'

const created = vi.hoisted(() => [] as unknown[])
vi.mock('../../workflow-guards', async importOriginal => ({ ...await importOriginal<object>(), guardChapterWriting: async () => ({ ok: true }) }))
vi.mock('../chapter-workflow', async importOriginal => ({
  ...await importOriginal<object>(),
  createChapterWorkflow: (info: unknown, projectSession: unknown) => {
    created.push(info)
    return { type: 'chapter_creation', title: 'Chapter', projectPath: 'C:/NovelA', projectSession, steps: [] }
  },
}))

const session = { projectId: 'NovelA', leaseId: 'lease-NovelA', projectPath: 'C:/NovelA' }
const filled = { startState: '林舟刚逃出地牢', endState: '两人在渡口会合', mustAvoid: '不要揭示苏晚的身份', povCharacter: '苏晚' }
const emptied = { startState: '', endState: '  ', mustAvoid: '', povCharacter: '' }
const stored = (bridge: typeof filled | typeof emptied): BlueprintData => ({
  chapterNumber: 2, title: '渡口', role: '发展', purpose: '会合', keyEvents: '找到船票', characters: ['林舟', '苏晚'],
  suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '', ...bridge,
})
const fromPrefill = (prefill: ReturnType<typeof blueprintWritePrefill>): ChapterInfo => {
  const form = chapterWriteFormFromPrefill({ ...prefill, chapterNumber: 2 }, 2000)
  return createChapterInfoFromDialogInput({ ...form, projectPath: session.projectPath, knowledgeQueryHint: form.knowledgeHint, defaultWordsTarget: 2000 })
}

beforeEach(() => {
  created.length = 0
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId,
    novelConfig: { wordsPerChapter: 2000 } } as ProjectData })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: definition => {
    useWorkflowStore.setState({ activeRuns: [{ id: definition.runId, status: 'running', projectPath: definition.projectPath } as never] })
    return new Promise(() => {})
  } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
})

const entries: Array<[string, (blueprint: BlueprintData) => Promise<ChapterInfo>]> = [
  ['蓝图页与单章页的写作按钮', async blueprint => fromPrefill(blueprintWritePrefill(blueprint))],
  ['定稿后自动打开下一章', async blueprint => fromPrefill(getAutoNextChapterPrefill(true, 1, blueprint, false)!)],
  ['编辑器与对话发起的写章', async blueprint => {
    vi.stubGlobal('window', { aiNovelAPI: { on: () => () => {}, invoke: async (channel: string) => {
      if (channel === 'db:blueprint-get') return blueprint
      throw new Error(`unexpected ${channel}`)
    } } })
    await launchCreativeWorkflow({ workflow: 'generate_draft', chapterNumber: 2 }, session)
    return created.at(-1) as ChapterInfo
  }],
]

it.each(entries)('%s：填了的衔接字段原样带进写章', async (_name, write) => {
  expect(await write(stored(filled))).toMatchObject(filled)
})

it.each(entries)('%s：没填的衔接字段不出现在写章信息里', async (_name, write) => {
  const info = await write(stored(emptied))
  for (const key of Object.keys(emptied)) expect(info).not.toHaveProperty(key)
})
