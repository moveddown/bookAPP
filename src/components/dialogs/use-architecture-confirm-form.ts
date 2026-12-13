import { useCallback, useEffect, useRef, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { guardArchitectureGeneration, guardCharacterRegeneration } from '../../services/workflow-guards'
import { ARCH_STEP_NAMES, createDefaultArchitectureSelection, type ArchStepKey } from '../../services/architecture-step-selection'
import { toast } from '../ui/Toast'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { ipc } from '../../services/ipc-client'
import { assertPlanningActionRange, DEFAULT_PLANNING_ACTION_CHAPTERS, DEFAULT_PLANNING_TARGET_UNITS, parsePlanningTargetUnits, PLANNING_ACTION_CHAPTER_LIMIT, PLANNING_TARGET_UNITS_LIMIT, plotOutlineLastChapter, plotOutlineNextChapter, plotOutlineRangeEffect, type PlotOutlineRangeEffect, type PlotOutlineRangeSource } from '../../shared/plot-outline-contract'
import { failureText, displayedErrorMessage } from '../../i18n/app-errors'

export type ArchStepMark = 'overwrite' | 'keep' | 'new' | 'continue' | 'invalid'

const MARK_TEXT: Record<ArchStepMark, readonly [string, string, string]> = {
  overwrite: ['将覆盖', 'Overwrite', '上書き'],
  keep: ['保留', 'Keep', '残す'],
  new: ['新生成', 'New', '新規生成'],
  continue: ['续写', 'Continue', '続きを生成'],
  invalid: ['范围无效', 'Invalid range', '範囲が無効'],
}

export interface ArchitectureConfirmFormOptions {
  isOpen: boolean
  onClose: () => void
  archStatus: Record<string, boolean>
  confirmed?: Record<string, boolean>
  initialSelectedSteps?: ArchStepKey[]
  initialSynopsisRange?: { from: number; to: number } | null
  synopsisSource: PlotOutlineRangeSource
  onConfirm: (
    selectedSteps: ArchStepKey[],
    stepGuidance: Record<string, string>,
    synopsisRange?: { from: number; to: number },
    targetUnits?: number,
  ) => Promise<void>
}

export function useArchitectureConfirmForm({
  isOpen, onClose, archStatus, confirmed = archStatus, initialSelectedSteps, initialSynopsisRange = null, synopsisSource, onConfirm,
}: ArchitectureConfirmFormOptions) {
  const currentProject = useProjectStore(s => s.currentProject)
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)

  const [checked, setChecked] = useState<Record<ArchStepKey, boolean>>(() => {
    return createDefaultArchitectureSelection(confirmed, initialSelectedSteps)
  })
  const wasOpen = useRef(false)

  const [stepGuidance, setStepGuidance] = useState<Record<string, string>>({})
  const [showGuidance, setShowGuidance] = useState(false)
  const [synopsisFrom, setSynopsisFrom] = useState('')
  const [synopsisTo, setSynopsisTo] = useState('')
  const [targetUnits, setTargetUnits] = useState(String(DEFAULT_PLANNING_TARGET_UNITS))
  const [preferenceLoading, setPreferenceLoading] = useState(true)
  const [isConfirming, setIsConfirming] = useState(false)
  const [guardError, setGuardError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    let disposed = false
    void ipc.invoke('config:get').then(config => {
      if (!disposed) setTargetUnits(String(parsePlanningTargetUnits(config.outlineTargetUnits)))
    }).catch(error => {
      if (!disposed) setGuardError(displayedErrorMessage(currentInterfaceLocale(), error))
    }).finally(() => { if (!disposed) setPreferenceLoading(false) })
    return () => { disposed = true; setPreferenceLoading(true) }
  }, [isOpen])

  const resetChecked = useCallback(() => {
    const defaults = initialSynopsisRange
      ? { premise: false, characters: false, worldbuilding: false, synopsis: true }
      : createDefaultArchitectureSelection(confirmed, initialSelectedSteps)
    if (initialSynopsisRange) {
      setSynopsisFrom(String(initialSynopsisRange.from))
      setSynopsisTo(String(Math.min(initialSynopsisRange.to, initialSynopsisRange.from + PLANNING_ACTION_CHAPTER_LIMIT - 1)))
    } else {
      const total = Number(currentProject?.novelConfig.totalChapters) || 0
      const next = plotOutlineNextChapter(synopsisSource)
      setSynopsisFrom(String(next))
      setSynopsisTo(String(Math.min(total, next + DEFAULT_PLANNING_ACTION_CHAPTERS - 1)))
    }
    setChecked(defaults)
  }, [confirmed, currentProject?.novelConfig.totalChapters, initialSelectedSteps, initialSynopsisRange, synopsisSource])

  useEffect(() => {
    if (isOpen && !wasOpen.current) {
      resetChecked()
    }
    wasOpen.current = isOpen
  }, [isOpen, resetChecked])

  const toggleStep = (key: ArchStepKey) =>
    setChecked(prev => ({ ...prev, [key]: !prev[key] }))
  const setAll = (value: boolean) => setChecked({ premise: value, characters: value, worldbuilding: value, synopsis: value })

  const selectedSteps = (Object.keys(checked) as ArchStepKey[]).filter(k => checked[k])
  const noneSelected = selectedSteps.length === 0
  const config = currentProject?.novelConfig
  const totalChapters = Number(config?.totalChapters) > 0 ? Number(config?.totalChapters) : 0
  const from = Number(synopsisFrom)
  const to = Number(synopsisTo)

  const rangeFilled = Boolean(checked.synopsis && synopsisFrom.trim() && synopsisTo.trim()
    && Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from)
  const outOfBounds = rangeFilled && (to - from + 1 > PLANNING_ACTION_CHAPTER_LIMIT || (totalChapters > 0 && to > totalChapters))
  const boundsIssue = totalChapters === 0
    ? t('error.plotOutlineRangeTooLong', { limit: PLANNING_ACTION_CHAPTER_LIMIT })
    : t('error.plotOutlineRangeOutOfBounds', { totalChapters, limit: Math.min(PLANNING_ACTION_CHAPTER_LIMIT, totalChapters) })

  const synopsisEffect: PlotOutlineRangeEffect | null = rangeFilled && !outOfBounds
    ? plotOutlineRangeEffect(synopsisSource, { from, to })
    : null

  const synopsisRangeIssueText = (): string | null => {
    if (outOfBounds) return boundsIssue
    if (synopsisEffect?.kind !== 'invalid') return null
    if (!synopsisSource.synopsis.trim()) return t('error.plotOutlineRangeNoOutline')
    if (!synopsisEffect.hasEntries) return t('error.plotOutlineRangeNoHeadings')
    const { orderIssue, lastChapter } = synopsisEffect
    if (!orderIssue && lastChapter < 1) return t('error.plotOutlineRangePrologueOnly', { from })
    if (orderIssue?.kind === 'duplicate') return t('error.plotOutlineRangeDuplicateChapter', { chapter: orderIssue.chapter })
    if (orderIssue) return t('error.plotOutlineRangeOutOfOrder')
    if (from > lastChapter + 1) return t('error.plotOutlineRangeSkipsAhead', { lastChapter, from, nextChapter: lastChapter + 1 })
    return t('error.plotOutlineRangeSplitsEntry')
  }
  const synopsisRangeIssue = synopsisRangeIssueText()

  const synopsisEffectNote = (): string | null => {
    if (!synopsisEffect) return null
    if (synopsisEffect.kind === 'continue' && synopsisEffect.after === 0) return text(`接在序章之后写第 ${from}–${to} 章，序章不动。`, `Chapters ${from}–${to} follow the prologue; the prologue stays as it is.`, `プロローグに続けて第${from}–${to}章を書きます。プロローグはそのまま残します。`)
    if (synopsisEffect.kind === 'continue') return text(`接在第 ${synopsisEffect.after} 章之后写第 ${from}–${to} 章，已有章节不动。`, `Chapters ${from}–${to} follow chapter ${synopsisEffect.after}; existing chapters stay as they are.`, `第${synopsisEffect.after}章に続けて第${from}–${to}章を書きます。既存の章はそのまま残します。`)
    if (synopsisEffect.kind !== 'overwrite') return null
    if (synopsisEffect.whole) return text('已有大纲没有按章的标题，整份按本次结果替换。', 'The existing outline has no chapter headings, so it is replaced whole.', '既存のアウトラインに章ごとの見出しがないため、全体を今回の結果で置き換えます。')
    const chapters = [
      ...(synopsisEffect.from > 1 ? [`1–${synopsisEffect.from - 1}`] : []),
      ...(synopsisEffect.lastChapter > synopsisEffect.to ? [`${synopsisEffect.to + 1}–${synopsisEffect.lastChapter}`] : []),
    ]
    const replaced = text(`第 ${synopsisEffect.from}–${synopsisEffect.to} 章按本次结果替换`, `Chapters ${synopsisEffect.from}–${synopsisEffect.to} are replaced`, `第${synopsisEffect.from}–${synopsisEffect.to}章を今回の結果で置き換え`)
    const keptChapters = chapters.length ? text(`第 ${chapters.join('、')} 章`, `chapters ${chapters.join(', ')}`, `第${chapters.join('、')}章`) : ''
    if (synopsisEffect.prologue) {
      return keptChapters
        ? text(`${replaced}，序章与${keptChapters}原样保留。`, `${replaced}; the prologue and ${keptChapters} stay as they are.`, `${replaced}、プロローグと${keptChapters}はそのまま残します。`)
        : text(`${replaced}，序章原样保留。`, `${replaced}; the prologue stays as it is.`, `${replaced}、プロローグはそのまま残します。`)
    }
    return keptChapters
      ? text(`${replaced}，${keptChapters}原样保留。`, `${replaced}; ${keptChapters} stay as they are.`, `${replaced}、${keptChapters}はそのまま残します。`)
      : text(`${replaced}。`, `${replaced}.`, `${replaced}ます。`)
  }

  const stepMark = (key: ArchStepKey): ArchStepMark => {
    if (!checked[key]) return archStatus[key] ? 'keep' : 'new'
    if (key !== 'synopsis') return archStatus[key] ? 'overwrite' : 'new'
    if (!synopsisEffect) return outOfBounds ? 'invalid' : archStatus.synopsis ? 'overwrite' : 'new'
    return synopsisEffect.kind
  }

  const markLabel = (key: ArchStepKey): string => {
    const mark = stepMark(key)
    if (key === 'synopsis' && mark === 'overwrite' && synopsisEffect?.kind === 'overwrite' && !synopsisEffect.whole) {
      return text(`将覆盖第 ${synopsisEffect.from}–${synopsisEffect.to} 章`, `Overwrite ch. ${synopsisEffect.from}–${synopsisEffect.to}`, `第${synopsisEffect.from}–${synopsisEffect.to}章を上書き`)
    }
    return text(...MARK_TEXT[mark])
  }

  const statusLabel = (key: ArchStepKey): string => {
    if (confirmed[key]) return text('已确认', 'Confirmed', '確認済み')
    const prologueOnly = key === 'synopsis' && plotOutlineLastChapter(synopsisSource.synopsis) === 0
    return archStatus[key] && !prologueOnly ? text('不完整', 'Incomplete', '未完成') : text('待生成', 'Not started', '生成待ち')
  }

  const resolveSynopsisRange = (): { ok: true; range?: { from: number; to: number } } | { ok: false; message?: string } => {
    if (!checked.synopsis) return { ok: true }
    if (synopsisRangeIssue) return { ok: false, message: synopsisRangeIssue }
    const range = { from, to }
    try { assertPlanningActionRange(range) } catch { return { ok: false } }
    return range.to <= totalChapters ? { ok: true, range } : { ok: false }
  }

  const handleConfirm = async () => {
    if (noneSelected) return
    setIsConfirming(true)
    try {
      const configGuard = guardArchitectureGeneration()
      if (!configGuard.ok) {
        setGuardError(failureText(currentInterfaceLocale(), configGuard.note && { note: configGuard.note }))
        return
      }

      const resolution = resolveSynopsisRange()
      if (!resolution.ok) {
        // i18n-exempt: resolveSynopsisRange 的 message 是本文件按界面语言写好的范围说明
        setGuardError(resolution.message || boundsIssue)
        return
      }

      if (selectedSteps.includes('characters') && archStatus.characters) {
        const charGuard = await guardCharacterRegeneration()
        if (!charGuard.ok) {
          setGuardError(failureText(currentInterfaceLocale(), charGuard.note && { note: charGuard.note }))
          return
        }
      }

      setGuardError(null)
      let target: number | undefined
      if (checked.synopsis) {
        try { target = parsePlanningTargetUnits(Number(targetUnits)) } catch {
          setGuardError(t('error.outlineTargetUnitsInvalid', { limit: PLANNING_TARGET_UNITS_LIMIT }))
          return
        }
        const saved = await ipc.invoke('config:set', { outlineTargetUnits: target }).then(result => result.success, () => false)
        if (!saved) {
          setGuardError(t('error.outlineTargetSaveFailed'))
          return
        }
      }
      await onConfirm(selectedSteps, stepGuidance, resolution.range, target)
      onClose()
      const stepNames = selectedSteps.map(k => text(...ARCH_STEP_NAMES[k])).join(text('、', ', ', '、'))
      toast.info(text(`已提交：正在生成${stepNames}...`, `Submitted: generating ${stepNames}...`, `受け付けました。${stepNames}を生成しています。`))
    } catch (error) {
      setGuardError(displayedErrorMessage(currentInterfaceLocale(), error))
    } finally {
      setIsConfirming(false)
    }
  }

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      onClose()
    } else {
      resetChecked()
    }
  }

  return {
    config,
    checked,
    toggleStep,
    setAll,
    selectedSteps,
    noneSelected,
    stepMark,
    markLabel,
    statusLabel,
    synopsisRangeIssue,
    synopsisEffectNote: synopsisEffectNote(),
    stepGuidance,
    setStepGuidance: (key: ArchStepKey, value: string) => setStepGuidance(prev => ({ ...prev, [key]: value })),
    showGuidance,
    setShowGuidance,
    synopsisFrom,
    setSynopsisFrom,
    synopsisTo,
    setSynopsisTo,
    targetUnits,
    setTargetUnits,
    preferenceLoading,
    isConfirming,
    guardError,
    totalChapters,
    handleConfirm,
    handleOpenChange,
  }
}
