import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InterfaceLocale, Locale } from '../../../i18n/types'
import { knownAppErrorMessage } from '../../../i18n/app-errors'
import { shown } from '../../../i18n/__tests__/shown-locale'
import type { ProjectData } from '../../../shared/ipc-channels'
import { useProjectStore } from '../../../stores/project-store'

const { invokeWithProjectSession } = vi.hoisted(() => ({ invokeWithProjectSession: vi.fn() }))

vi.mock('../../ipc-client', () => ({ ipc: { invoke: vi.fn(), invokeWithProjectSession } }))

import { createPlanningMaterialWorkflow } from '../planning-material-workflow'

const projectSession = { projectId: 'project-1', leaseId: 'lease-1', projectPath: 'C:\\novels\\A' }

async function importFailure(locale: Locale, result: Record<string, unknown>, interfaceLocale: InterfaceLocale = locale): Promise<string> {
  invokeWithProjectSession.mockResolvedValue(result)
  const workflow = createPlanningMaterialWorkflow({ projectSession, materials: [{ fileName: '设定.md', text: '' }] }, locale)
  const step = workflow.steps[0] as { executor: (...args: unknown[]) => Promise<unknown> }
  const callbacks = { log: vi.fn(), setProgress: vi.fn() }
  const failure = await step.executor(step, { projectPath: projectSession.projectPath, uiLocale: locale, interfaceLocale: shown(interfaceLocale) }, callbacks).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(Error)
  return (failure as Error).message
}

describe('planning material import failures', () => {
  beforeEach(() => {
    invokeWithProjectSession.mockReset()
    useProjectStore.setState({ currentProject: { id: 'project-1', path: projectSession.projectPath, sessionLease: 'lease-1' } as ProjectData })
  })

  it('explains a registered main-process code in English', async () => {
    const message = await importFailure('en-US', { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' })
    expect(message).toContain('Could not import 设定.md')
    expect(message).toContain('The material is empty')
    expect(message.replace('设定.md', '')).not.toMatch(/[A-Z]{3,}_|\p{Script=Han}/u)
  })

  it('explains a registered main-process code in Chinese', async () => {
    const message = await importFailure('zh-CN', { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' })
    expect(message).toContain('资料内容是空的')
    expect(message).not.toMatch(/[A-Z]{3,}_/u)
  })

  it('日文界面看英文冻结的运行：概述和登记的原因都是日文', async () => {
    const message = await importFailure('en-US', { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }, 'ja-JP')
    expect(message).toContain('「设定.md」をインポートできませんでした。')
    expect(message).toContain(knownAppErrorMessage(shown('ja-JP'), 'KNOWLEDGE_BASE_TEXT_EMPTY')!)
  })

  it('prefers errorCode over error text written in the system language', async () => {
    const message = await importFailure('en-US', {
      success: false,
      errorCode: 'LEGACY_VECTOR_MIGRATION_BLOCKED',
      error: '旧版知识库数据需要先修复后才能继续。请修正项目中的 vectors.json，然后重试。',
    })
    expect(message).toContain('Legacy knowledge-base data must be repaired')
    expect(message.replace('设定.md', '')).not.toMatch(/\p{Script=Han}/u)
  })
})

it('旧向量迁移阻断时导入创作资料按界面语言说明', async () => {
  useProjectStore.setState({ currentProject: { id: 'project-1', path: projectSession.projectPath, sessionLease: 'lease-1' } as ProjectData })
  const blocked = { success: false, errorCode: 'LEGACY_VECTOR_MIGRATION_BLOCKED', error: '旧版知识库数据需要先修复后才能继续。请修正项目中的 vectors.json，然后重试。' }
  const reason = (locale: InterfaceLocale) => knownAppErrorMessage(shown(locale), 'LEGACY_VECTOR_MIGRATION_BLOCKED')!
  expect(await importFailure('zh-CN', blocked)).toBe(`无法导入 设定.md：${reason('zh-CN')}`)
  expect(await importFailure('en-US', blocked)).toBe(`Could not import 设定.md ${reason('en-US')}`)
  expect(await importFailure('en-US', blocked, 'ja-JP')).toBe(`「设定.md」をインポートできませんでした。${reason('ja-JP')}`)
})
