import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { ImportFillField, ImportFillSuggestion } from '../../../shared/import-fill-empty'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { displayedErrorMessage } from '../../../i18n/app-errors'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import type { WorkflowRun } from '../../../stores/workflow-store'
import { adoptImportSuggestions, loadPendingImportSuggestions } from '../../../services/workflows/import-suggestions'
import { projectSessionContextFromProject, sameProjectPathKey } from '../../../shared/project-session-context'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import { POV_OPTIONS, STRUCTURE_OPTIONS } from '../setup/setup-fields'
import { Button } from '../../ui/Button'

type Pair = readonly [string, string, string]

const FIELD_NAMES: Record<ImportFillField, Pair> = {
  genre: ['类型', 'Genre', 'ジャンル'],
  subGenre: ['细分类型', 'Subgenre', 'サブジャンル'],
  targetAudience: ['目标读者', 'Target readers', '想定読者'],
  totalChapters: ['总章数', 'Total chapters', '総章数'],
  wordsPerChapter: ['每章篇幅', 'Chapter length', '1章あたりの長さ'],
  plotStructure: ['故事结构', 'Story structure', 'プロット構成'],
  narrativePov: ['叙事视角', 'Point of view', '語りの視点'],
  goldenFinger: ['金手指', 'Core hook', '特殊能力'],
  globalGuidance: ['全局写作要求', 'Global guidance', '作品全体の執筆指示'],
  coreOutline: ['核心大纲', 'Core outline', 'コアアウトライン'],
  worldSetting: ['世界观（设定）', 'World (setup)', '世界観（作品設定）'],
  protagonistProfile: ['主角人设', 'Protagonist', '主人公の設定'],
  premise: ['故事前提', 'Premise', '物語の前提'],
  worldbuilding: ['世界观（架构）', 'World (architecture)', '世界観（物語の構成）'],
  synopsis: ['情节大纲', 'Plot outline', 'プロットアウトライン'],
  writingStyle: ['文风', 'Writing style', '文体'],
}

const CHOICE_NAMES = new Map<string, Pair>([...POV_OPTIONS, ...STRUCTURE_OPTIONS])

export function ImportSuggestions({ run }: { run: WorkflowRun }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const projectId = useProjectStore(s => s.currentProject?.id)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  const sessionLease = useProjectStore(s => s.currentProject?.sessionLease)
  const session = useMemo(() => {
    const current = projectId && projectPath && sessionLease
      ? projectSessionContextFromProject({ id: projectId, path: projectPath, sessionLease }) : null
    return current && sameProjectPathKey(run.projectPath, current.projectPath) && current.projectId === run.projectSession?.projectId
      ? current : null
  }, [projectId, projectPath, sessionLease, run.projectPath, run.projectSession?.projectId])
  const [loaded, setLoaded] = useState<{ session: ProjectSessionContext | null; items: ImportFillSuggestion[]; failure?: { reason: unknown } }>(
    { session: null, items: [] })
  const [busy, setBusy] = useState(false)
  const suggestionReads = useRef(new LatestRequestGate())
  const activeSession = useRef(session)
  const current = loaded.session === session
  const items = current ? loaded.items : []
  const error = current && loaded.failure ? displayedErrorMessage(interfaceLocale, loaded.failure.reason) : ''

  const reload = useCallback(async () => (
    session ? loadPendingImportSuggestions(run.id, session, run.projectPath) : []
  ), [run.id, run.projectPath, session])

  useEffect(() => {
    activeSession.current = session
    const load = suggestionReads.current.begin()
    void reload().then(next => { if (suggestionReads.current.isLatest(load)) setLoaded({ session, items: next }) })
      .catch(failure => {
        if (suggestionReads.current.isLatest(load)) setLoaded(previous => ({ session, items: previous.session === session ? previous.items : [], failure: { reason: failure } }))
      })
  }, [locale, reload, session])

  const adopt = async (chosen: ImportFillSuggestion[]) => {
    if (!session) return
    setBusy(true)
    setLoaded(previous => ({ ...previous, failure: undefined }))
    try {
      await adoptImportSuggestions(chosen, session, run.projectPath, run.id)
      if (activeSession.current !== session) return
      const load = suggestionReads.current.begin()
      const next = await reload()
      if (suggestionReads.current.isLatest(load)) setLoaded(previous => previous.session === session ? { session, items: next } : previous)
    } catch (failure) {
      setLoaded(previous => previous.session === session ? { ...previous, failure: { reason: failure } } : previous)
    } finally {
      setBusy(false)
    }
  }

  if (!session || (items.length === 0 && !error)) return null
  const show = (value: string | number) => {
    const choice = CHOICE_NAMES.get(String(value))
    return choice ? text(...choice) : String(value)
  }
  return (
    <section className="run-suggestions" aria-label={text('反推建议', 'Inferred suggestions', '推定結果の提案')}>
      {items.length > 0 && (
        <>
          <p className="run-confirm-summary">{text(`${items.length} 条反推结果与你已有的内容不同`, `${items.length} inferred ${items.length === 1 ? 'value differs' : 'values differ'} from what you wrote`, `${items.length}件の推定結果が既存の内容と異なります。`)}</p>
          <p className="run-note">{text('导入没有改动这些内容。需要的话逐条采用，采用后会替换现有内容。', 'The import left these unchanged. Adopt any you want; adopting replaces what is there now.', '取り込み時には元の内容を残しました。採用した項目だけを推定結果に置き換えます。')}</p>
          <ul className="run-suggestion-list">
            {items.map(item => (
              <SuggestionCard key={item.field} name={text(...FIELD_NAMES[item.field])} current={show(item.current)} inferred={show(item.inferred)}
                busy={busy} onAdopt={() => void adopt([item])} />
            ))}
          </ul>
        </>
      )}
      {error && <p className="run-note" data-tone="danger" role="alert">{error}</p>}
      {items.length > 1 && (
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void adopt(items)}>{text('全部采用', 'Adopt all', 'すべて採用')}</Button>
      )}
    </section>
  )
}

function SuggestionCard({ name, current, inferred, busy, onAdopt }: {
  name: string
  current: string
  inferred: string
  busy: boolean
  onAdopt: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const valuesId = useId()
  const values = useRef<HTMLDListElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [truncated, setTruncated] = useState(false)

  useLayoutEffect(() => {
    const list = values.current
    if (!list || expanded) return
    const measure = () => setTruncated([...list.querySelectorAll('dd')].some(value => value.scrollHeight > value.clientHeight))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [expanded, current, inferred])

  return (
    <li className="run-suggestion">
      <div className="run-suggestion-head">
        <span className="run-suggestion-name">{name}</span>
        <Button variant="secondary" size="sm" disabled={busy} aria-label={text(`采用「${name}」的反推结果`, `Adopt the inferred ${name}`, `「${name}」の推定結果を採用`)}
          onClick={onAdopt}>
          {text('采用', 'Adopt', '採用')}
        </Button>
      </div>
      <dl ref={values} id={valuesId} className="run-suggestion-values" data-expanded={expanded || undefined}>
        <dt>{text('现在', 'Now', '現在')}</dt>
        <dd>{current}</dd>
        <dt>{text('反推', 'Inferred', '推定結果')}</dt>
        <dd>{inferred}</dd>
      </dl>
      {(expanded || truncated) && (
        <Button variant="text" size="sm" className="run-suggestion-toggle" aria-expanded={expanded} aria-controls={valuesId}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? text('收起', 'Show less', '折りたたむ') : text('展开全文', 'Show all', '全文を表示')}
          {expanded ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
        </Button>
      )}
    </li>
  )
}
