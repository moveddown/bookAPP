import { useEffect, useRef, type ReactNode } from 'react'
import { Check, CircleDashed, GitBranch, History, Library, Settings, Trash2, type LucideIcon } from 'lucide-react'
import { useLocaleStore } from '../../stores/locale-store'
import type { ResourcePage, WorkStage } from '../../stores/navigation/navigation-intents'
import { chapterLabel } from '../../shared/chapter-label'
import type { ChapterRow, StageLocation, StageProgress, StageStatus } from '../../stores/navigation/stage-progress'
import { ProgressRing } from './ProgressRing'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT, RESOURCE_NAMES, STAGE_NAMES } from './stage-text'
import { pluralEn } from '../../shared/plural-en'
import SpinePrompt from '../star-prompt/SpinePrompt'

import type { LocalizedText as Text } from '../../i18n/core'

const RESOURCE_ICONS: Record<ResourcePage, LucideIcon> = { plot: GitBranch, knowledge: Library, history: History }

function stageMeta(status: StageStatus, text: Text): string {
  const todo = status.progress.state === 'todo'
  switch (status.stage) {
    case 'setup':
      return status.missing.length === 0 ? text('完成', 'Done', '完了') : text(`还差 ${status.missing.length} 项`, `${status.missing.length} left`, `残り${status.missing.length}項目`)
    case 'architecture':
      return todo ? text('前提、角色、世界观、大纲', 'Premise, cast, world, outline', '物語の前提、登場人物、世界観、アウトライン') : `${status.filled} / ${status.total}`
    case 'blueprint':
      if (todo) return text('逐章规划', 'Plan each chapter', '章ごとの計画')
      return status.total > status.planned
        ? text(`${status.planned} / ${status.total} 章`, `${status.planned} / ${status.total} ${pluralEn(status.total, 'chapter')}`, `${status.planned} / ${status.total}章`)
        : text(`${status.planned} 章`, `${status.planned} ${pluralEn(status.planned, 'chapter')}`, `${status.planned}章`)
    case 'manuscript':
      if (todo) return text('写作、审稿、修稿、定稿', 'Write, review, revise, finalize', '執筆、レビュー、改稿、定稿')
      return status.total > 0
        ? text(`${status.finalized} / ${status.total} 定稿`, `${status.finalized} / ${status.total} final`, `${status.finalized} / ${status.total}章が定稿済み`)
        : text(`${status.finalized} 章定稿`, `${status.finalized} final`, `${status.finalized}章が定稿済み`)
  }
}

export function StageMark({ progress }: { progress: StageProgress }) {
  if (progress.state === 'done') return <span className="stage-mark stage-mark--done"><Check size={13} strokeWidth={2.6} aria-hidden="true" /></span>
  if (progress.state === 'todo') return <CircleDashed className="stage-mark stage-mark--todo" size={22} strokeWidth={1.4} aria-hidden="true" />
  return <ProgressRing className="stage-mark" size={22} stroke={2.5} ratio={progress.ratio} />
}

function ChapterStatus({ row, text }: { row: ChapterRow; text: Text }) {
  if (row.running) return <span className="stage-chapter-status" data-tone="accent">{text(...CHAPTER_RUNNING_TEXT)}</span>
  if (row.phase === 'final') return <span className="stage-chapter-dot" role="img" aria-label={text(...CHAPTER_PHASE_TEXT.final)} />
  if (row.phase === 'todo') return null
  return <span className="stage-chapter-status">{text(...CHAPTER_PHASE_TEXT[row.phase])}</span>
}

interface StageSpineProps {
  stages: readonly StageStatus[]
  chapters: readonly ChapterRow[]
  location: StageLocation | null
  onStage: (stage: WorkStage) => void
  onChapter: (chapterNumber: number) => void
  onResource: (page: ResourcePage) => void
  settingsOpen?: boolean
  onSettings: () => void
  trashCount?: number
  onTrash?: () => void
}

export default function StageSpine({ stages, chapters, location: activeLocation, settingsOpen, onStage, onChapter, onResource, onSettings, trashCount = 0, onTrash }: StageSpineProps) {
  const location = settingsOpen ? null : activeLocation
  const text = useLocaleStore(s => s.text)
  const currentStage = location?.kind === 'stage' ? location.stage : null
  const currentChapter = location?.kind === 'stage' ? location.chapter : undefined
  const currentRow = useRef<HTMLButtonElement>(null)
  const chapterList = useRef<HTMLOListElement>(null)
  const chapterListShown = currentStage === 'manuscript' && chapters.length > 0

  useEffect(() => {
    currentRow.current?.scrollIntoView({ block: 'nearest' })
  }, [currentChapter, chapterListShown])

  useEffect(() => {
    const list = chapterList.current
    if (!list) return
    let height = list.getBoundingClientRect().height
    const observer = new ResizeObserver(() => {
      const view = list.getBoundingClientRect()
      const rowBottom = (currentRow.current?.getBoundingClientRect().bottom ?? view.top) - view.top
      if (rowBottom <= height + 1 && rowBottom > view.height) currentRow.current?.scrollIntoView({ block: 'nearest' })
      height = view.height
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [chapterListShown])

  const row = (key: string, current: boolean, onClick: () => void, children: ReactNode, attributes: Record<string, string> = {}) => (
    <li key={key}>
      <button type="button" className="stage-row" aria-current={current ? 'page' : undefined} onClick={onClick} {...attributes}>
        {children}
      </button>
    </li>
  )

  return (
    <nav className="stage-spine" aria-label={text('创作流程', 'Writing flow', '執筆工程')}>
      <div className="stage-spine-label" aria-hidden="true">{text('创作流程', 'Writing flow', '執筆工程')}</div>
      <ol className="stage-stages">
        {stages.map(status => row(status.stage, currentStage === status.stage, () => onStage(status.stage), <>
          <StageMark progress={status.progress} />
          <span className="stage-row-name">{text(...STAGE_NAMES[status.stage])}</span>
          <span className="stage-row-meta">{stageMeta(status, text)}</span>
        </>, { 'data-state': status.progress.state, 'data-stage': status.stage }))}
      </ol>

      {chapterListShown && (
        <ol ref={chapterList} className="stage-chapters" aria-label={text('章节', 'Chapters', '章')}>
          {chapters.map(chapter => {
            const current = chapter.number === currentChapter
            return (
              <li key={chapter.number}>
                <button
                  ref={current ? currentRow : undefined}
                  type="button"
                  className="stage-chapter"
                  data-phase={chapter.phase}
                  aria-current={current ? 'page' : undefined}
                  onClick={() => onChapter(chapter.number)}
                >
                  <span className="stage-chapter-no">{chapter.number}</span>
                  <span className="stage-chapter-title">{chapter.title || chapterLabel(chapter.number, text)}</span>
                  <ChapterStatus row={chapter} text={text} />
                </button>
              </li>
            )
          })}
        </ol>
      )}

      {trashCount > 0 && onTrash && (
        <div className="stage-spine-trash">
          <button type="button" className="stage-chapter" aria-haspopup="dialog" onClick={onTrash}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="stage-chapter-title">{text(`回收站（${trashCount}）`, `Trash (${trashCount})`, `ゴミ箱（${trashCount}）`)}</span>
          </button>
        </div>
      )}

      <div className="stage-spine-label stage-spine-label--resources" aria-hidden="true">{text('作品资料', 'Reference', '作品の資料')}</div>
      <ul className="stage-resources" aria-label={text('作品资料', 'Reference', '作品の資料')}>
        {(Object.keys(RESOURCE_NAMES) as ResourcePage[]).map(page => {
          const Icon = RESOURCE_ICONS[page]
          return row(page, location?.kind === 'resource' && location.page === page, () => onResource(page), <>
            <Icon className="stage-row-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="stage-row-label">{text(...RESOURCE_NAMES[page])}</span>
          </>, { 'data-resource': page })
        })}
      </ul>

      <div className="stage-spine-foot">
        <SpinePrompt stages={stages} />
        <button type="button" className="stage-row" aria-current={settingsOpen ? 'page' : undefined} onClick={onSettings}>
          <Settings className="stage-row-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="stage-row-label">{text('设置', 'Settings', '設定')}</span>
        </button>
      </div>
    </nav>
  )
}
