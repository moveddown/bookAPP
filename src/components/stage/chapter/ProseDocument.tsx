import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../../services/ipc-client'
import type { ProjectData } from '../../../shared/ipc-channels'
import { useDraftUnits } from '../../../hooks/useDraftUnits'
import { registerEditorExitSaveHandler, useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { authorError, displayedErrorMessage, failureText, resultFailure, titledFailure, titledFallback } from '../../../i18n/app-errors'
import CodeMirrorEditor from '../../editor/CodeMirrorEditor'
import { captureProjectSession, isProjectSessionCurrent, isProjectSessionPath } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { toast } from '../../ui/Toast'
import { commandLabel } from '../shortcut-keys'
import { isProjectFileTab, RECOVERY_PREFIX } from './chapter-tab-routing'
import { note } from '../../../shared/failure'

export default function ProseDocument({ tab, project }: { tab: EditorTab; project: ProjectData }) {
  const text = useLocaleStore(s => s.text)
  const draftUnits = useDraftUnits()
  const recovery = tab.filePath?.startsWith(RECOVERY_PREFIX) ?? false
  const projectFile = isProjectFileTab(tab)
  const [units, setUnits] = useState(0)
  const [saving, setSaving] = useState(false)
  const [annotationSlot, setAnnotationSlot] = useState<HTMLDivElement | null>(null)
  const latest = useRef(tab.content ?? '')

  const persist = useCallback(async (content: string) => {
    const session = captureProjectSession(project)
    const candidateId = tab.filePath?.slice(RECOVERY_PREFIX.length)
    if (!session || !candidateId || !isProjectSessionPath(session, tab.projectKey)) return
    const current = useEditorStore.getState().tabs.find(candidate => candidate.id === tab.id)
    if (!current) return
    const snapshot = { content, contentRevision: current.contentRevision ?? 0 }
    const result = await ipc.invokeWithProjectSession(session, 'db:recovery-candidate-update', candidateId, content, session.projectPath)
    if (!result.success) {
      const failure = resultFailure(result)
      throw authorError(currentInterfaceLocale(), titledFallback(note('保存恢复候选失败', 'Could not save the recovery candidate.', '復元候補を保存できませんでした。'), failure))
    }
    if (!isProjectSessionCurrent(session)) return
    useEditorStore.getState().settleTabSave(tab.id, snapshot)
  }, [project, tab.filePath, tab.id, tab.projectKey])

  const save = useCallback(async (content: string, propagate = false) => {
    setSaving(true)
    try {
      await persist(content)
    } catch (error) {
      const locale = currentInterfaceLocale()
      const title = note('保存失败', 'Save failed.', '保存できませんでした。')
      toast.error(displayedErrorMessage(locale, error, failureText(locale, titledFailure(title, undefined))))
      if (propagate) throw error
    } finally {
      setSaving(false)
    }
  }, [persist])

  useEffect(() => {
    if (!recovery) return
    registerEditorExitSaveHandler({ tabId: tab.id, type: tab.type, projectKey: tab.projectKey, save: () => save(latest.current, true) })
  }, [recovery, save, tab.id, tab.projectKey, tab.type])

  const wordCount = draftUnits.amount(units)
  return (
    <div className="stage-ch stage-doc">
      <div className="stage-ch-scroll">
        <article className="stage-ch-page">
          <header className="stage-ch-head">
            <div className="stage-ch-kicker">
              <span className="stage-ch-eyebrow">{recovery ? text('正文 · 恢复候选', 'Manuscript · Recovery candidate', '本文 · 復元候補') : projectFile ? text('作品目录 · 文件', 'Book folder · File', '作品フォルダー · ファイル') : text('正文 · 修稿', 'Manuscript · Revision', '本文 · 改稿')}</span>
            </div>
            <div className="stage-ch-titlerow">
              <h1 className="stage-ch-title stage-doc-title">{tab.name}</h1>
              {recovery && (
                <Button variant="primary" size="sm" disabled={saving || !tab.dirty} aria-busy={saving || undefined} title={commandLabel('s')} onClick={() => { void save(latest.current) }}>
                  {saving ? text('保存中…', 'Saving…', '保存中…') : text('保存候选', 'Save candidate', '復元候補を保存')}
                </Button>
              )}
            </div>
            <p className="stage-doc-meta">{wordCount}</p>
          </header>
          <div className="stage-ch-notices">
            {recovery
              ? (
                <Notice title={text('项目恢复候选；不会自动写入正式草稿', 'Project recovery candidate; it is not written to the formal draft automatically', 'プロジェクトの復元候補です。正式な草稿には自動で書き込まれません。')}>
                  {text('保存只更新这份候选。确认内容后，到这一章里另起一稿。', 'Saving only updates this candidate. When it reads right, start a new draft from the chapter.', '保存すると、この復元候補だけが更新されます。内容を確認してから、この章で新しい原稿を作成してください。')}
                </Notice>
              )
              : projectFile
                ? (
                  <Notice title={text('作品目录里的文件，这里只能查看', 'A file in the book folder; read-only here', '作品フォルダー内のファイルです。ここでは閲覧のみ可能です。')}>
                    {text('要修改正文或大纲，请到对应的章节或架构页。', 'To change the text or outline, open the chapter or the Architecture page.', '本文やアウトラインを編集するには、該当する章か「物語の構成」を開いてください。')}
                  </Notice>
                )
                : <Notice title={text('这份修稿已经合并或放弃，只能查看', 'This revision was merged or discarded and is read-only', 'この改稿はマージ済みか破棄済みのため、閲覧のみ可能です。')} />}
          </div>
          <div className="stage-ch-prose" data-readonly={!recovery || undefined}>
            <CodeMirrorEditor
              key={tab.id}
              mode="prose"
              fitContent
              paragraphIndent
              content={tab.content ?? ''}
              filePath={tab.filePath}
              editable={recovery}
              hideStatusBar
              annotationSlot={annotationSlot}
              onCharCountChange={setUnits}
              onChange={value => {
                if (!recovery) return
                latest.current = value
                useEditorStore.getState().updateTabContent(tab.id, value)
              }}
              onSave={recovery ? value => save(value) : undefined}
            />
          </div>
        </article>
      </div>
      <div ref={setAnnotationSlot} className="stage-ch-sheet-slot" />
    </div>
  )
}
