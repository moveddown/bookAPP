import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ipc } from '../../services/ipc-client'
import { draftUnitName } from '../../shared/draft-units'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { dayDate, localDay, parseWritingStatsSnapshot, type WritingDayRow, type WritingStatsSnapshot } from '../../shared/writing-stats'
import { shownDailyGoal, useDailyGoalStore } from '../../stores/daily-goal-store'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { Popover } from '../ui/Popover'
import { ProgressRing } from './ProgressRing'

const GOAL_LIMIT = 1_000_000
const DAY_CHECK_MS = 60_000

type WritingStatsState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; snapshot: WritingStatsSnapshot }

function useWritingStats(projectPath: string | undefined) {
  const [stats, setStats] = useState<WritingStatsState>({ status: 'loading' })
  const known = useRef(stats)
  const retryRef = useRef(() => {})

  useEffect(() => {
    let alive = true
    let latest = 0
    const set = (next: WritingStatsState) => {
      known.current = next
      setStats(next)
    }
    const show = (raw: unknown) => {
      const snapshot = parseWritingStatsSnapshot(raw)
      set(snapshot ? { status: 'ready', snapshot } : { status: 'failed' })
    }
    const read = () => {
      const mine = ++latest
      if (known.current.status === 'failed') set({ status: 'loading' })
      void ipc.invoke('writing-stats:read').then(
        next => { if (alive && mine === latest) show(next) },
        () => { if (alive && mine === latest) set({ status: 'failed' }) },
      )
    }
    retryRef.current = () => { if (known.current.status === 'failed') read() }
    read()
    const stop = ipc.on('writing-stats:changed', next => {
      latest += 1
      show(next)
    })
    const timer = setInterval(() => {
      const state = known.current
      if (state.status !== 'ready' || state.snapshot.today !== localDay(new Date())) read()
    }, DAY_CHECK_MS)
    return () => {
      alive = false
      stop()
      clearInterval(timer)
    }
  }, [projectPath])

  const retryIfFailed = useCallback(() => retryRef.current(), [])
  return { stats, retryIfFailed }
}

const parseGoal = (draft: string | null) => {
  const parsed = Number(draft)
  return draft !== null && draft.trim() !== '' && Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= GOAL_LIMIT ? parsed : null
}

function GoalField({ goal, failed, unit, onCommit }: { goal: number; failed: boolean; unit: string; onCommit: (goal: number) => void }) {
  const text = useLocaleStore(s => s.text)
  const [draft, setDraft] = useState<string | null>(null)
  const unsaved = useRef<string | null>(null)
  const goalId = useId()

  const edit = (value: string | null) => {
    unsaved.current = value
    setDraft(value)
  }

  const finish = () => {
    const parsed = parseGoal(unsaved.current)
    edit(null)
    if (parsed !== null) onCommit(parsed)
  }

  useEffect(() => () => {
    const parsed = parseGoal(unsaved.current)
    if (parsed !== null) onCommit(parsed)
  }, [onCommit])

  return (
    <div className="stage-goal-setting">
      <label htmlFor={goalId}>{text('每日目标', 'Daily goal', '毎日の目標')}</label>
      <input
        id={goalId}
        className="pi-input"
        type="number"
        min={0}
        max={GOAL_LIMIT}
        step={100}
        value={draft ?? String(goal)}
        onChange={event => edit(event.target.value)}
        onKeyDownCapture={event => { if (event.key === 'Escape') edit(null) }}
        onKeyDown={event => { if (event.key === 'Enter') finish() }}
        onBlur={finish}
      />
      <span>{unit}</span>
      {failed
        ? <em role="alert">{text('目标没能保存，已恢复原来的目标。请稍后再改一次。', 'Couldn’t save the goal, so the previous one is back. Try again in a moment.', '目標を保存できなかったため、元の目標に戻しました。少し待ってからもう一度変更してください。')}</em>
        : <em>{text('按 Enter 保存，设为 0 表示不设目标', 'Press Enter to save. Set 0 for no goal', 'Enter で保存。0 にすると目標なし')}</em>}
    </div>
  )
}

const totalOf = (row: WritingDayRow | undefined) => (row ? row.author + row.ai : 0)

function GoalDays({ stats, onShow }: { stats: WritingStatsState; onShow: () => void }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)

  useEffect(() => onShow(), [onShow])

  if (stats.status === 'loading') return <p className="stage-goal-empty" role="status">{text('正在读取写作统计…', 'Loading your writing stats…', '執筆の記録を読み込んでいます…')}</p>
  if (stats.status === 'failed') return <p className="stage-goal-empty" role="status">{text('暂时读不到写作统计，稍后再打开看看。', 'Couldn’t load your writing stats. Open this again in a moment.', '執筆の記録を読み込めませんでした。少し待ってからもう一度開いてください。')}</p>

  const rows = stats.snapshot.recent
  if (rows.every(row => totalOf(row) === 0)) {
    return <p className="stage-goal-empty">{text('今天还没开始写。保存正文后，这里会按天记下字数。', 'Nothing written yet today. Save a chapter and your daily count shows up here.', '今日はまだ書いていません。本文を保存すると、ここに日ごとの字数が記録されます。')}</p>
  }
  const number = new Intl.NumberFormat(locale)
  const widest = Math.max(1, ...rows.map(totalOf))
  const dayLabel = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' })
  return (
    <div className="stage-goal-days">
      <div className="stage-goal-legend">
        <span data-side="author">{text('手写（含编辑器里采用的改写）', 'By you (incl. accepted editor rewrites)', '手書き（エディターで採用した書き換えを含む）')}</span>
        <span data-side="ai">{text('AI 整章生成与修稿合并', 'AI chapter drafts and merged revisions', 'AI の章生成と推敲の反映')}</span>
      </div>
      <ol className="stage-goal-list">
        {rows.map((row, index) => (
          <li key={row.day} className="stage-goal-row" aria-current={index === rows.length - 1 ? 'date' : undefined}>
            <span className="stage-goal-day">{dayLabel.format(dayDate(row.day))}</span>
            <span className="stage-goal-bar" aria-hidden="true">
              <span data-side="author" style={{ width: `${(row.author / widest) * 100}%` }} />
              <span data-side="ai" style={{ width: `${(row.ai / widest) * 100}%` }} />
            </span>
            <span className="stage-visually-hidden">{text(`手写 ${number.format(row.author)}，AI ${number.format(row.ai)}，合计 `, `By you ${number.format(row.author)}, AI ${number.format(row.ai)}, total `, `手書き ${number.format(row.author)}、AI ${number.format(row.ai)}、合計 `)}</span>
            <span className="stage-goal-count">{number.format(totalOf(row))}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export default function DailyGoal() {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(activeInterfaceLocale)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const writingLanguage = useProjectStore(s => s.currentProject?.novelConfig.writingLanguage)
  const { stats, retryIfFailed } = useWritingStats(projectPath)
  const goal = useDailyGoalStore(shownDailyGoal)
  const failed = useDailyGoalStore(s => s.failed)
  const commit = useDailyGoalStore(s => s.commit)
  const dismissFailure = useDailyGoalStore(s => s.dismissFailure)

  const language = resolveWritingLanguage(writingLanguage)
  const unit = draftUnitName(language, locale)
  const number = new Intl.NumberFormat(locale)
  const today = text('今日', 'Today', '今日')
  const todayTotal = stats.status === 'ready' ? totalOf(stats.snapshot.recent.at(-1)) : null
  const countedUnit = draftUnitName(language, locale, goal > 0 ? goal : todayTotal ?? 0)
  const count = todayTotal === null ? '—' : goal > 0 ? `${number.format(todayTotal)} / ${number.format(goal)}` : number.format(todayTotal)

  return (
    <Popover
      label={todayTotal === null ? `${today} ${count}` : `${today} ${count} ${countedUnit}`}
      title={text('每日写作', 'Daily writing', '毎日の執筆')}
      align="end"
      onClose={dismissFailure}
      trigger={{
        className: 'stage-goal',
        size: 'sm',
        content: (
          <>
            {todayTotal !== null && goal > 0 && <ProgressRing size={18} stroke={2} ratio={todayTotal / goal} />}
            <span className="stage-goal-text">
              <span className="stage-goal-word">{today} </span>{count}{todayTotal !== null && <span className={goal > 0 ? 'stage-goal-word' : undefined}> {countedUnit}</span>}
            </span>
          </>
        ),
      }}
    >
      <GoalField goal={goal} failed={failed} unit={unit} onCommit={commit} />
      <GoalDays stats={stats} onShow={retryIfFailed} />
      <p className="stage-goal-note">{text('按本机日期计。导入的稿子不计入。', 'Counted by this computer’s date. Imported chapters are not counted.', 'このパソコンの日付で数えます。取り込んだ原稿は数えません。')}</p>
    </Popover>
  )
}
