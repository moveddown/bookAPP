import { useState, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { ChevronDown, ChevronRight, Globe, FolderOpen, RotateCcw, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react'
import {
  BUILTIN_PROMPTS,
  EDITABLE_PROMPT_KEYS,
  getBuiltinPromptTemplate,
  getPromptVariableDescription,
  PROMPT_VARIABLE_DESCRIPTIONS_JA,
  promptCatalog,
  saveCustomPrompt,
  saveProjectCustomPrompt,
  deleteCustomPrompt,
  deleteProjectCustomPrompt,
  type PromptTemplate,
} from '../../services/prompt-templates'
import type { PromptSource, ResolvedPrompt } from '../../services/prompt-catalog'
import { resolveWritingLanguage, type WritingLanguage } from '../../shared/writing-language'
import { useProjectStore } from '../../stores/project-store'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { captureProjectSession, isProjectSessionCurrent } from '../project-session-gate'
import { Button } from '../ui/Button'
import { cn } from '../../lib/utils'
import { useLocaleStore } from '../../stores/locale-store'
import { leaveSettings, useUnsavedSettings } from './unsaved-settings'
import { SETTINGS_AREA, SETTINGS_FIELD } from './settings-field'

const SOURCE_CONFIG = {
  builtin: { label: '内置', labelEn: 'Built-in', labelJa: '組み込み', color: 'var(--ink-3)', bg: 'var(--sunken)' },
  global: { label: '全局', labelEn: 'Global', labelJa: '全体', color: 'var(--color-info)', bg: 'color-mix(in srgb, var(--color-info) 10%, transparent)' },
  project: { label: '项目', labelEn: 'Project', labelJa: 'プロジェクト', color: 'var(--ok)', bg: 'color-mix(in srgb, var(--color-success) 10%, transparent)' },
} as const

type PromptDraft = { systemRole: string; taskGuidance: string }
type SaveNotice = { type: 'success' | 'error'; msg: string }
type PromptEdits = {
  scope: string
  expanded: string | null
  drafts: ReadonlyMap<string, PromptDraft>
  notice: SaveNotice | null
}

const sameDraft = (a: PromptDraft, b: PromptDraft) => a.systemRole === b.systemRole && a.taskGuidance === b.taskGuidance

const PROMPT_META: Record<string, { name: readonly [string, string]; description: readonly [string, string] }> = {
  planning_material_character_extraction: { name: ['Planning material character extraction', '創作資料から人物を抽出'], description: ['Extract character candidates from explicit author material', '作者が示した元資料から、確認が必要な人物候補を抽出します。'] },
  edit_selected_text: { name: ['Selected-text editing', '選択した本文の編集'], description: ['Refine, expand, or rewrite selected story prose', '作者の指示に従い、選択した本文を推敲したり、書き足したり、書き直したりします。'] },
  generate_novel_config_field: { name: ['Single configuration field', '作品設定の1項目を生成'], description: ['Complete one novel setting from existing author facts', '作者がすでに決めた設定に基づき、作品設定を1項目補います。'] },
  generate_global_config: { name: ['Full configuration', '作品全体の設定を生成'], description: ['Generate a complete novel configuration from a short idea', '一言のアイデアから、作品全体の設定を JSON 形式で生成します。'] },
  premise: { name: ['Story premise', '物語の前提'], description: ['Distill the central hook and chain of conflicts', '物語の構成の第1段階として、作品の核となる魅力と対立の連鎖を短い前提にまとめます。'] },
  character_dynamics: { name: ['Character map', '人物相関図'], description: ['Build character arcs, relationships, and conflicts', '物語の構成の第2段階として、主要人物の関係と成長の軌跡を描きます。'] },
  world_building: { name: ['World building', '世界観の構築'], description: ['Build a world matrix that naturally creates conflict', '物語の構成の第3段階として、世界の仕組みそのものから対立が生まれるように世界観を組み立てます。'] },
  synopsis: { name: ['Plot synopsis', 'プロットの大筋'], description: ['Combine the architecture into a structured plot outline', '物語の構成の第4段階として、これまでの要素をまとめ、作者が選んだ構成に沿ってプロットの大筋を作ります。'] },
  chapter_blueprint: { name: ['Chapter blueprint', '章のブループリントを一括生成'], description: ['Plan the complete sequence of chapter-level events', '作品全体の構成をもとに、全章の詳細なブループリントを一度に生成します。'] },
  chapter_blueprint_chunk: { name: ['Blueprint segment', '章のブループリントを続けて生成'], description: ['Plan a selected range of chapter-level events', '既存の目次に沿って、後続の章のブループリントを分割して生成できます。'] },
  first_chapter_draft: { name: ['First chapter draft', '第1章の草稿'], description: ['Generate the complete first chapter', '第1章の本文を最初から最後まで生成します。'] },
  next_chapter_draft: { name: ['Next chapter draft', '後続の章の草稿'], description: ['Generate the next chapter from context and its blueprint', 'これまでの文脈と章のブループリントに基づき、続きの章を生成します。'] },
  refine_chapter: { name: ['Chapter revision', '章の推敲'], description: ['Improve a draft for clarity, craft, and impact', '事実と語りの意図を保ちながら、章の文章を磨きます。'] },
  consistency_check: { name: ['Consistency review', '一貫性のレビュー'], description: ['Check a chapter for continuity and consistency issues', '章の内容に矛盾がないかを確認します。'] },
  analyze_writing_style: { name: ['Style analysis', '文体分析'], description: ['Extract an actionable style profile from sample text', '本文のサンプルから文体の特徴を抽出し、その文体で書くための指針にまとめます。'] },
  refine_from_review: { name: ['Review-driven revision', 'レビューに基づく改稿'], description: ['Revise a draft using findings from a review report', 'レビューレポートで指摘された箇所を草稿で修正します。'] },
  generate_chapter_notes: { name: ['Chapter notes', '章の要点を生成'], description: ['Extract continuity notes from a completed chapter', '定稿後に、プロット上の出来事、人物の変化、新しい設定、伏線、次への引きを章の要点として整理します。'] },
  update_character_cards: { name: ['Character state update', '人物カードの状態を更新'], description: ['Update character records from chapter facts', '定稿後に章の内容を分析し、変化した人物の currentState を JSON で返して人物カードを自動更新します。'] },
  infer_novel_config: { name: ['Infer novel configuration', '既存の本文から作品全体の設定を推定'], description: ['Infer a configuration from imported prose', '旧作の続きを書くために、ナレッジベースにある本文の抜粋から、作品設定、4段階の物語の構成、主要人物のカードを復元します。'] },
  extract_initial_characters: { name: ['Extract initial characters', '初期の人物カードを抽出'], description: ['Extract initial character records from imported material', '物語の構成ができた段階で人物相関図のテキストから構造化データを抽出し、人物カードの JSON ファイルを自動作成します。'] },
  infer_single_chapter_blueprint: { name: ['Infer chapter blueprint', '本文から1章分のブループリントを推定'], description: ['Infer a chapter blueprint from existing prose', '旧作をインポートする際に、既存の章の本文をもとに、その章の詳細なブループリントを復元します。'] },
  infer_novel_config_with_vectors: { name: ['Infer configuration from samples', 'ベクトル検索で設定の推定精度を向上'], description: ['Infer a configuration from retrieved source excerpts', 'ベクトル検索で関連する本文を抜き出し、作品全体の設定をより正確に推定します。'] },
}

export default function PromptSettings() {
  const text = useLocaleStore(s => s.text)
  const project = useProjectStore((s) => s.currentProject)
  const projectId = project?.id ?? null
  const projectPath = project?.path ?? null
  const projectLease = project?.sessionLease ?? null
  const projectSession = projectId && projectPath && projectLease
    ? captureProjectSession({ id: projectId, path: projectPath, sessionLease: projectLease })
    : null
  const projectWritingLanguage = resolveWritingLanguage(project?.novelConfig.writingLanguage)
  const [languageSelection, setLanguageSelection] = useState<{
    projectId: string | null
    writingLanguage: WritingLanguage
  }>({ projectId: projectId ?? null, writingLanguage: projectWritingLanguage })
  const editingLanguage = languageSelection.projectId === (projectId ?? null)
    ? languageSelection.writingLanguage
    : projectWritingLanguage
  const scope = `${projectSession?.projectId ?? 'no-project'}:${projectSession?.leaseId ?? 'no-lease'}:${editingLanguage}`
  const [edits, setEdits] = useState<PromptEdits>({ scope, expanded: null, drafts: new Map(), notice: null })
  if (edits.scope !== scope) setEdits({ scope, expanded: edits.expanded, drafts: new Map(), notice: null })
  const settledDrafts = useRef<PromptDraft[]>([])
  const [globalLoadError, setGlobalLoadError] = useState<string | null>(null)
  const [projectLoadError, setProjectLoadError] = useState<{
    projectId: string
    leaseId: string
    message: string
  } | null>(null)

  const [reloads, setReloads] = useState(0)
  const [view, setView] = useState<{
    projectId: string | null
    leaseId: string | null
    writingLanguage: WritingLanguage
    prompts: ReadonlyMap<string, ResolvedPrompt>
  } | null>(null)

  useLayoutEffect(() => {
    const session = projectId && projectPath && projectLease
      ? captureProjectSession({ id: projectId, path: projectPath, sessionLease: projectLease })
      : null
    let disposed = false
    void promptCatalog.list(session ?? undefined, editingLanguage).then((listing) => {
      if (disposed || (session && !isProjectSessionCurrent(session))) return
      flushSync(() => {
        setGlobalLoadError(listing.globalError === undefined
          ? null
          : text('全局提示词加载失败，创作流程已停止使用未确认的配置', 'Global prompts could not be loaded; generation will not use an unverified configuration', '全体のプロンプトを読み込めませんでした。執筆工程では未確認の設定の使用を停止しました。'))
        setProjectLoadError(session && listing.projectError !== undefined
          ? {
              projectId: session.projectId,
              leaseId: session.leaseId,
              message: text('项目提示词加载失败，创作流程已停止使用未确认的配置', 'Project prompts could not be loaded; generation will not use an unverified configuration', 'プロジェクトのプロンプトを読み込めませんでした。執筆工程では未確認の設定の使用を停止しました。'),
            }
          : null)
        setView({
          projectId,
          leaseId: projectLease,
          writingLanguage: editingLanguage,
          prompts: new Map(listing.prompts.map((resolved) => [resolved.template.key, resolved])),
        })
        const settled = settledDrafts.current
        settledDrafts.current = []
        if (settled.length > 0) {
          setEdits((prev) => {
            const kept = [...prev.drafts].filter(([, draft]) => !settled.includes(draft))
            return kept.length === prev.drafts.size ? prev : { ...prev, drafts: new Map(kept) }
          })
        }
      })
    })
    return () => { disposed = true }
  }, [editingLanguage, projectId, projectLease, projectPath, reloads, text])

  const prompts = view?.projectId === projectId && view.leaseId === projectLease && view.writingLanguage === editingLanguage
    ? view.prompts
    : null

  const editableTemplates = BUILTIN_PROMPTS
    .filter((template) => EDITABLE_PROMPT_KEYS.includes(template.key))
    .map((template) => getBuiltinPromptTemplate(template.key, editingLanguage) ?? template)

  const rows = editableTemplates.map((builtinTemplate) => {
    const resolved = prompts?.get(builtinTemplate.key)
    const source = resolved?.source
    const currentTemplate = resolved && resolved.source !== 'builtin' ? resolved.template : builtinTemplate
    const effective: PromptDraft = {
      systemRole: currentTemplate.systemRole ?? '',
      taskGuidance: currentTemplate.taskGuidance ?? (source === 'builtin' ? '' : currentTemplate.content),
    }
    return { builtinTemplate, source, effective, draft: edits.drafts.get(builtinTemplate.key) ?? null }
  })

  useUnsavedSettings(rows.some(({ draft, effective }) => draft !== null && !sameDraft(draft, effective)))

  const handleToggle = (key: string) => {
    setEdits((prev) => ({ ...prev, expanded: prev.expanded === key ? null : key, notice: null }))
  }

  const settle = (submitted: PromptDraft | null) => {
    if (submitted) settledDrafts.current.push(submitted)
    setReloads((count) => count + 1)
  }

  return (
    <div className="space-y-2">
      {globalLoadError && (
        <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 text-[var(--danger)] border border-red-500/20">
          <AlertTriangle size={13} className="inline mr-1" />
          {globalLoadError}
        </div>
      )}
      {projectLoadError
        && projectLoadError.projectId === projectSession?.projectId
        && projectLoadError.leaseId === projectSession.leaseId && (
        <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 text-[var(--danger)] border border-red-500/20">
          <AlertTriangle size={13} className="inline mr-1" />
          {projectLoadError.message}
        </div>
      )}
      <div
        className="flex items-start gap-2 px-3 py-2.5 rounded-lg text-xs mb-4"
        style={{ backgroundColor: 'var(--sunken)', color: 'var(--ink-3)' }}
      >
        <span className="flex-shrink-0 mt-0.5" style={{ color: 'var(--ink-3)' }}>{text('提示', 'Note', 'ヒント')}</span>
        <span>
          {text('自定义提示词仅修改 AI 的创作指导策略，输出格式约束（如 JSON schema）会自动追加，不受自定义影响。支持两级覆盖：全局（所有小说生效）和项目（仅当前小说生效）。', 'Custom prompts change AI writing guidance only. Output constraints such as JSON schemas are appended automatically. Overrides can be global for all novels or project-specific.', 'カスタムプロンプトで変更できるのはAIへの執筆指示で、出力形式の制約（JSON schema など）は自動で追加されます。すべての作品に適用する全体設定と、この作品だけに適用するプロジェクト設定を使えます。')}
        </span>
      </div>

      <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-[var(--rule)]">
        <span>
          <span className="block text-xs font-medium text-[var(--ink)]">
            {text('编辑的写作语言', 'Writing language to edit', '編集対象の執筆言語')}
          </span>
          <span className="block text-[0.68rem] text-[var(--ink-3)]">
            {text('中英文覆盖独立保存，不会互相串用。', 'Chinese and English overrides are stored independently.', '中国語と英語のカスタム設定は言語ごとに保存し、それぞれの言語にだけ適用します。')}
          </span>
        </span>
        <select
          value={editingLanguage}
          onChange={(event) => {
            const writingLanguage = event.target.value as WritingLanguage
            leaveSettings(() => setLanguageSelection({ projectId: projectId ?? null, writingLanguage }), undefined, 'switch-language')
          }}
          className={cn("rounded-md px-2.5 py-1.5 text-xs bg-[var(--paper)] text-[var(--ink)] border border-[var(--rule)]", SETTINGS_FIELD)}
          aria-label={text('编辑的写作语言', 'Writing language to edit', '編集対象の執筆言語')}
        >
          <option value="zh-CN">{text('简体中文', 'Chinese (Simplified)', '中国語（簡体字）')}</option>
          <option value="en-US">English</option>
        </select>
      </label>

      {rows.map(({ builtinTemplate, source, effective, draft }) => {
        const key = builtinTemplate.key
        const isExpanded = edits.expanded === key
        const notify = (notice: SaveNotice | null) => {
          setEdits((prev) => (prev.scope === scope && prev.expanded === key ? { ...prev, notice } : prev))
          if (notice) setTimeout(() => setEdits((prev) => (prev.notice === notice ? { ...prev, notice: null } : prev)), 3000)
        }

        return (
          <TemplateItem
            key={`${scope}:${key}`}
            builtinTemplate={builtinTemplate}
            source={source}
            effective={effective}
            draft={draft}
            isExpanded={isExpanded}
            saveResult={isExpanded ? edits.notice : null}
            onEdit={(change) => setEdits((prev) => (prev.scope === scope
              ? { ...prev, drafts: new Map(prev.drafts).set(key, { ...(prev.drafts.get(key) ?? effective), ...change }) }
              : prev))}
            setSaveResult={notify}
            onToggle={() => handleToggle(key)}
            projectSession={projectSession}
            writingLanguage={editingLanguage}
            onSaved={settle}
          />
        )
      })}
    </div>
  )
}

function TemplateItem({
  builtinTemplate,
  source,
  effective,
  draft,
  isExpanded,
  saveResult,
  onEdit: edit,
  setSaveResult,
  onToggle,
  projectSession,
  writingLanguage,
  onSaved,
}: {
  builtinTemplate: PromptTemplate
  source: PromptSource | undefined
  effective: PromptDraft
  draft: PromptDraft | null
  isExpanded: boolean
  saveResult: SaveNotice | null
  onEdit: (change: Partial<PromptDraft>) => void
  setSaveResult: (notice: SaveNotice | null) => void
  onToggle: () => void
  projectSession: ProjectSessionContext | null
  writingLanguage: WritingLanguage
  onSaved: (submitted: PromptDraft | null) => void
}) {
  const text = useLocaleStore(s => s.text)
  const [saving, setSaving] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const editRole = draft?.systemRole ?? effective.systemRole
  const editGuidance = draft?.taskGuidance ?? effective.taskGuidance

  const meta = PROMPT_META[builtinTemplate.key]
  const sourceConf = source && SOURCE_CONFIG[source]

  const insertVariable = (varName: string) => {
    const textarea = textareaRef.current
    if (!textarea) return
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const text = `{{${varName}}}`
    const newContent = editGuidance.slice(0, start) + text + editGuidance.slice(end)
    edit({ taskGuidance: newContent })
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(start + text.length, start + text.length)
    })
  }

  const handleSaveGlobal = async () => {
    const submitted = draft
    setSaving(true)
    setSaveResult(null)
    const template: PromptTemplate = {
      ...builtinTemplate,
      writingLanguage,
      systemRole: editRole,
      taskGuidance: editGuidance,
    }
    delete (template as Partial<PromptTemplate>).systemSuffix
    const ok = await saveCustomPrompt(template)
    setSaving(false)
    setSaveResult(ok ? { type: 'success', msg: text('已保存到全局配置', 'Saved to global settings', '全体設定に保存しました。') } : { type: 'error', msg: text('保存失败', 'Save failed', '保存できませんでした。') })
    if (ok) onSaved(submitted)
  }

  const handleSaveProject = async () => {
    if (!projectSession || !isProjectSessionCurrent(projectSession)) return
    const operationSession = projectSession
    const submitted = draft
    setSaving(true)
    setSaveResult(null)
    const template: PromptTemplate = {
      ...builtinTemplate,
      writingLanguage,
      systemRole: editRole,
      taskGuidance: editGuidance,
    }
    delete (template as Partial<PromptTemplate>).systemSuffix
    const ok = await saveProjectCustomPrompt(operationSession, template)
    if (!isProjectSessionCurrent(operationSession)) return
    setSaving(false)
    setSaveResult(ok ? { type: 'success', msg: text('已保存到当前项目', 'Saved to this project', 'このプロジェクトに保存しました。') } : { type: 'error', msg: text('保存失败', 'Save failed', '保存できませんでした。') })
    if (ok) onSaved(submitted)
  }

  const handleReset = async () => {
    const operationSession = projectSession
    const submitted = draft
    setSaving(true)
    setSaveResult(null)
    if (operationSession) {
      if (!isProjectSessionCurrent(operationSession)) return
      const projectDeleted = await deleteProjectCustomPrompt(operationSession, builtinTemplate.key, writingLanguage)
      if (!isProjectSessionCurrent(operationSession)) return
      if (!projectDeleted) {
        setSaving(false)
        setSaveResult({ type: 'error', msg: text('恢复默认失败', 'Could not restore the default', 'デフォルトに戻せませんでした。') })
        return
      }
    }
    const globalDeleted = await deleteCustomPrompt(builtinTemplate.key, writingLanguage)
    if (operationSession && !isProjectSessionCurrent(operationSession)) return
    if (!globalDeleted) {
      setSaving(false)
      setSaveResult({ type: 'error', msg: text('恢复默认失败', 'Could not restore the default', 'デフォルトに戻せませんでした。') })
      if (operationSession) onSaved(null)
      return
    }
    setSaving(false)
    setSaveResult({ type: 'success', msg: text('已恢复为内置默认', 'Restored built-in default', '組み込みのデフォルト設定に戻しました。') })
    onSaved(submitted)
  }

  return (
    <div
      className="rounded-[var(--radius-panel)] overflow-hidden transition-colors"
      style={{
        border: `1px solid ${isExpanded ? 'var(--accent)' : 'var(--rule)'}`,
        backgroundColor: 'var(--paper)',
      }}
    >
      <button
        className="w-full flex items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-[var(--sunken)] outline-none focus:outline-none"
        onClick={onToggle}
      >
        {isExpanded ? (
          <ChevronDown size={14} style={{ color: 'var(--ink-3)', flexShrink: 0 }} />
        ) : (
          <ChevronRight size={14} style={{ color: 'var(--ink-3)', flexShrink: 0 }} />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              {text(builtinTemplate.name, meta?.name[0] ?? builtinTemplate.name, meta?.name[1] ?? builtinTemplate.name)}
            </span>
            {sourceConf && (
              <span
                className="text-[0.65rem] px-1.5 py-0.5 rounded-full font-medium flex-shrink-0"
                style={{ color: sourceConf.color, backgroundColor: sourceConf.bg }}
              >
                {text(sourceConf.label, sourceConf.labelEn, sourceConf.labelJa)}
              </span>
            )}
          </div>
          <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--ink-3)' }}>
            {text(builtinTemplate.description, meta?.description[0] ?? builtinTemplate.description, meta?.description[1] ?? builtinTemplate.description)}
          </p>
        </div>
      </button>

      {isExpanded && source && (
        <div className="px-4 pb-4 space-y-3" style={{ borderTop: '1px solid var(--rule)' }}>
          <div className="pt-3">
            <p className="text-[0.68rem] font-medium mb-1.5" style={{ color: 'var(--ink-3)' }}>
              {text('可用变量（点击插入到光标位置）', 'Available variables (click to insert)', '使用できる変数（クリックしてカーソル位置に挿入）')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(builtinTemplate.variables).map(([varName, desc]) => {
                const englishDescription = getPromptVariableDescription(builtinTemplate, varName, 'en-US')
                const japaneseDescription = PROMPT_VARIABLE_DESCRIPTIONS_JA[varName] ?? englishDescription
                return (
                  <button
                    key={varName}
                    onClick={() => insertVariable(varName)}
                    title={text(desc, englishDescription, japaneseDescription)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.68rem] transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] outline-none focus:outline-none"
                    style={{
                      backgroundColor: 'var(--sunken)',
                      color: 'var(--ink-2)',
                      border: '1px solid var(--rule)',
                    }}
                  >
                    <code className="font-mono">{`{{${varName}}}`}</code>
                    <span className="opacity-60 max-w-[120px] truncate">{text(desc, englishDescription, japaneseDescription)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <label className="block">
            <span className="block text-[0.68rem] font-medium mb-1.5 text-[var(--ink-3)]">
              {text('创作角色定位', 'Creative role', '執筆時のAIの役割')}
            </span>
            <textarea
              value={editRole}
              onChange={(event) => edit({ systemRole: event.target.value })}
              className={cn("w-full rounded-lg px-3 py-2.5 text-xs resize-y outline-none focus:border-[var(--accent)]", SETTINGS_AREA)}
              style={{
                backgroundColor: 'var(--paper)',
                color: 'var(--ink)',
                border: '1px solid var(--rule)',
                minHeight: '84px',
                lineHeight: 1.6,
              }}
              spellCheck={false}
            />
          </label>

          <div>
            <p className="text-[0.68rem] font-medium mb-1.5 text-[var(--ink-3)]">
              {text('补充创作指导', 'Additional creative guidance', '執筆への追加指示')}
            </p>
            <textarea
              ref={textareaRef}
              aria-label={text('补充创作指导', 'Additional creative guidance', '執筆への追加指示')}
              value={editGuidance}
              onChange={(e) => edit({ taskGuidance: e.target.value })}
              placeholder={text('例如：优先通过角色行动体现冲突，避免概括式说明。', 'For example: reveal conflict through character action instead of summary.', '例：対立は人物の行動で描き、要約だけで説明しない。')}
              className={cn("w-full rounded-lg px-3 py-2.5 text-xs font-mono resize-y outline-none focus:outline-none", SETTINGS_AREA)}
              style={{
                backgroundColor: 'var(--paper)',
                color: 'var(--ink)',
                border: '1px solid var(--rule)',
                minHeight: '140px',
                maxHeight: '500px',
                lineHeight: 1.6,
                transition: 'border-color 0.15s ease',
              }}
              onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent)' }}
              onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--rule)' }}
              spellCheck={false}
            />
          </div>


          <div className="flex items-center gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveGlobal}
              disabled={saving}
              title={text('保存到全局配置（所有小说生效）', 'Save globally for all novels', '全体設定に保存（すべての作品に適用）')}
            >
              <Globe size={12} />
              {text('保存到全局', 'Save globally', '全体設定に保存')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveProject}
              disabled={saving || !projectSession}
              title={projectSession ? text('保存到当前项目（仅此小说生效）', 'Save for this project only', 'このプロジェクトに保存（この作品にのみ適用）') : text('请先打开一个项目', 'Open a project first', '先にプロジェクトを開いてください。')}
            >
              <FolderOpen size={12} />
              {text('保存到项目', 'Save to project', 'プロジェクトに保存')}
            </Button>
            <Button
              variant="text"
              size="sm"
              onClick={handleReset}
              disabled={saving || source === 'builtin'}
              title={text('恢复为内置默认版本', 'Restore built-in default', '組み込みのデフォルト設定に戻す')}
            >
              <RotateCcw size={12} />
              {text('恢复默认', 'Restore default', 'デフォルトに戻す')}
            </Button>
          </div>

          {saveResult && (
            <div
              className={cn(
                'text-xs px-3 py-1.5 rounded-lg',
                saveResult.type === 'success'
                  ? 'bg-green-500/10 text-[var(--ok)] border border-green-500/20'
                  : 'bg-red-500/10 text-[var(--danger)] border border-red-500/20'
              )}
            >
              {saveResult.type === 'success'
                ? <CheckCircle2 size={13} className="inline mr-1" />
                : <XCircle size={13} className="inline mr-1" />}
              {saveResult.msg}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
