import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useLayoutStore, type SettingsSection } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import ProjectBackupPanel from '../../backups/ProjectBackupPanel'
import ProjectSettingsLock from '../../settings/ProjectSettingsLock'
import PromptSettings from '../../settings/PromptSettings'
import SkillSettings from '../../settings/SkillSettings'
import { leaveSettings, settleSettingsLeave, useSettingsLeave, useSettingsLeaveHost, type SettingsLeaveKind } from '../../settings/unsaved-settings'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { ErrorBoundary } from '../../ErrorBoundary'
import KnowledgeIndexSection from '../knowledge/KnowledgeIndexSection'
import { isComposing, isModalOpen } from '../shortcut-keys'
import AboutSection from './AboutSection'
import AppearanceSection from './AppearanceSection'
import ModelsSection from './ModelsSection'
import RerankSection from './RerankSection'
import ProxySection from './ProxySection'
import StageModelsSection from './StageModelsSection'
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageSpec } from './settings-pages'

interface RequiredState {
  missing: boolean
  label: string
}

function useRequiredState(spec: SettingsPageSpec): RequiredState | null {
  const text = useLocaleStore(s => s.text)
  const missing = useLLMStore(s => s.loaded && spec.required !== undefined && spec.required.missing(s))
  if (!spec.required) return null
  return { missing, label: missing ? text('未配置', 'Not set', '未設定') : text('必需', 'Required', '必須') }
}

function RequiredMark({ state, decorative }: { state: RequiredState; decorative?: boolean }) {
  return <span className="stage-set-required" data-missing={state.missing || undefined} aria-hidden={decorative || undefined}>{state.label}</span>
}

const showPage = (id: SettingsSection) => leaveSettings(() => useLayoutStore.setState({ settingsSection: id }))

function SettingsLink({ spec, current }: { spec: SettingsPageSpec; current: SettingsSection }) {
  const text = useLocaleStore(s => s.text)
  const required = useRequiredState(spec)
  return (
    <button
      type="button"
      className="stage-set-link"
      aria-current={spec.id === current ? 'page' : undefined}
      aria-description={required?.label}
      onClick={() => { if (spec.id !== current) showPage(spec.id) }}
    >
      <span className="stage-set-link-name">{text(...spec.name)}</span>
      {required && <RequiredMark state={required} decorative />}
    </button>
  )
}

function SettingsOption({ spec }: { spec: SettingsPageSpec }) {
  const text = useLocaleStore(s => s.text)
  const required = useRequiredState(spec)
  return <option value={spec.id}>{required ? `${text(...spec.name)} · ${required.label}` : text(...spec.name)}</option>
}

function PageHeader({ page, action }: { page: SettingsSection; action?: ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const spec = SETTINGS_PAGES.find(candidate => candidate.id === page)!
  const required = useRequiredState(spec)
  return (
    <header className="stage-set-head">
      <div className="stage-set-head-text">
        <div className="stage-set-titleline">
          <h1 className="stage-set-title">{text(...spec.name)}</h1>
          {required && <RequiredMark state={required} />}
        </div>
        <p className="stage-set-lede">{text(...spec.lede)}</p>
      </div>
      {action}
    </header>
  )
}

function PageBody({ page }: { page: SettingsSection }) {
  switch (page) {
    case 'llm':
      return <ModelsSection purposes={['generation', 'refinement', 'summary']} header={action => <PageHeader page="llm" action={action} />} />
    case 'embedding':
      return (
        <>
          <ModelsSection purposes={['embedding']} header={action => <PageHeader page="embedding" action={action} />} />
          <RerankSection />
          <ProjectSettingsLock><KnowledgeIndexSection /></ProjectSettingsLock>
        </>
      )
    case 'appearance':
      return <><PageHeader page={page} /><AppearanceSection /></>
    case 'stage-models':
      return <><PageHeader page={page} /><StageModelsSection /></>
    case 'proxy':
      return <><PageHeader page={page} /><ProxySection /></>
    case 'prompts':
      return <><PageHeader page={page} /><ProjectSettingsLock><PromptSettings /></ProjectSettingsLock></>
    case 'skills':
      return <><PageHeader page={page} /><SkillSettings /></>
    case 'backup':
      return <><PageHeader page={page} /><ProjectSettingsLock><ProjectBackupPanel /></ProjectSettingsLock></>
    case 'about':
      return <><PageHeader page={page} /><AboutSection /></>
  }
}

const close = () => leaveSettings(() => useLayoutStore.getState().closeSettings())

const DISCARD_COPY: Record<SettingsLeaveKind, { consequence: readonly [string, string, string]; recoverability: readonly [string, string, string] }> = {
  leave: {
    consequence: ['这一页有还没保存的修改，离开后会丢失。', 'This page has changes that are not saved yet. Leaving discards them.', 'このページには未保存の変更があります。移動すると失われます。'],
    recoverability: ['丢弃后无法恢复。想保留就选「继续编辑」，先保存再离开。', 'This cannot be undone. Choose “Keep editing” and save first to keep them.', '破棄すると元に戻せません。残すには「編集を続ける」を選び、先に保存してください。'],
  },
  'switch-language': {
    consequence: ['这一页有还没保存的修改，切换后会丢失。', 'This page has changes that are not saved yet. Switching discards them.', 'このページには未保存の変更があります。切り替えると失われます。'],
    recoverability: ['丢弃后无法恢复。想保留就选「继续编辑」，先保存再切换。', 'This cannot be undone. Choose “Keep editing” and save first to keep them.', '破棄すると元に戻せません。残すには「編集を続ける」を選び、先に保存してください。'],
  },
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'password', 'number', 'tel'])

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)))

export default function StageSettings({ library }: { library: boolean }) {
  const text = useLocaleStore(s => s.text)
  const page = useLayoutStore(s => s.settingsSection)
  const pendingLeave = useSettingsLeave(s => s.pending)
  const discardCopy = DISCARD_COPY[useSettingsLeave(s => s.kind)]
  useSettingsLeaveHost()
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposing(event) || isModalOpen() || isTyping(event.target)) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [page])

  return (
    <div className="stage-settings">
      <nav className="stage-set-nav" aria-label={text('设置分组', 'Settings sections', '設定グループ')}>
        <Button variant="text" size="sm" className="stage-set-back" onClick={close}>
          <ArrowLeft size={14} aria-hidden="true" />
          {library ? text('返回书房', 'Back to library', '本棚に戻る') : text('返回作品', 'Back to the book', '作品に戻る')}
        </Button>
        <select
          className="stage-select stage-set-pages"
          aria-label={text('切换设置页', 'Switch settings page', '設定ページを切り替える')}
          value={page}
          onChange={event => showPage(event.target.value as SettingsSection)}
        >
          {SETTINGS_GROUPS.map(group => (
            <optgroup key={group.id} label={text(...group.name)}>
              {group.pages.map(spec => <SettingsOption key={spec.id} spec={spec} />)}
            </optgroup>
          ))}
        </select>
        <p className="stage-set-nav-title">{text('设置', 'Settings', '設定')}</p>
        {SETTINGS_GROUPS.map(group => (
          <div key={group.id} className="stage-set-group" role="group" aria-label={text(...group.name)}>
            <p className="stage-set-group-label" aria-hidden="true">{text(...group.name)}</p>
            {group.pages.map(spec => <SettingsLink key={spec.id} spec={spec} current={page} />)}
          </div>
        ))}
      </nav>
      <div className="stage-set-body" ref={bodyRef}>
        <div className="stage-set-inner">
          <ErrorBoundary key={page} fallbackLabel={text('设置页渲染失败', 'Settings failed to render', '設定ページを表示できませんでした。')}>
            <PageBody page={page} />
          </ErrorBoundary>
        </div>
      </div>
      <DangerConfirm
        open={pendingLeave !== null}
        onOpenChange={open => { if (!open) settleSettingsLeave(false) }}
        title={text('放弃未保存的修改？', 'Discard unsaved changes?', '未保存の変更を破棄しますか？')}
        consequence={text(...discardCopy.consequence)}
        recoverability={text(...discardCopy.recoverability)}
        confirmLabel={text('放弃修改', 'Discard changes', '変更を破棄')}
        cancelLabel={text('继续编辑', 'Keep editing', '編集を続ける')}
        onConfirm={() => settleSettingsLeave(true)}
      />
    </div>
  )
}
