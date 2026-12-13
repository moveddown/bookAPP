import type { LocalizedText } from '../../../i18n/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Lock, RotateCcw } from 'lucide-react'
import { DRAFT_STATUS_INFO } from '../../../shared/draft-status'
import { LatestRequestGate } from '../../../shared/latest-request-gate'
import { useDraftStore } from '../../../stores/draft-store'
import { currentInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { displayedErrorMessage } from '../../../i18n/app-errors'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { sameProjectSessionContext, projectSessionContextFromProject } from '../../../shared/project-session-context'
import { sqliteTime } from '../../../shared/sqlite-time'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Notice } from '../../ui/Notice'
import { toast } from '../../ui/Toast'
import RevertDialog from './RevertDialog'
import { useVersionHistory, type VersionComparison, type VersionKind, type VersionRecord } from './use-version-history'
import { diffProse } from './version-diff'
import { pluralEn } from '../../../shared/plural-en'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

const TYPE_NAMES: Record<VersionKind, readonly [string, string, string]> = {
  draft: DRAFT_STATUS_INFO.draft.label,
  refined: DRAFT_STATUS_INFO.revised.label,
  final: DRAFT_STATUS_INFO.finalized.label,
  superseded: DRAFT_STATUS_INFO.superseded.label,
}

function versionName(version: VersionRecord, text: LocalizedText): string {
  const [zh, en, ja] = TYPE_NAMES[version.type]
  return text(`${zh} v${version.version}`, `${en} v${version.version}`, `${ja} v${version.version}`)
}

function comparisonHint(reading: boolean, missingPicked: boolean, text: LocalizedText): string {
  if (reading) return text('正在读取…', 'Loading…', '読み込み中…')
  if (missingPicked) return text('这一稿已不存在，可能已被删除，请另选一稿。', 'This version no longer exists. It may have been deleted. Pick another version.', 'この原稿はすでに削除された可能性があります。別の原稿を選んでください。')
  return text('选一稿，与当前稿逐字对比。', 'Pick a version to compare it with the current draft.', '現在の原稿と一字ずつ比較する原稿を選んでください。')
}

function DiffView({ older, current }: { older: string; current: string }) {
  const text = useLocaleStore(s => s.text)
  const diff = useMemo(() => diffProse(older, current), [older, current])
  return (
    <>
      <p className="stage-hist-stats">
        {diff.added + diff.removed === 0
          ? <span>{text('与当前稿相同', 'Same as the current draft', '現在の原稿と同じです')}</span>
          : <>
            <span data-kind="added">{text(`新增 ${diff.added} 处`, `${diff.added} added`, `追加${diff.added}か所`)}</span>
            <span data-kind="removed">{text(`删去 ${diff.removed} 处`, `${diff.removed} removed`, `削除${diff.removed}か所`)}</span>
          </>}
        <span className="stage-hist-readonly"><Lock size={12} aria-hidden="true" />{text('只读对比，不能在这里编辑', 'Read-only comparison. Nothing here can be edited.', '比較は読み取り専用です。ここでは編集できません。')}</span>
      </p>
      <article className="stage-hist-page" aria-label={text('与当前稿的差异', 'Differences from the current draft', '現在の原稿との差分')} aria-readonly="true">
        {diff.paragraphs.map((paragraph, index) => (
          <p key={index}>
            {paragraph.map((segment, part) => segment.kind === 'added'
              ? <ins key={part}>{segment.text}</ins>
              : segment.kind === 'removed' ? <del key={part}>{segment.text}</del> : <span key={part}>{segment.text}</span>)}
          </p>
        ))}
      </article>
    </>
  )
}

function SlowLoading() {
  const text = useLocaleStore(s => s.text)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), 150)
    return () => window.clearTimeout(timer)
  }, [])
  return shown ? <p className="stage-hist-help stage-hist-loading" role="status">{text('正在读取…', 'Loading…', '読み込み中…')}</p> : null
}

export default function StageHistory({ projectKey }: { projectKey: string }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const draftUnits = useDraftUnits()
  const project = useProjectStore(s => s.currentProject)
  const draftsByChapter = useDraftStore(s => s.draftsByChapter)
  const draftSession = useDraftStore(s => s.dataProjectSession)
  const { chapters, loading, selectedChapter, selectChapter, versions, versionsLoading, versionsFailed, reloadVersions, readComparison, createRollbackDraft } = useVersionHistory(projectKey)
  const [selectedVersionId, setSelectedVersionId] = useState<number | null>(null)
  const [comparison, setComparison] = useState<VersionComparison | null>(null)
  const [missingPicked, setMissingPicked] = useState(false)
  const [reverting, setReverting] = useState(false)
  const [revertOpen, setRevertOpen] = useState(false)
  const comparisonReads = useRef(new LatestRequestGate())

  const draftCounts = sameProjectSessionContext(draftSession, projectSessionContextFromProject(project)) ? draftsByChapter : null
  const ordered = useMemo(() => [...versions].sort((left, right) => right.version - left.version), [versions])
  const latest = ordered[0]
  const finalized = versions.some(version => version.type === 'final')
  const selected = ordered.find(version => version.id === selectedVersionId) ?? null
  const chapter = chapters.find(candidate => candidate.number === selectedChapter)

  const formatTime = (value: string) => sqliteTime(value).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  const sessionLease = project?.sessionLease
  const [pickLease, setPickLease] = useState(sessionLease)
  if (pickLease !== sessionLease) {
    setPickLease(sessionLease)
    setSelectedVersionId(null)
    setComparison(null)
    setMissingPicked(false)
  }

  const pickChapter = (chapterNumber: number) => {
    comparisonReads.current.begin()
    setSelectedVersionId(null)
    setComparison(null)
    setMissingPicked(false)
    selectChapter(chapterNumber)
  }

  const reloadDraftCounts = () => {
    const session = projectSessionContextFromProject(useProjectStore.getState().currentProject)
    if (session) void useDraftStore.getState().loadAllDrafts(session.projectPath, session)
  }

  const pickVersion = async (versionId: number) => {
    const request = comparisonReads.current.begin()
    setSelectedVersionId(versionId)
    setComparison(null)
    setMissingPicked(false)
    try {
      const next = await readComparison(versionId)
      if (!comparisonReads.current.isLatest(request)) return
      if (next === 'missing') {
        setSelectedVersionId(null)
        setMissingPicked(true)
        reloadVersions()
        reloadDraftCounts()
      } else if (next === null) {
        setSelectedVersionId(null)
      } else setComparison(next)
    } catch (error) {
      if (!comparisonReads.current.isLatest(request)) return
      setSelectedVersionId(null)
      const reason = displayedErrorMessage(currentInterfaceLocale(), error)
      toast.error(text(`读取这一稿失败：${reason}`, `Could not read this version: ${reason}`, `この原稿を読み込めませんでした：${reason}`))
    }
  }

  const revert = async () => {
    if (!selected || selectedChapter === null) return
    setReverting(true)
    try {
      const created = await createRollbackDraft(selected.id, finalized)
      if (created === null) return
      setRevertOpen(false)
      if (!created.created) toast.info(text(`这一章已有一份内容相同的重开稿（草稿 v${created.version}），没有再新建。`, `This chapter already has a reopened draft with the same text (draft v${created.version}), so nothing new was created.`, `この章には同じ内容で開き直した原稿（草稿 v${created.version}）があるため、新しい草稿は作成していません。`))
      else toast.success(created.version === null
        ? text('已新建回滚草稿，原有各稿都保留', 'Rollback draft created. Every earlier version is kept.', '巻き戻し用の草稿を作成しました。以前の原稿はすべて保持されています。')
        : text(`已新建草稿 v${created.version}，原有各稿都保留`, `Draft v${created.version} created. Every earlier version is kept.`, `草稿 v${created.version}を作成しました。以前の原稿はすべて保持されています。`))
      reloadDraftCounts()
      comparisonReads.current.begin()
      setSelectedVersionId(null)
      setComparison(null)
    } catch (error) {
      const reason = displayedErrorMessage(currentInterfaceLocale(), error)
      toast.error(text(`回退失败：${reason}`, `Could not revert: ${reason}`, `元に戻せませんでした：${reason}`))
    } finally {
      setReverting(false)
    }
  }

  if (!loading && chapters.length === 0) {
    return (
      <div className="stage-hist stage-hist--empty">
        <EmptyState
          heading={text('还没有可回看的章节', 'No chapters to look back on yet', '振り返る章はまだありません')}
          description={text('每章的草稿、修稿和定稿都会留在这里。先在蓝图里规划章节。', 'Every draft, revision and final of each chapter is kept here. Plan chapters in the blueprint first.', '各章の草稿、改稿、定稿はここに残ります。まずブループリントで章を計画してください。')}
          action={<Button variant="primary" onClick={() => navigate({ kind: 'stage', stage: 'blueprint' })}>{text('打开蓝图', 'Open blueprint', 'ブループリントを開く')}</Button>}
        />
      </div>
    )
  }

  return (
    <div className="stage-hist-frame">
      <div className="stage-hist">
        <nav className="stage-hist-col stage-hist-chapters" aria-label={text('章节', 'Chapters', '章')}>
          <div className="stage-hist-pad">
            <h1 className="stage-hist-title">{text('版本历史', 'Version history', 'バージョン履歴')}</h1>
            <p className="stage-hist-help">{text('每章的草稿、修稿和定稿都会留下记录。', 'Every draft, revision and final of each chapter is kept.', '各章の草稿、改稿、定稿の履歴が残ります。')}</p>
          </div>
          <ol className="stage-hist-list">
            {chapters.map(item => {
              const count = draftCounts ? (draftCounts[item.number]?.length ?? 0) : undefined
              return (
                <li key={item.number}>
                  <button
                    type="button"
                    className="stage-hist-chapter"
                    aria-current={item.number === selectedChapter ? 'true' : undefined}
                    data-empty={count === 0 || undefined}
                    onClick={() => pickChapter(item.number)}
                  >
                    <span className="stage-hist-no">{String(item.number).padStart(2, '0')}</span>
                    <span className="stage-hist-name">{item.title}</span>
                    {count !== undefined && <small>{count === 0 ? text('未开始', 'Not started', '未着手') : text(`${count} 稿`, `${count} ${pluralEn(count, 'draft')}`, `原稿${count}件`)}</small>}
                  </button>
                </li>
              )
            })}
          </ol>
        </nav>

        <section className="stage-hist-col stage-hist-versions" aria-label={text('这一章的各稿', 'Versions of this chapter', 'この章の原稿')}>
          {chapter ? <>
            <div className="stage-hist-eyebrow">{text(`第 ${chapter.number} 章`, `Chapter ${chapter.number}`, `第${chapter.number}章`)}</div>
            <h2 className="stage-hist-chapter-title">{chapter.title}</h2>
            {versionsLoading
              ? <SlowLoading key={chapter.number} />
              : versionsFailed
              ? (
                <Notice tone="warn" title={text('没能读出这一章的各稿', 'Could not read the versions of this chapter', 'この章の原稿を読み込めませんでした。')}
                  actions={<Button variant="secondary" size="sm" onClick={reloadVersions}>{text('重新读取', 'Read again', '再読み込み')}</Button>}>
                  {text('这次没读出来，可以重新读取。', 'This read did not go through. You can read again.', '今回は読み込めませんでした。再読み込みできます。')}
                </Notice>
              )
              : ordered.length === 0
              ? <p className="stage-hist-help">{text('这一章还没有稿。写出第一稿后会出现在这里。', 'No drafts yet. The first draft will appear here.', 'この章にはまだ原稿がありません。最初の草稿を書くとここに表示されます。')}</p>
              : (
                <ol className="stage-hist-timeline" aria-label={text('版本时间线', 'Version timeline', 'バージョンのタイムライン')}>
                  {ordered.map(version => (
                    <li key={version.id} data-kind={version.type}>
                      <button
                        type="button"
                        className="stage-hist-version"
                        aria-pressed={version.id === selectedVersionId}
                        onClick={() => void pickVersion(version.id)}
                      >
                        <span className="stage-hist-node" aria-hidden="true" />
                        <span className="stage-hist-version-name">
                          {versionName(version, text)}
                          {version === latest && <span className="stage-hist-badge">{text('当前', 'Current', '現在')}</span>}
                          {version.dependencies_stale && version.type !== 'final' && version.type !== 'superseded' && (
                            <span
                              className="stage-hist-badge"
                              data-tone="warn"
                              title={text(
                                '此草稿生成时使用的前文来源已变化或不再是当前定稿；草稿会保留，但连续性需要复核。',
                                'A prior source used to generate this draft changed or is no longer the current final. The draft is preserved, but its continuity needs review.',
                                '草稿の生成に使った前章までの本文に変更があるか、現在の定稿と一致しません。草稿は保持されていますが、整合性を確認してください。',
                              )}
                            >
                              {text('来源已过期', 'Source changed', '参照元が変更されています')}
                            </span>
                          )}
                        </span>
                        <span className="stage-hist-meta">
                          {draftUnits.amount(version.word_count)} · {formatTime(version.created_at)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
          </> : <p className="stage-hist-help">{text('从左边选一章，查看它的各稿。', 'Pick a chapter on the left to see its versions.', '左側で章を選ぶと、その章の原稿を確認できます。')}</p>}
        </section>

        <section className="stage-hist-col stage-hist-diff" aria-label={text('对比', 'Comparison', '比較')}>
          {selected && comparison && latest ? <>
            <header className="stage-hist-diff-head">
              <div className="stage-hist-pair">
                <span className="stage-hist-tag">{versionName(selected, text)} · {formatTime(selected.created_at)}</span>
                <ArrowRight size={14} aria-hidden="true" />
                <span className="stage-hist-tag">{text('当前', 'Current', '現在')} · {versionName(latest, text)}</span>
              </div>
              {selected !== latest && (
                <Button variant="secondary" onClick={() => setRevertOpen(true)}>
                  <RotateCcw size={14} aria-hidden="true" />{text('回退到此版本…', 'Revert to this version…', 'このバージョンに戻す…')}
                </Button>
              )}
            </header>
            {comparison.current === null
              ? <p className="stage-hist-help">{text('这一章还没有当前稿。', 'This chapter has no current draft.', 'この章にはまだ現在の原稿がありません。')}</p>
              : <DiffView older={comparison.older} current={comparison.current} />}
          </> : (
            <p className="stage-hist-help stage-hist-hint" role="status">{comparisonHint(selectedVersionId !== null, missingPicked, text)}</p>
          )}
        </section>

        {selected && latest && selectedChapter !== null && (
          <RevertDialog
            open={revertOpen}
            onOpenChange={setRevertOpen}
            chapterNumber={selectedChapter}
            source={versionName(selected, text)}
            nextVersion={latest.version + 1}
            current={versionName(latest, text)}
            finalized={finalized}
            busy={reverting}
            onConfirm={() => void revert()}
          />
        )}
      </div>
    </div>
  )
}
