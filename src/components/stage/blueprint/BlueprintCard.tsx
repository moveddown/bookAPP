import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronRight, MoreHorizontal, Pencil, X } from 'lucide-react'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import { BLUEPRINT_BRIDGE_FIELDS, hasBlueprintBridge } from '../../../shared/blueprint-bridge-fields'
import { chapterRoleOptions, chapterRoleSelectValue } from '../../../shared/chapter-role'
import { sqliteTime } from '../../../shared/sqlite-time'
import type { ChapterRow } from '../../../stores/navigation/stage-progress'
import { useLocaleStore } from '../../../stores/locale-store'
import type { EditableChapterBlueprintField } from '../../editor/chapter-card-draft-ledger'
import { Button } from '../../ui/Button'
import { Menu } from '../../ui/Menu'
import MarkdownContent from '../../ui/MarkdownContent'
import { isComposing } from '../shortcut-keys'
import { CHAPTER_PHASE_TEXT, CHAPTER_RUNNING_TEXT } from '../stage-text'

interface BlueprintCardProps {
  blueprint: ChapterBlueprint
  previous: ChapterBlueprint | undefined
  row: ChapterRow | undefined
  saving: boolean
  onField: <K extends EditableChapterBlueprintField>(key: K, value: ChapterBlueprint[K]) => void
  onSave: () => void
  onDelete: () => void
}

export default function BlueprintCard({ blueprint, previous, row, saving, onField, onSave, onDelete }: BlueprintCardProps) {
  const text = useLocaleStore(s => s.text)
  const [draft, setDraft] = useState({ chapter: blueprint.chapterNumber, name: '' })
  const person = draft.chapter === blueprint.chapterNumber ? draft.name : ''
  const setPerson = (name: string) => setDraft({ chapter: blueprint.chapterNumber, name })
  const ids = { purpose: useId(), conflict: useId(), hook: useId(), guide: useId(), notes: useId(), person: useId() }
  const number = blueprint.chapterNumber
  const cardRef = useRef<HTMLElement>(null)
  useEffect(() => { cardRef.current?.scrollTo({ top: 0 }) }, [number])

  const addPeople = () => {
    const names = [...new Set(person.split(/[,，、\s]+/u).map(name => name.trim()))].filter(name => name && !blueprint.characters.includes(name))
    setPerson('')
    if (names.length > 0) onField('characters', [...blueprint.characters, ...names])
  }

  const onPersonKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing({ isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode })) return
    if (event.key === 'Enter' || event.key === ',' || event.key === '，' || event.key === '、') {
      event.preventDefault()
      addPeople()
    } else if (event.key === 'Backspace' && !person && blueprint.characters.length > 0) {
      onField('characters', blueprint.characters.slice(0, -1))
    }
  }

  const status = row?.running ? CHAPTER_RUNNING_TEXT : CHAPTER_PHASE_TEXT[row?.phase ?? 'todo']

  return (
    <section ref={cardRef} className="stage-bp-card" aria-label={text(`第 ${number} 章蓝图`, `Chapter ${number} blueprint`, `第${number}章のブループリント`)}>
      <div className="stage-bp-card-inner">
        <div className="stage-bp-card-bar">
          <span className="stage-bp-card-status">{text('正文', 'Manuscript', '本文')} · {text(...status)}</span>
          <span className="stage-bp-card-gap" />
          <Button variant="secondary" size="sm" disabled={saving} aria-busy={saving || undefined} onClick={onSave}>
            {saving ? text('保存中…', 'Saving…', '保存中…') : text('保存此章', 'Save chapter', 'この章を保存')}
          </Button>
          <Menu
            label={text(`第 ${number} 章更多操作`, `More for chapter ${number}`, `第${number}章のその他の操作`)}
            icon={<MoreHorizontal size={16} aria-hidden />}
            align="end"
            groups={[{ id: 'danger', tone: 'danger', label: text('危险', 'Danger', '危険な操作'), items: [
              { id: 'delete', label: text('删除此章…', 'Delete chapter…', 'この章を削除…'), onSelect: onDelete },
            ] }]}
          />
        </div>

        <div className="stage-bp-title-row">
          <span className="stage-bp-title-no" title={text('章节号是现有内容的稳定标识，不能修改', 'The chapter number is a stable identifier and cannot be changed.', '章番号は既存の内容を識別するため、変更できません。')}>{number}</span>
          <input
            className="stage-bp-title"
            aria-label={text('章节标题', 'Chapter title', '章のタイトル')}
            value={blueprint.title}
            placeholder={text('给这一章起个名字', 'Name this chapter', 'この章のタイトルを入力')}
            onChange={event => onField('title', event.target.value)}
          />
          <label className="stage-bp-role">
            <span className="stage-bp-sr">{text('章节定位', 'Chapter role', '章の役割')}</span>
            <select value={chapterRoleSelectValue(blueprint.role)} onChange={event => onField('role', event.target.value)}>
              {chapterRoleOptions(blueprint.role).map(({ value, labels }) => (
                <option key={value} value={value}>{labels ? text(labels.zhCN, labels.enUS, labels.jaJP) : value}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="stage-bp-field">
          <label htmlFor={ids.person}>{text('出场人物', 'Characters', '登場人物')}</label>
          <div className="stage-bp-people">
            {blueprint.characters.map((name, index) => (
              <span key={`${index}:${name}`} className="stage-bp-person">
                {name}
                <Button
                  variant="icon"
                  size="sm"
                  aria-label={text(`移除 ${name}`, `Remove ${name}`, `${name}を削除`)}
                  onClick={() => onField('characters', blueprint.characters.filter((_, at) => at !== index))}
                >
                  <X size={12} aria-hidden />
                </Button>
              </span>
            ))}
            <input
              id={ids.person}
              className="stage-bp-person-input"
              value={person}
              placeholder={text('添加人物，回车确认', 'Add a name, press Enter', '人物を追加し、Enterで確定')}
              onChange={event => setPerson(event.target.value)}
              onKeyDown={onPersonKey}
              onBlur={addPeople}
            />
          </div>
        </div>

        <div className="stage-bp-field">
          <label htmlFor={ids.purpose}>{text('主角小目标', 'Protagonist goal', '主人公の小目標')} <em>{text('本章最想解决的事', 'The main thing to resolve in this chapter', 'この章で最も解決したいこと')}</em></label>
          <textarea id={ids.purpose} className="stage-bp-ctl" rows={1} value={blueprint.purpose}
            placeholder={text('这一章主角最想办成什么', 'What the protagonist most wants here', '主人公がこの章で一番成し遂げたいこと')} onChange={event => onField('purpose', event.target.value)} />
        </div>

        <div className="stage-bp-field">
          <label htmlFor={ids.conflict}>{text('冲突与转折', 'Conflict and turn', '対立と転機')}</label>
          <textarea id={ids.conflict} className="stage-bp-ctl" rows={1} value={blueprint.keyEvents}
            placeholder={text('谁挡了路，局面在哪里转了', 'Who stands in the way, and where it turns', '誰が行く手を阻み、どこで状況が変わるか')} onChange={event => onField('keyEvents', event.target.value)} />
        </div>

        <div className="stage-bp-field">
          <label htmlFor={ids.hook}>{text('悬念钩子', 'Suspense hook', '次への引き')}</label>
          <textarea id={ids.hook} className="stage-bp-ctl" rows={1} value={blueprint.suspenseHook}
            placeholder={text('结尾留下什么，让人想看下一章', 'What makes the reader turn to the next chapter', '次の章が気になるように、結末に何を残すか')} onChange={event => onField('suspenseHook', event.target.value)} />
        </div>

        <BridgeFields key={`bridge:${blueprint.chapterNumber}`} blueprint={blueprint} previous={previous} onField={onField} />

        <div className="stage-bp-field">
          <label htmlFor={ids.guide}>{text('作者微操指导', 'Author guidance', '作者の詳細な指示')} <em>{text('写作此章时一并交给 AI，优先于蓝图', 'Sent with this chapter when writing; it takes priority over the blueprint', 'この章の執筆時にAIに渡し、ブループリントより優先します。')}</em></label>
          <textarea
            id={ids.guide}
            className="stage-bp-ctl"
            rows={1}
            value={blueprint.userGuidance}
            placeholder={text('不填则完全按蓝图写。', 'Leave blank to follow the blueprint exactly.', '空欄ならブループリントどおりに執筆します。')}
            onChange={event => onField('userGuidance', event.target.value)}
          />
        </div>

        <Notes key={blueprint.chapterNumber} blueprint={blueprint} id={ids.notes} onChange={value => onField('notes', value)} />
      </div>
    </section>
  )
}

function BridgeFields({ blueprint, previous, onField }: Pick<BlueprintCardProps, 'blueprint' | 'previous' | 'onField'>) {
  const text = useLocaleStore(s => s.text)
  const say = ([zh, en, ja]: readonly [string, string, string]) => text(zh, en, ja)
  const [open] = useState(() => hasBlueprintBridge(blueprint))
  const id = useId()
  const carried = !blueprint.startState?.trim() && previous?.endState?.trim() ? previous : undefined
  const pov = blueprint.povCharacter ?? ''

  return (
    <details className="stage-write-more stage-bp-bridge" open={open || undefined}>
      <summary>
        <ChevronRight size={14} aria-hidden />
        {text('前后衔接与视角', 'Continuity and point of view', '前後のつながりと視点')}
        <em>{text('可选', 'Optional', '任意')}</em>
        <small>{text('写清从哪接、写到哪、哪些别写，AI 写这一章时会照做', 'Say where to pick up, where to stop, and what to leave out. The AI follows it when writing this chapter.', 'どこから続け、どこで止め、何を書かないかを書くと、AIがこの章を書くときに従います。')}</small>
      </summary>
      <div className="stage-bp-bridge-body">
        {BLUEPRINT_BRIDGE_FIELDS.map(field => (
          <div key={field.key} className="stage-bp-field">
            <label htmlFor={`${id}-${field.key}`}>{say(field.label)} <em>{say(field.hint)}</em></label>
            {field.key === 'povCharacter' ? (
              <select id={`${id}-${field.key}`} className="stage-bp-pov" value={pov} onChange={event => onField('povCharacter', event.target.value)}>
                <option value="">{say(field.placeholder)}</option>
                {blueprint.characters.map((name, index) => <option key={`${index}:${name}`} value={name}>{name}</option>)}
                {pov && !blueprint.characters.includes(pov) && (
                  <option value={pov}>{text(`${pov}（不在出场人物中）`, `${pov} (not among this chapter’s characters)`, `${pov}（この章の登場人物にいません）`)}</option>
                )}
              </select>
            ) : (
              <textarea id={`${id}-${field.key}`} className="stage-bp-ctl" rows={1} value={blueprint[field.key] ?? ''}
                placeholder={say(field.placeholder)} onChange={event => onField(field.key, event.target.value)} />
            )}
            {field.key === 'startState' && carried && (
              <Button variant="text" size="sm" className="stage-bp-carry" onClick={() => onField('startState', carried.endState)}>
                {text(`沿用第 ${carried.chapterNumber} 章的终点`, `Use the end of chapter ${carried.chapterNumber}`, `第${carried.chapterNumber}章の終わりを引き継ぐ`)}
              </Button>
            )}
          </div>
        ))}
      </div>
    </details>
  )
}

function Notes({ blueprint, id, onChange }: { blueprint: ChapterBlueprint; id: string; onChange: (value: string) => void }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const [editingNotes, setEditingNotes] = useState(false)
  const hasNotes = blueprint.notes.trim() !== ''
  const editing = editingNotes || !hasNotes
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (editingNotes) input.current?.focus() }, [editingNotes])
  const toggle = () => setEditingNotes(!editingNotes)

  return (
    <div className="stage-bp-field stage-bp-notes">
      <div className="stage-bp-notes-head">
        <label htmlFor={editing ? id : undefined}>
          {text('章节要点', 'Chapter notes', '章の要点')}{' '}
          <em>{blueprint.notesUpdatedAt
            ? text(`定稿后自动生成 · ${sqliteTime(blueprint.notesUpdatedAt).toLocaleDateString(locale)}`, `Generated after finalization · ${sqliteTime(blueprint.notesUpdatedAt).toLocaleDateString(locale)}`, `定稿後に自動生成 · ${sqliteTime(blueprint.notesUpdatedAt).toLocaleDateString(locale)}`)
            : text('定稿后自动生成，也可以先手写给 AI 参考', 'Generated after finalization; you can also write them first for reference', '定稿後に自動生成します。先に手書きしてAIの参考にもできます。')}</em>
        </label>
        {hasNotes && (
          <Button variant="text" size="sm" aria-label={editingNotes ? text('完成编辑章节要点', 'Finish editing chapter notes', '章の要点の編集を完了') : text('编辑章节要点', 'Edit chapter notes', '章の要点を編集')} onClick={toggle}>
            {editingNotes ? <Check size={13} aria-hidden /> : <Pencil size={13} aria-hidden />}
            {editingNotes ? text('完成', 'Done', '完了') : text('编辑', 'Edit', '編集')}
          </Button>
        )}
      </div>
      {editing
        ? <textarea ref={input} id={id} className="stage-bp-ctl" rows={1} value={blueprint.notes}
            placeholder={text('还没有要点，支持 Markdown', 'No notes yet. Markdown works here', '要点はまだありません。Markdownを使えます。')} onChange={event => {
              if (!editingNotes) setEditingNotes(true)
              onChange(event.target.value)
            }} />
        : <div className="stage-bp-notes-read"><MarkdownContent content={blueprint.notes} /></div>}
    </div>
  )
}
