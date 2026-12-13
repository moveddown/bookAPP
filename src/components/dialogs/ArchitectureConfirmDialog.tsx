import { Wand2, AlertCircle, AlertTriangle, Check, ChevronDown, ChevronRight } from 'lucide-react'
import { ARCH_STEP_NAMES, type ArchStepKey } from '../../services/architecture-step-selection'
import {
  Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription,
} from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Textarea } from '../ui/Textarea'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { draftUnitsText } from '../../shared/draft-units'
import { AUDIENCE_EN, AUDIENCE_JA, GENRE_EN, GENRE_JA } from '../editor/novel-config-labels'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { PLANNING_ACTION_CHAPTER_LIMIT, PLANNING_TARGET_UNITS_LIMIT } from '../../shared/plot-outline-contract'
import { useArchitectureConfirmForm, type ArchitectureConfirmFormOptions } from './use-architecture-confirm-form'
import { pluralEn } from '../../shared/plural-en'

const ARCH_FILES: Array<{ key: ArchStepKey; desc: string; descEn: string; descJa: string }> = [
  { key: 'premise', desc: 'Logline、核心冲突、金手指定位', descEn: 'Logline, core conflict, and protagonist advantage', descJa: 'ログライン、中心となる対立、主人公の特殊能力の位置づけ' },
  { key: 'characters', desc: '角色弧光、关系网、矛盾交织', descEn: 'Character arcs, relationships, and conflicts', descJa: '登場人物の成長、関係、絡み合う対立' },
  { key: 'worldbuilding', desc: '核心规则、阶层断层、深层危机', descEn: 'Core rules, social fault lines, and hidden crises', descJa: '基本ルール、階層間の断絶、潜在的な危機' },
  { key: 'synopsis', desc: '三幕式情节骨架', descEn: 'Three-act plot structure', descJa: '三幕構成のプロットの骨組み' },
]

export default function ArchitectureConfirmDialog(props: ArchitectureConfirmFormOptions) {
  const { isOpen, onClose } = props
  const text = useLocaleStore(s => s.text)
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const form = useArchitectureConfirmForm(props)
  const {
    config, checked, toggleStep, setAll, selectedSteps, noneSelected, stepGuidance, showGuidance, setShowGuidance,
    synopsisFrom, setSynopsisFrom, synopsisTo, setSynopsisTo, targetUnits, setTargetUnits, preferenceLoading,
    isConfirming, guardError, totalChapters, handleConfirm, handleOpenChange,
  } = form

  if (!config) return null
  const genre = [text(config.genre, GENRE_EN[config.genre] ?? config.genre, GENRE_JA[config.genre] ?? config.genre), config.subGenre]
    .filter(Boolean)
    .join(' · ')
  const audience = text(config.targetAudience, AUDIENCE_EN[config.targetAudience] ?? config.targetAudience, AUDIENCE_JA[config.targetAudience] ?? config.targetAudience)

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent style={{ width: 'calc(100vw - 48px)', maxWidth: 460, maxHeight: '90vh', overflow: 'auto' }}>
        <DialogHeader style={{ flexDirection: 'column', gap: 2, paddingRight: 56 }}>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 size={16} className="text-[var(--accent)]" />
            {text('AI 生成故事架构', 'Generate story architecture with AI', 'AIで物語の構成を生成')}
          </DialogTitle>
          <DialogDescription>
            {text('勾选要生成的步骤，未勾选的步骤将保留已有内容', 'Select the sections to generate. Unselected sections keep their existing content.', '生成するステップを選んでください。選ばなかったステップは既存の内容を残します。')}
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 py-3 space-y-4">
          <div
            className="rounded-lg p-3 space-y-1.5 text-xs"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--rule-strong)' }}
          >
            <p className="font-medium text-[0.7rem] mb-2" style={{ color: 'var(--ink-3)' }}>
              {text('当前配置预览', 'Current configuration', '現在の設定のプレビュー')}
            </p>
            <div className="grid grid-cols-2 gap-1">
              <ConfigRow label={text('类型', 'Genre', 'ジャンル')} value={genre} />
              <ConfigRow label={text('受众', 'Audience', '想定読者')} value={audience} />
              <ConfigRow label={text('总章数', 'Chapters', '総章数')} value={text(`${config.totalChapters} 章`, `${config.totalChapters}`, `${config.totalChapters}章`)} />
              <ConfigRow label={text('每章篇幅', 'Chapter length', '1章あたりの長さ')} value={draftUnitsText(config.wordsPerChapter, resolveWritingLanguage(config.writingLanguage), interfaceLocale)} />
            </div>
            {config.coreOutline && (
              <p
                className="mt-1.5 pt-1.5 text-xs"
                style={{ borderTop: '1px solid var(--rule-strong)', color: 'var(--ink-2)' }}
              >
                {config.coreOutline.slice(0, 80)}{config.coreOutline.length > 80 ? '...' : ''}
              </p>
            )}
          </div>

          <div
            className="rounded-lg p-3 space-y-2.5"
            style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--rule-strong)' }}
          >
            <div className="flex items-center justify-between mb-1">
              <p className="text-xs font-medium" style={{ color: 'var(--ink-3)' }}>
                {text('勾选要生成的步骤', 'Sections to generate', '生成するステップを選択')}
              </p>
              <button
                onClick={() => setAll(true)}
                className="text-xs underline"
                style={{ color: 'var(--ink-3)' }}
              >
                {text('全选', 'Select all', 'すべて選択')}
              </button>
            </div>

            {ARCH_FILES.map(f => {
              const mark = form.stepMark(f.key)
              const isChecked = checked[f.key]
              return (
                <label
                  key={f.key}
                  className="flex items-center gap-2.5 cursor-pointer select-none"
                  onClick={() => toggleStep(f.key)}
                >
                  <div
                    className="w-4 h-4 rounded flex items-center justify-center flex-shrink-0 transition-all"
                    style={{
                      backgroundColor: isChecked ? 'var(--accent)' : 'transparent',
                      border: `1.5px solid ${isChecked ? 'var(--accent)' : 'var(--rule-strong)'}`,
                      color: 'var(--accent-ink)',
                    }}
                  >
                    {isChecked && (
                      <Check size={10} strokeWidth={2} />
                    )}
                  </div>

                  <span className="text-xs flex-1" style={{ color: isChecked ? 'var(--ink)' : 'var(--ink-3)' }}>
                    {text(...ARCH_STEP_NAMES[f.key])}
                    <span className="ml-1 text-[0.7rem]" style={{ color: 'var(--ink-3)' }}>
                      — {text(f.desc, f.descEn, f.descJa)}
                    </span>
                  </span>

                  <span
                    data-mark={mark}
                    className={`text-[0.7rem] px-1.5 py-0.5 rounded flex-shrink-0 ${
                      mark === 'overwrite' || mark === 'invalid'
                        ? 'bg-yellow-500/15 text-[var(--warn)]'
                        : mark === 'keep'
                          ? 'bg-green-500/10 text-[var(--ok)]'
                          : 'bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] text-[var(--accent)]'
                    }`}
                  >
                    {form.markLabel(f.key)}
                  </span>
                </label>
              )
            })}
          </div>

          {checked.synopsis && totalChapters > 0 && (
            <div
              className="rounded-lg p-3 space-y-2"
              style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--rule-strong)' }}
            >
              <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--warn)' }}>
                <AlertTriangle size={13} />
                {text('情节大纲 · 本次生成范围', 'Plot outline · batch scope', 'プロットアウトライン · 今回の生成範囲')}
              </div>
              <p
                role="note"
                className="text-xs leading-relaxed m-0"
                style={{ color: 'var(--ink-2)' }}
              >
                  {text(`全书共 ${totalChapters} 章，每次最多生成 ${PLANNING_ACTION_CHAPTER_LIMIT} 章。完成后可继续下一批。`, `The book has ${totalChapters} ${pluralEn(totalChapters, 'chapter')}. Generate up to ${PLANNING_ACTION_CHAPTER_LIMIT} ${pluralEn(PLANNING_ACTION_CHAPTER_LIMIT, 'chapter')} per action, then continue with the next batch.`, `全${totalChapters}章のうち、1回に最大${PLANNING_ACTION_CHAPTER_LIMIT}章を生成できます。完了後、次の範囲を生成できます。`)}
                </p>
                <div className="flex items-center gap-1.5 text-xs">
                  <span style={{ color: 'var(--ink-3)' }}>{text('第', 'From ch.', '第')}</span>
                  <input
                    type="number"
                    min={1}
                    max={totalChapters}
                    value={synopsisFrom}
                    onChange={e => setSynopsisFrom(e.target.value)}
                    placeholder="1"
                    aria-label={text('本次生成范围的起始章', 'First chapter of this batch', '今回の生成範囲の開始章')}
                    className="w-16 rounded-md px-2 py-1.5 text-xs outline-none transition-colors"
                    style={{
                      color: 'var(--ink)',
                      backgroundColor: 'var(--surface)',
                      border: '1px solid var(--rule-strong)',
                    }}
                  />
                  <span style={{ color: 'var(--ink-3)' }}>{text('章 到第', 'to ch.', '章から第')}</span>
                  <input
                    type="number"
                    min={1}
                    max={totalChapters}
                    value={synopsisTo}
                    onChange={e => setSynopsisTo(e.target.value)}
                    placeholder={String(totalChapters)}
                    aria-label={text('本次生成范围的结束章', 'Last chapter of this batch', '今回の生成範囲の終了章')}
                    className="w-16 rounded-md px-2 py-1.5 text-xs outline-none transition-colors"
                    style={{
                      color: 'var(--ink)',
                      backgroundColor: 'var(--surface)',
                      border: '1px solid var(--rule-strong)',
                    }}
                  />
                  <span className="text-xs flex-1" style={{ color: 'var(--ink-3)' }}>
                    {text('章', 'chapter', '章')}
                  </span>
                </div>
                <label className="block text-xs">
                  {resolveWritingLanguage(config.writingLanguage) === 'zh-CN'
                    ? text('每章大纲目标字数', 'Outline target characters per chapter', '1章あたりのアウトラインの目標字数')
                    : text('每章大纲目标词数', 'Outline target words per chapter', '1章あたりのアウトラインの目標語数')}
                  <input
                    type="number" min={1} max={PLANNING_TARGET_UNITS_LIMIT} step={1}
                    value={targetUnits} disabled={preferenceLoading}
                    onChange={event => setTargetUnits(event.target.value)}
                    className="ml-2 w-20 rounded-md border px-2 py-1.5 bg-[var(--surface)]"
                  />
                </label>
                <p className="text-xs text-[var(--ink-3)]">{text('仅作生成目标，实际内容可多可少。', 'A generation target. Actual content may be longer or shorter.', '生成時の目安です。実際の長さは前後します。')}</p>
                {form.synopsisEffectNote && <p className="text-xs m-0" style={{ color: 'var(--ink-2)' }}>{form.synopsisEffectNote}</p>}
                {form.synopsisRangeIssue && <p role="alert" className="text-xs m-0 text-[var(--warn)]">{form.synopsisRangeIssue}</p>}
            </div>
          )}

          {selectedSteps.length > 0 && (
            <div
              className="rounded-lg overflow-hidden"
              style={{ border: '1px solid var(--rule-strong)' }}
            >
              <button
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium cursor-pointer"
                style={{ color: 'var(--ink-3)', backgroundColor: 'var(--surface-2)' }}
                onClick={() => setShowGuidance(!showGuidance)}
              >
                {showGuidance ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {text('为每个步骤添加补充指导（可选）', 'Add guidance for each section (optional)', 'ステップごとに指示を追加（任意）')}
              </button>
              {showGuidance && (
                <div className="px-3 pb-3 space-y-3" style={{ backgroundColor: 'var(--surface-2)' }}>
                  {ARCH_FILES.filter(f => checked[f.key]).map(f => (
                    <div key={f.key}>
                      <label className="text-[0.7rem] font-medium mb-1 block" style={{ color: 'var(--ink-3)' }}>
                        {text(...ARCH_STEP_NAMES[f.key])}
                      </label>
                      <Textarea
                        value={stepGuidance[f.key] || ''}
                        onChange={e => form.setStepGuidance(f.key, e.target.value)}
                        placeholder={text(`对「${ARCH_STEP_NAMES[f.key][0]}」生成的特殊要求，如：“多强调金手指的限制”`, `Special requirements for “${ARCH_STEP_NAMES[f.key][1]}”, such as limitations on the protagonist advantage`, `「${ARCH_STEP_NAMES[f.key][2]}」を生成する際の指示。例：「特殊能力の制約を強調する」`)}
                        rows={2}
                        className="text-xs"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {noneSelected && (
            <p className="text-xs px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-[var(--danger)]">
              <AlertTriangle size={13} className="inline mr-1" />
              {text('请至少勾选一个步骤', 'Select at least one section.', 'ステップを1つ以上選んでください。')}
            </p>
          )}
          {guardError && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg text-xs bg-yellow-500/10 border border-yellow-500/30 text-[var(--warn)]">
              <AlertCircle size={13} className="flex-shrink-0 mt-0.5 text-[var(--color-warning)]" />
              <span className="whitespace-pre-line">{guardError}</span>
            </div>
          )}
        </div>

        <DialogFooter style={{ justifyContent: 'space-between' }}>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={isConfirming}>{text('取消', 'Cancel', 'キャンセル')}</Button>
          <Button variant="primary" size="sm" onClick={handleConfirm} disabled={noneSelected || isConfirming || form.synopsisRangeIssue !== null || (checked.synopsis && preferenceLoading)}>
            <Wand2 size={13} />
            {isConfirming ? text('校验中...', 'Validating...', '確認中…') : text(`确认生成（${selectedSteps.length}/4）`, `Generate (${selectedSteps.length}/4)`, `生成を確定（${selectedSteps.length}/4）`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConfigRow({ label, value }: { label: string; value: string }) {
  const text = useLocaleStore(s => s.text)
  return (
    <div className="flex items-center gap-1 text-xs">
      <span style={{ color: 'var(--ink-3)' }}>{label}：</span>
      <span style={{ color: 'var(--ink)' }}>{value || text('未填写', 'Not set', '未入力')}</span>
    </div>
  )
}
