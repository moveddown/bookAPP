import type { LocalizedText } from '../../../i18n/core'
import { useState } from 'react'
import { ArrowRight, Ellipsis, Sparkles } from 'lucide-react'
import { ARCH_STEP_NAMES, type ArchStepKey } from '../../../services/architecture-step-selection'
import { useCharacterStore } from '../../../stores/character-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { openBuiltinEditor } from '../../../stores/open-builtin-editor'
import { useProjectStore } from '../../../stores/project-store'
import { clearArchSection } from '../../editor/clear-arch-section'
import { ARCH_FILES, useArchitectureOverview } from '../../editor/use-architecture-overview'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { Menu } from '../../ui/Menu'
import { toast } from '../../ui/Toast'
import { refreshStageWork } from '../use-stage-work'
import ArchitectureGenerateDialog from './ArchitectureGenerateDialog'
import ArchitectureSection from './ArchitectureSection'
import { excerpt, mainAction, sectionBadge, SECTION_ORDER } from './architecture-sections'

function useCastSummary(projectKey: string): { summary: string; loading: boolean } {
  const text = useLocaleStore(s => s.text)
  const characters = useCharacterStore(s => s.characters)
  const loaded = useCharacterStore(s => s.dataProjectKey === projectKey && s.loadingProjectKey === null)
  const error = useCharacterStore(s => s.lastError)
  if (!loaded) return { summary: text('正在读取角色名单…', 'Loading the cast…', '登場人物一覧を読み込み中…'), loading: true }
  if (error) return { summary: text(`角色名单读取失败：${error}`, 'Could not load the cast.', `登場人物一覧を読み込めませんでした：${error}`), loading: false }
  const names = characters.map(character => character.name).filter(Boolean)
  if (names.length === 0) return { summary: text('还没有角色。可以让 AI 按设定生成，也可以在角色名单里自己添加。', 'No characters yet. Let AI create them from the setup, or add them in the cast.', '人物はまだいません。作品設定に沿ってAIで生成するか、「登場人物一覧」で追加できます。'), loading: false }
  const shown = names.slice(0, 5).join(text('、', ', ', '、'))
  return { summary: text(`${names.length} 位角色：${shown}${names.length > 5 ? '……' : ''}`, `${names.length} ${names.length === 1 ? 'character' : 'characters'}: ${shown}${names.length > 5 ? '…' : ''}`, `人物${names.length}人：${shown}${names.length > 5 ? '……' : ''}`), loading: false }
}

const openCast = (text: LocalizedText) => openBuiltinEditor('character-editor', text('角色名单', 'Cast', '登場人物一覧'), 'character')

export default function StageArchitecture({ projectKey }: { projectKey: string }) {
  const text = useLocaleStore(s => s.text)
  const overview = useArchitectureOverview(projectKey)
  const badges = Object.fromEntries(SECTION_ORDER.map(key => [key, sectionBadge(key, overview)])) as Record<ArchStepKey, ReturnType<typeof sectionBadge>>
  const filled = overview.loading ? null : SECTION_ORDER.filter(key => overview.confirmed[key]).length
  const cast = useCastSummary(projectKey)
  const [clearing, setClearing] = useState<{ key: ArchStepKey; session: ProjectSessionContext } | null>(null)

  const total = SECTION_ORDER.length
  const action = mainAction(filled ?? 0, total)

  const reload = () => {
    void overview.loadStatus()
    void overview.roster.refresh()
    void refreshStageWork(text)
  }
  const editSection = (key: ArchStepKey) => {
    const file = ARCH_FILES.find(candidate => candidate.key === key)
    if (file) void overview.openArchFile(file)
  }

  const confirmClear = async () => {
    if (!clearing) return
    const { key, session } = clearing
    setClearing(null)
    if (!isProjectSessionPath(session, projectKey) || !isProjectSessionCurrent(session)) return
    const name = text(...ARCH_STEP_NAMES[key])
    const cleared = await clearArchSection(`ai-novel://core/${key}`, session)
    if (!isProjectSessionCurrent(session)) return
    if (!cleared) {
      toast.error(text(`清空「${name}」失败`, `Could not clear ${name}`, `「${name}」を消去できませんでした。`))
      return
    }
    reload()
    toast.success(text(`已清空「${name}」`, `Cleared ${name}`, `「${name}」を消去しました。`))
  }

  const summary = (key: ArchStepKey) => {
    if (key === 'characters') return cast.summary
    const content = overview.contents[key] ?? ''
    return content.trim()
      ? excerpt(content, text('……', '…', '……'))
      : text('还没有内容。可以让 AI 按设定生成，也可以自己写。', 'Nothing here yet. Let AI draft it from the setup, or write it yourself.', '内容はまだありません。作品設定に沿ってAIで生成するか、自分で書けます。')
  }

  const clearingName = clearing ? text(...ARCH_STEP_NAMES[clearing.key]) : ''

  return (
    <div className="arch-page" data-loading={overview.loading || undefined} data-cast-loading={cast.loading || undefined} data-status-unread={!overview.firstReadEnded || undefined}>
      <div className="arch-inner">
        <header className="arch-header">
          <div className="arch-heading">
            <p className="arch-eyebrow">{text('架构', 'Architecture', '物語の構成')}{filled !== null && <span className="arch-progress"> · {text(`${filled} / ${total} 已确认`, `${filled} / ${total} confirmed`, `${filled}/${total}項目を確認済み`)}</span>}</p>
            <h1 className="arch-title">{text('故事的骨架', 'The bones of the story', '物語の骨組み')}</h1>
            <p className="arch-lede">{text('前提、角色、世界观和情节大纲。四节都确认后，就可以逐章规划蓝图。', 'Premise, cast, world and outline. Once all four are confirmed, plan the chapters in the blueprint.', '物語の前提、人物、世界観、プロットアウトラインを決めます。4項目を確認すると、章ごとのブループリントを計画できます。')}</p>
          </div>
          <div className="arch-header-actions">
            <Menu
              label={text('架构的更多操作', 'More for architecture', '物語の構成のその他の操作')}
              icon={<Ellipsis size={16} aria-hidden />}
              align="end"
              groups={[{ id: 'page', items: [
                { id: 'refresh', label: text('刷新状态', 'Refresh status', '状態を更新'), onSelect: reload },
                ...(action === 'next' ? [{ id: 'generate', label: text('AI 生成架构…', 'Generate with AI…', 'AIで物語の構成を生成…'), onSelect: () => overview.openGenerateDialog() }] : []),
              ] }]}
            />
            {action === 'next'
              ? (
                <Button variant="primary" onClick={() => navigate({ kind: 'stage', stage: 'blueprint' })}>
                  {text('下一步：章节蓝图', 'Next: chapter blueprint', '次へ：章のブループリント')}<ArrowRight size={14} aria-hidden />
                </Button>
              )
              : (
                <>
                  <Button variant="secondary" disabled title={text('四节都确认后才能进入蓝图', 'Confirm all four sections first', '4項目をすべて確認するとブループリントに進めます。')}>
                    {text('下一步：章节蓝图', 'Next: chapter blueprint', '次へ：章のブループリント')}<ArrowRight size={14} aria-hidden />
                  </Button>
                  <Button variant="primary" disabled={filled === null} onClick={() => overview.openGenerateDialog()}>
                    <Sparkles size={14} aria-hidden />
                    {action === 'generate' ? text('AI 生成架构', 'Generate architecture', 'AIで物語の構成を生成') : text('继续生成架构', 'Continue architecture', '物語の構成の生成を続ける')}
                  </Button>
                </>
              )}
          </div>
        </header>

        <div className="arch-sections">
          {SECTION_ORDER.map(key => (
            <ArchitectureSection
              key={key}
              sectionKey={key}
              overview={overview}
              badge={badges[key]}
              summary={summary(key)}
              onEdit={() => editSection(key)}
              onGenerate={() => overview.openGenerateDialog([key])}
              onClear={() => {
                const session = captureProjectSession(useProjectStore.getState().currentProject)
                if (session && isProjectSessionPath(session, projectKey)) setClearing({ key, session })
              }}
              onOpenCast={() => openCast(text)}
              onReload={reload}
            />
          ))}
        </div>
      </div>

      <ArchitectureGenerateDialog {...overview.generateDialog} />
      <DangerConfirm
        open={clearing !== null}
        onOpenChange={open => { if (!open) setClearing(null) }}
        title={text(`清空「${clearingName}」？`, `Clear ${clearingName}?`, `「${clearingName}」を消去しますか？`)}
        consequence={text(`将删除「${clearingName}」的全部文本。其他三节、蓝图和正文不受影响。`, `All text in ${clearingName} will be deleted. The other sections, blueprints and chapters are not affected.`, `「${clearingName}」の全文を削除します。他の3項目、ブループリント、本文はそのまま残ります。`)}
        recoverability={text('清空后无法撤销；做过项目备份的，可以从备份恢复。', 'This cannot be undone. If you made a project backup, you can restore from it.', '消去は取り消せません。プロジェクトのバックアップがあれば復元できます。')}
        confirmLabel={text('清空此节', 'Clear section', 'この項目を消去')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        onConfirm={() => { void confirmClear() }}
      />
    </div>
  )
}
