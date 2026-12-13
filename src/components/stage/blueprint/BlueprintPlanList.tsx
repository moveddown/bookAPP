import { memo } from 'react'
import { NotebookPen, Route, Sparkle } from 'lucide-react'
import { hasBlueprintBridge } from '../../../shared/blueprint-bridge-fields'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import type { ChapterRow } from '../../../stores/navigation/stage-progress'
import { useLocaleStore } from '../../../stores/locale-store'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT } from '../stage-text'
import { pluralEn } from '../../../shared/plural-en'

interface BlueprintPlanListProps {
  blueprints: readonly ChapterBlueprint[]
  rows: ReadonlyMap<number, ChapterRow>
  selectedIdx: number
  writableChapters: ReadonlySet<number>
  onSelect: (index: number) => void
}

interface PlanItemProps {
  blueprint: ChapterBlueprint
  row: ChapterRow | undefined
  index: number
  selected: boolean
  next: boolean
  onSelect: (index: number) => void
}

const PlanItem = memo(function PlanItem({ blueprint, row, index, selected, next, onSelect }: PlanItemProps) {
  const text = useLocaleStore(s => s.text)
  const status = row?.running ? 'running' : row?.phase ?? 'todo'
  return (
    <li>
      <button type="button" className="stage-bp-plan-item" aria-current={selected ? 'true' : undefined} onClick={() => onSelect(index)}>
        <span className="stage-bp-plan-no">{blueprint.chapterNumber}</span>
        <span className="stage-bp-plan-name">{blueprint.title || text('未命名', 'Untitled', '無題')}</span>
        <span className="stage-bp-plan-marks">
          {hasBlueprintBridge(blueprint) && <Route size={13} role="img" aria-label={text('已写前后衔接', 'Has chapter continuity', '前後のつながりあり')} />}
          {blueprint.userGuidance && <NotebookPen size={13} role="img" aria-label={text('有作者指导', 'Has author guidance', '作者の指示あり')} />}
          {blueprint.notes && <Sparkle size={13} role="img" aria-label={text('有章节要点', 'Has chapter notes', '章の要点あり')} />}
        </span>
        <span className="stage-bp-plan-status" data-status={status} data-next={next || undefined}>
          {text(...(row?.running ? CHAPTER_RUNNING_TEXT : CHAPTER_PHASE_TEXT[row?.phase ?? 'todo']))}
        </span>
      </button>
    </li>
  )
})

export default function BlueprintPlanList({ blueprints, rows, selectedIdx, writableChapters, onSelect }: BlueprintPlanListProps) {
  const text = useLocaleStore(s => s.text)
  return (
    <aside className="stage-bp-plan" aria-label={text('章节规划', 'Chapter plan', '章の計画')}>
      <div className="stage-bp-plan-top">{text(`${blueprints.length} 章`, `${blueprints.length} ${pluralEn(blueprints.length, 'chapter')}`, `${blueprints.length}章`)}</div>
      <ol className="stage-bp-plan-list">
        {blueprints.map((blueprint, index) => (
          <PlanItem
            key={blueprint.chapterNumber}
            blueprint={blueprint}
            row={rows.get(blueprint.chapterNumber)}
            index={index}
            selected={index === selectedIdx}
            next={writableChapters.has(blueprint.chapterNumber)}
            onSelect={onSelect}
          />
        ))}
      </ol>
    </aside>
  )
}
