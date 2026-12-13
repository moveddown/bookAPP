import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import PostProcessSteps from '../PostProcessSteps'
import { SESSION, chapterProject, createChapterBackend } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalProject = useProjectStore.getState()
const originalLocale = useLocaleStore.getState()
let root: Root
let host: HTMLDivElement
let backend: ReturnType<typeof createChapterBackend>

const savedInChinese = { steps: [
  { stepKey: 'kb_import', label: '导入知识库', ok: true },
  { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
  { stepKey: 'style_analysis', label: '文风分析', ok: true },
] }

async function namesIn(interfaceLocale: 'en-US' | 'ja-JP') {
  useLocaleStore.setState({ interfaceLocale, locale: 'en-US' })
  await act(async () => root.render(
    <PostProcessSteps chapterNumber={3} publication={undefined} busy={false} onRetryStep={vi.fn()} onRetryFailed={vi.fn()} onRetryPublication={vi.fn()} />,
  ))
  await vi.waitFor(() => expect(host.querySelectorAll('.stage-ch-post-step b')).toHaveLength(3))
  return [...host.querySelectorAll('.stage-ch-post-step b')].map(node => node.textContent)
}

beforeEach(() => {
  backend = createChapterBackend()
  backend.install()
  backend.state.postProcess = savedInChinese
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useProjectStore.setState(originalProject, true)
  useLocaleStore.setState(originalLocale, true)
})

it('中文界面落库的定稿后处理步骤，英文界面按步骤键显示英文；旧版本留下的步骤照旧显示存下的原文', async () => {
  expect(await namesIn('en-US')).toEqual(['Import into knowledge base', 'Chapter plot notes', '文风分析'])
})

it('同一批步骤在日文界面显示日文，旧版本留下的步骤照旧显示原文', async () => {
  expect(await namesIn('ja-JP')).toEqual(['ナレッジベースに取り込む', '章のプロット要点', '文风分析'])
})

it('日文界面用日文说明旧版本的后处理步骤', async () => {
  await namesIn('ja-JP')
  expect(host.textContent).toContain('このステップは旧バージョンのもので、現在の定稿では実行されません。対応は不要です。')
  expect(host.textContent).not.toContain('This step is from an earlier version and is no longer part of finalization. Nothing to do here.')
})
