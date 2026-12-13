import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Download, FileText, FolderOpen, Link2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import {
  MAX_WRITING_SKILL_BYTES,
  WRITING_SKILL_STAGES,
  type LocalWritingSkillInspection,
  type LocalWritingSkillSourceKind,
  type RemoteWritingSkillInspection,
  type WritingSkillStage,
} from '../../shared/writing-skills'
import type { LocalizedText } from '../../i18n/core'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { ipc } from '../../services/ipc-client'
import { skillRegistry, type LoadedSkill } from '../../services/agent/skill-registry'
import {
  loadWritingSkillBindings,
  saveWritingSkillBinding,
} from '../../services/agent/writing-skill-bindings'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { NativeSelect } from '../ui/NativeSelect'
import { confirm as confirmAction } from '../ui/Confirm'
import ProjectSettingsLock from './ProjectSettingsLock'
import { useUnsavedSettings } from './unsaved-settings'
import { authorError, displayedErrorMessage, resultFailure, titledFallback } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import { SETTINGS_FIELD } from './settings-field'
import { cn } from '../../lib/utils'

const STAGE_COPY: Record<WritingSkillStage, readonly [string, string, string]> = {
  planning: ['设定与规划', 'Planning', '設定と計画'],
  drafting: ['章节正文', 'Chapter drafting', '章の本文'],
  review: ['AI 审稿', 'AI review', 'AIレビュー'],
  refinement: ['修稿与定稿前润色', 'Revision and pre-final polish', '改稿と定稿前の推敲'],
}

const SOURCE_COPY = {
  builtin: ['内置', 'Built-in', '組み込み'],
  user: ['用户', 'User', 'ユーザー'],
  project: ['项目', 'Project', 'プロジェクト'],
} as const

const LOCAL_SOURCE_COPY: Record<LocalWritingSkillSourceKind, readonly [string, string, string]> = {
  folder: ['本机文件夹', 'Local folder', 'ローカルフォルダー'],
  file: ['本机文件', 'Local file', 'ローカルファイル'],
}

const REASON_COPY: Record<string, readonly [string, string, string]> = {
  'relative-reference': ['引用了未随 Skill 提供的文件', 'References files that are not included with the skill', 'Skill に含まれないファイルへの参照'],
  'script-dependency': ['依赖脚本', 'Requires scripts', 'スクリプトへの依存'],
  'hook-dependency': ['依赖 hook', 'Requires hooks', 'hook への依存'],
  'subagent-dependency': ['依赖子代理', 'Requires subagents', 'サブエージェントへの依存'],
  'tool-dependency': ['依赖工具调用', 'Requires tool calls', 'ツール呼び出しへの依存'],
  'content-too-large': ['内容超过 64 KiB', 'Content exceeds 64 KiB', '64 KiBを超える内容'],
  'bundle-damaged': ['安装的附带文件缺失或已被改动，请卸载后重新导入', 'Installed reference files are missing or changed; uninstall and import the skill again', 'インストールした付属ファイルが見つからないか、変更されています。アンインストールしてから再度インポートしてください。'],
}

const BUILTIN_SKILL_COPY: Record<string, { name: readonly [string, string]; description: readonly [string, string] }> = {
  'builtin:long-form-continuity': {
    name: ['Long-form Continuity and Scene Progression', '長編の連続性と場面展開'],
    description: ['Preserves author facts, causal chains, character state, and foreshadowing progress during planning and drafting.', '計画と執筆で、作者が定めた事実、因果関係、人物の状態、伏線の進み具合を保ちます。'],
  },
  'builtin:natural-prose-refinement': {
    name: ['Natural Prose Refinement', '自然な文章への推敲'],
    description: ['Reduces formulaic phrasing during revision so actions, sensory details, and sentence rhythm serve the characters and scene.', '改稿で型どおりの表現を減らし、人物や場面に合った動作、感覚描写、文のリズムに整えます。'],
  },
  'builtin:review-chapter': {
    name: ['Chapter Review', '章のレビュー'],
    description: ['Reviews a chapter for plot logic, character consistency, pacing, foreshadowing, and prose quality.', '指定した章のプロットの筋道、人物の一貫性、テンポ、伏線のつながりなどを総合的に確認します。'],
  },
  'builtin:brainstorm': {
    name: ['Creative Brainstorming', 'アイデアの発想'],
    description: ['Generates multiple creative directions and ideas for a chosen topic.', '指定したテーマについてブレインストーミングを行い、複数の方向性やアイデアを提案します。'],
  },
  'builtin:character-analysis': {
    name: ['Character Analysis', '人物分析'],
    description: ['Analyzes a character\'s personality, motivation, arc, and relationships in depth.', '指定した人物の性格、動機、成長の軌跡、人間関係を掘り下げます。'],
  },
  'builtin:continuity-check': {
    name: ['Continuity Check', '連続性のチェック'],
    description: ['Checks the novel for continuity and setting inconsistencies, contradictions, and omissions.', '作品の設定と展開の一貫性を確認し、矛盾や抜けを見つけます。'],
  },
  'builtin:writing-coach': {
    name: ['Writing Coach', '執筆コーチ'],
    description: ['Provides professional writing guidance and suggestions for improving prose.', '執筆技法を指導し、文章を磨くための具体的な改善案を示します。'],
  },
}

type Bindings = Partial<Record<WritingSkillStage, string>>

type SkillCandidate =
  | { origin: 'github'; inspection: RemoteWritingSkillInspection }
  | { origin: 'local'; inspection: LocalWritingSkillInspection }

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`
}

function skillLabel(skill: LoadedSkill): string {
  return skill.metadata.displayName ?? skill.metadata.name
}

function localizedSkillLabel(skill: LoadedSkill, text: LocalizedText): string {
  const copy = BUILTIN_SKILL_COPY[skill.skillId]
  return copy ? text(skillLabel(skill), copy.name[0], copy.name[1]) : skillLabel(skill)
}

function localizedSkillDescription(skill: LoadedSkill, text: LocalizedText): string {
  const copy = BUILTIN_SKILL_COPY[skill.skillId]
  return copy ? text(skill.metadata.description, copy.description[0], copy.description[1]) : skill.metadata.description
}

function stageCopy(text: LocalizedText, stage: WritingSkillStage): string {
  const copy = STAGE_COPY[stage]
  return text(copy[0], copy[1], copy[2])
}

function CandidateCard({ candidate, busy, onInstall }: {
  candidate: SkillCandidate
  busy: boolean
  onInstall: () => void
}) {
  const text = useLocaleStore(state => state.text)
  const { inspection } = candidate
  const local = candidate.origin === 'local' ? candidate.inspection : null
  const sourceLabel = local
    ? text(`${LOCAL_SOURCE_COPY[local.sourceKind][0]} ${local.sourceName}`, `${LOCAL_SOURCE_COPY[local.sourceKind][1]} ${local.sourceName}`, `${LOCAL_SOURCE_COPY[local.sourceKind][2]} ${local.sourceName}`)
    : 'GitHub'
  return (
    <div role="group" aria-label={text('待安装的 Skill', 'Skill to install', 'インストール予定の Skill')} className="rounded-[var(--radius-panel)] border border-[var(--rule)] bg-[var(--paper)] px-4 py-3">
      <div className="flex items-start gap-3">
        {inspection.compatible
          ? <ShieldCheck size={17} aria-hidden className="mt-0.5 shrink-0 text-[var(--ok)]" />
          : <AlertTriangle size={17} aria-hidden className="mt-0.5 shrink-0 text-[var(--warn)]" />}
        <div className="min-w-0 flex-1">
          <div className="break-words text-sm font-medium text-[var(--ink)]">{inspection.metadata.name}</div>
          <p className="mt-0.5 break-words text-xs leading-5 text-[var(--ink-3)]">{inspection.metadata.description}</p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--ink-2)]">
            <span>{text('来源', 'Source', '提供元')}: {sourceLabel}</span>
            <span>{text('建议阶段', 'Suggested stage', '推奨工程')}: {stageCopy(text, inspection.suggestedStage)}</span>
            <span>{text('语言', 'Language', '言語')}: {inspection.metadata.language}</span>
            <span>{text('大小', 'Size', 'サイズ')}: {formatBytes(inspection.utf8Bytes)}</span>
          </div>
          {local && local.bundledFiles.length > 0 && (
            <p className="mt-2 break-words text-xs leading-5 text-[var(--ink-2)]">
              {text('并入提示词', 'Merged into the prompt', 'プロンプトに含めるファイル')}: {local.bundledFiles.join(text('、', ', ', '、'))}
            </p>
          )}
          {local && local.unbundledReferences.length > 0 && (
            <p className="mt-1 break-words text-xs leading-5 text-[var(--ink-3)]">
              {text(
                `SKILL.md 引用了这些文件，但它们不会随 Skill 安装，模型看不到：${local.unbundledReferences.join('、')}`,
                `SKILL.md links to these files, but they are not installed with the skill and the model cannot see them: ${local.unbundledReferences.join(', ')}`,
                `${local.unbundledReferences.join('、')}は SKILL.md の参照先ですが、インストールされないためモデルからは見えません。`,
              )}
            </p>
          )}
          {local && local.skippedFiles.length > 0 && (
            <p className="mt-1 break-words text-xs leading-5 text-[var(--ink-3)]">
              {text(
                `不会安装（写作流程只读取提示词，用不到这些文件）：${local.skippedFiles.join('、')}`,
                `Not installed (writing workflows only read the prompt and cannot use these files): ${local.skippedFiles.join(', ')}`,
                `執筆工程ではプロンプトだけを読み取るため、${local.skippedFiles.join('、')}はインストールしません。`,
              )}
            </p>
          )}
          {!inspection.compatible && (
            <p role="alert" className="mt-2 text-xs leading-5 text-[var(--warn)]">
              {inspection.reasons.map((reason) => {
                const copy = REASON_COPY[reason]
                return copy ? text(copy[0], copy[1], copy[2]) : reason
              }).join(text('；', '; ', '、'))}
              {local?.sourceKind === 'file' && inspection.reasons.includes('relative-reference') && text(
                '。如果 Skill 附带 references 文件，请改用「选择文件夹」导入整个 Skill。',
                '. If the skill ships reference files, use Choose folder to import the whole skill.',
                '。参照ファイルが付属する場合は、「フォルダーを選択」から Skill 全体をインポートしてください。',
              )}
            </p>
          )}
        </div>
        <Button variant="primary" size="sm" onClick={onInstall} disabled={busy || !inspection.compatible}>
          <Download size={13} aria-hidden />
          {text('确认安装', 'Confirm install', 'インストールを確定')}
        </Button>
      </div>
    </div>
  )
}

export default function SkillSettings() {
  const text = useLocaleStore(state => state.text)
  const project = useProjectStore(state => state.currentProject)
  const projectSession = useMemo(() => projectSessionContextFromProject(project), [project])
  const [skills, setSkills] = useState<LoadedSkill[]>([])
  const [stored, setStored] = useState<{ session: ProjectSessionContext | null; bindings: Bindings }>({ session: null, bindings: {} })
  const bindings = sameProjectSessionContext(stored.session, projectSession) ? stored.bindings : {}
  const setBindings = (session: ProjectSessionContext, next: Bindings | ((previous: Bindings) => Bindings)) => {
    if (!sameProjectSessionContext(session, projectSessionContextFromProject(useProjectStore.getState().currentProject))) return
    setStored(previous => ({
      session,
      bindings: typeof next === 'function' ? next(sameProjectSessionContext(previous.session, session) ? previous.bindings : {}) : next,
    }))
  }
  const [sourceUrl, setSourceUrl] = useState('')
  const [candidate, setCandidate] = useState<SkillCandidate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useUnsavedSettings(sourceUrl.trim() !== '' || candidate !== null)

  const reload = async (session: ProjectSessionContext | null = projectSession) => {
    try {
      await skillRegistry.loadAll()
    } finally {
      setSkills(skillRegistry.listAll())
    }
    if (session) {
      const loaded = await loadWritingSkillBindings(session)
      setBindings(session, loaded.bindings)
    }
  }

  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        await skillRegistry.loadAll()
        if (disposed) return
        setSkills(skillRegistry.listAll())
        if (projectSession) {
          const loaded = await loadWritingSkillBindings(projectSession)
          if (!disposed) setBindings(projectSession, loaded.bindings)
        }
      } catch (cause) {
        if (!disposed) {
          setSkills(skillRegistry.listAll())
          setError(displayedErrorMessage(currentInterfaceLocale(), cause))
        }
      }
    })()
    return () => { disposed = true }
  }, [projectSession])

  const inspectSource = async () => {
    setBusy(true)
    setError(null)
    setCandidate(null)
    try {
      const result = await ipc.invoke('skills:inspect-github', sourceUrl.trim())
      if (!result.success || !result.inspection) throw authorError(currentInterfaceLocale(), titledFallback(note('Skill 检查失败', 'Skill inspection failed.', 'Skill のチェックに失敗しました。'), resultFailure(result)))
      setCandidate({ origin: 'github', inspection: result.inspection })
    } catch (cause) {
      setError(displayedErrorMessage(currentInterfaceLocale(), cause))
    } finally {
      setBusy(false)
    }
  }

  const pickLocal = async (kind: LocalWritingSkillSourceKind) => {
    setBusy(true)
    setError(null)
    try {
      const result = await ipc.invoke('skills:pick-local', kind)
      if (result.success && result.cancelled) return
      setCandidate(null)
      if (!result.success || !result.inspection) throw authorError(currentInterfaceLocale(), titledFallback(note('Skill 检查失败', 'Skill inspection failed.', 'Skill のチェックに失敗しました。'), resultFailure(result)))
      setCandidate({ origin: 'local', inspection: result.inspection })
    } catch (cause) {
      setError(displayedErrorMessage(currentInterfaceLocale(), cause))
    } finally {
      setBusy(false)
    }
  }

  const installCandidate = async () => {
    if (!candidate?.inspection.compatible) return
    const { inspection } = candidate
    if (!await confirmAction(text(
      `确认把“${inspection.metadata.name}”安装到全局写作 Skill 库？安装时会重新读取并核对内容。`,
      `Install “${inspection.metadata.name}” in the global writing skill library? Its content will be read again and verified.`,
      `「${inspection.metadata.name}」を全体の執筆 Skill ライブラリにインストールしますか？インストール時に内容を再読み込みして照合します。`,
    ), { title: text('安装写作 Skill', 'Install writing skill', '執筆 Skill をインストール') })) return
    setBusy(true)
    setError(null)
    try {
      const result = candidate.origin === 'local'
        ? await ipc.invoke('skills:install-local', candidate.inspection.candidateId)
        : await ipc.invoke('skills:install-github', candidate.inspection.sourceUrl)
      if (!result.success) throw authorError(currentInterfaceLocale(), titledFallback(note('Skill 安装失败', 'Skill installation failed.', 'Skill をインストールできませんでした。'), resultFailure(result)))
      await reload()
      setCandidate(null)
      if (candidate.origin === 'github') setSourceUrl('')
    } catch (cause) {
      setCandidate(null)
      setError(displayedErrorMessage(currentInterfaceLocale(), cause))
    } finally {
      setBusy(false)
    }
  }

  const updateBinding = async (stage: WritingSkillStage, skillId: string) => {
    if (!projectSession) return
    setBusy(true)
    setError(null)
    try {
      await saveWritingSkillBinding(projectSession, stage, skillId || null)
      setBindings(projectSession, previous => {
        const next = { ...previous }
        if (skillId) next[stage] = skillId
        else delete next[stage]
        return next
      })
    } catch (cause) {
      setError(displayedErrorMessage(currentInterfaceLocale(), cause))
    } finally {
      setBusy(false)
    }
  }

  const uninstall = async (skill: LoadedSkill) => {
    if (skill.source !== 'user') return
    if (!await confirmAction(text(
      `卸载“${skillLabel(skill)}”？当前项目中的绑定也会解除。`,
      `Uninstall “${skillLabel(skill)}”? Its bindings in the current project will also be removed.`,
      `「${skillLabel(skill)}」をアンインストールしますか？このプロジェクトの割り当ても解除されます。`,
    ), { title: text('卸载写作 Skill', 'Uninstall writing skill', '執筆 Skill をアンインストール'), danger: true })) return
    setBusy(true)
    setError(null)
    try {
      if (projectSession) {
        const { bindings: current } = await loadWritingSkillBindings(projectSession)
        for (const stage of WRITING_SKILL_STAGES) {
          if (current[stage] === skill.skillId) await saveWritingSkillBinding(projectSession, stage, null)
        }
      }
      const result = await ipc.invoke('skills:uninstall-user', skill.metadata.name)
      if (!result.success) throw authorError(currentInterfaceLocale(), titledFallback(note('Skill 卸载失败', 'Skill uninstall failed.', 'Skill をアンインストールできませんでした。'), resultFailure(result)))
      await reload()
    } catch (cause) {
      setError(displayedErrorMessage(currentInterfaceLocale(), cause))
    } finally {
      setBusy(false)
    }
  }

  const compatibleSkills = skills.filter(skill => skill.writingSkill.compatible)

  return (
    <div className="flex flex-col gap-5">
      <section className="space-y-3" aria-labelledby="writing-skill-source-title">
        <div>
          <h3 id="writing-skill-source-title" className="text-sm font-semibold text-[var(--ink)]">
            {text('导入写作 Skill', 'Import a writing skill', '執筆 Skill をインポート')}
          </h3>
          <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">
            {text(
              '支持单个 SKILL.md，或根目录含 SKILL.md 的文件夹。只并入它和它引用的文本，脚本、hook、子代理和工具调用不会安装。',
              'A single SKILL.md, or a folder with SKILL.md at its root. Only it and the text it references are merged into the prompt; scripts, hooks, subagents, and tool calls are not installed.',
              'SKILL.md 単体か、直下に SKILL.md があるフォルダーを選べます。プロンプトに取り込むのは SKILL.md とその参照テキストだけで、スクリプト、hook、サブエージェント、ツール呼び出しはインストールしません。',
            )}
          </p>
        </div>
        <div className="overflow-hidden rounded-[var(--radius-panel)] border border-[var(--rule)] bg-[var(--paper)]">
          <div className="flex flex-wrap items-center gap-3 p-4">
            <FolderOpen size={18} aria-hidden className="shrink-0 text-[var(--ink-2)]" />
            <div className="min-w-0 flex-1 basis-48">
              <div className="text-sm font-medium text-[var(--ink)]">{text('本机 Skill', 'Local skill', 'ローカルの Skill')}</div>
              <p className="mt-0.5 text-xs text-[var(--ink-3)]">
                {text(
                  `Skill 文件夹或单个 .md 文件，合并后不超过 ${MAX_WRITING_SKILL_BYTES / 1024} KiB`,
                  `A skill folder or a single .md file, up to ${MAX_WRITING_SKILL_BYTES / 1024} KiB after merging`,
                  `Skill フォルダーまたは単一の .md ファイル（結合後の上限：${MAX_WRITING_SKILL_BYTES / 1024} KiB）`,
                )}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => pickLocal('folder')} disabled={busy}>
                <FolderOpen size={13} aria-hidden />
                {text('选择文件夹', 'Choose folder', 'フォルダーを選択')}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => pickLocal('file')} disabled={busy}>
                <FileText size={13} aria-hidden />
                {text('选择文件', 'Choose file', 'ファイルを選択')}
              </Button>
            </div>
          </div>
          <div className="space-y-2 border-t border-[var(--rule)] p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink-2)]">
              <Link2 size={13} aria-hidden />
              {text('从 GitHub 导入', 'Import from GitHub', 'GitHub からインポート')}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1 basis-48">
                <Input
                  value={sourceUrl}
                  onChange={event => setSourceUrl(event.target.value)}
                  placeholder="https://github.com/owner/repository"
                  aria-label={text('GitHub Skill 地址', 'GitHub skill URL', 'GitHub の Skill のURL')}
                  className={cn("w-full", SETTINGS_FIELD)}
                />
              </div>
              <Button variant="secondary" size="sm" onClick={inspectSource} disabled={busy || !sourceUrl.trim()}>
                <RefreshCw size={13} aria-hidden className={busy ? 'animate-spin' : ''} />
                {text('只读检查', 'Inspect', '読み取り専用で確認')}
              </Button>
            </div>
          </div>
        </div>
        {candidate && <CandidateCard candidate={candidate} busy={busy} onInstall={installCandidate} />}
        {error && <p role="alert" className="text-xs text-[var(--danger)]">{error}</p>}
      </section>

      <ProjectSettingsLock>
        <section className="space-y-3" aria-labelledby="writing-skill-bindings-title">
          <div>
            <h3 id="writing-skill-bindings-title" className="text-sm font-semibold text-[var(--ink)]">
              {text('当前项目阶段绑定', 'Current project stage bindings', 'このプロジェクトの工程別割り当て')}
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-3)]">
              {projectSession
                ? text('每个阶段最多启用一个 Skill；工作流启动时会冻结当次内容。', 'Each stage uses at most one skill; its content is frozen when the workflow starts.', '各工程に割り当てられる Skill は1つまでです。実行開始時の内容をその回の実行が終わるまで使います。')
                : text('请先打开项目再绑定 Skill。', 'Open a project to bind skills.', 'プロジェクトを開いてから Skill を割り当ててください。')}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {WRITING_SKILL_STAGES.map(stage => (
              <label key={stage} className="space-y-1 text-xs text-[var(--ink-2)]">
                <span>{stageCopy(text, stage)}</span>
                <NativeSelect className={SETTINGS_FIELD}
                  value={bindings[stage] ?? ''}
                  onChange={event => updateBinding(stage, event.target.value)}
                  disabled={busy || !projectSession}
                  aria-label={text(`${STAGE_COPY[stage][0]} Skill`, `${STAGE_COPY[stage][1]} skill`, `${STAGE_COPY[stage][2]} Skill`)}
                >
                  <option value="">{text('不启用', 'Disabled', '使用しない')}</option>
                  {compatibleSkills.map(skill => (
                    <option key={skill.skillId} value={skill.skillId}>{localizedSkillLabel(skill, text)}</option>
                  ))}
                </NativeSelect>
              </label>
            ))}
          </div>
        </section>

        <section className="space-y-2" aria-labelledby="writing-skill-library-title">
          <h3 id="writing-skill-library-title" className="text-sm font-semibold text-[var(--ink)]">
            {text('Skill 库', 'Skill library', 'Skill ライブラリ')}
          </h3>
          {skills.length === 0 ? (
            <div className="rounded-[var(--radius-panel)] border border-dashed border-[var(--rule)] py-8 text-center text-xs text-[var(--ink-3)]">
              {text('暂无可用 Skill', 'No skills available', '利用できる Skill はありません。')}
            </div>
          ) : skills.map(skill => {
            const activeStages = WRITING_SKILL_STAGES.filter(stage => bindings[stage] === skill.skillId)
            const damaged = skill.writingSkill.reasons.includes('bundle-damaged')
            let statusLabel = text('不兼容', 'Incompatible', '非対応')
            if (skill.writingSkill.compatible) statusLabel = text('兼容', 'Compatible', '対応')
            else if (damaged) statusLabel = text('已损坏', 'Damaged', '破損')
            return (
              <div key={skill.skillId} className="flex items-start gap-3 rounded-[var(--radius-panel)] border border-[var(--rule)] bg-[var(--paper)] px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[var(--ink)]">{localizedSkillLabel(skill, text)}</span>
                    <span className="rounded-full bg-[var(--sunken)] px-2 py-0.5 text-[0.68rem] text-[var(--ink-3)]">
                      {text(SOURCE_COPY[skill.source][0], SOURCE_COPY[skill.source][1], SOURCE_COPY[skill.source][2])}
                    </span>
                    <span className={`text-[0.68rem] ${skill.writingSkill.compatible ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}`}>
                      {statusLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{localizedSkillDescription(skill, text)}</p>
                  {damaged && (
                    <p className="mt-1 text-xs leading-5 text-[var(--warn)]">
                      {text(REASON_COPY['bundle-damaged'][0], REASON_COPY['bundle-damaged'][1], REASON_COPY['bundle-damaged'][2])}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap gap-x-4 text-[0.7rem] text-[var(--ink-2)]">
                    <span>{text('版本', 'Version', 'バージョン')}: {skill.metadata.version ?? '—'}</span>
                    <span>{text('语言', 'Language', '言語')}: {skill.writingSkill.metadata.language}</span>
                    <span>{text('大小', 'Size', 'サイズ')}: {formatBytes(skill.writingSkill.utf8Bytes)}</span>
                    <span>{text('启用阶段', 'Enabled stage', '使用する工程')}: {activeStages.length ? activeStages.map(stage => stageCopy(text, stage)).join(text('、', ', ', '、')) : text('未启用', 'None', '未使用')}</span>
                  </div>
                </div>
                {skill.source === 'user' && (
                  <Button variant="icon" size="sm" onClick={() => uninstall(skill)} disabled={busy} aria-label={text(`卸载 ${skillLabel(skill)}`, `Uninstall ${skillLabel(skill)}`, `${skillLabel(skill)}をアンインストール`)}>
                    <Trash2 size={14} />
                  </Button>
                )}
              </div>
            )
          })}
        </section>
      </ProjectSettingsLock>
    </div>
  )
}
