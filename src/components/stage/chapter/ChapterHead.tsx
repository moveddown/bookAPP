import type { ReactNode } from 'react'
import { chapterLabel } from '../../../shared/chapter-label'
import { getChapterRoleLabels } from '../../../shared/chapter-role'
import { useLocaleStore } from '../../../stores/locale-store'
import { Lifecycle } from '../../ui/Lifecycle'

export default function ChapterHead({ chapterNumber, role, title, version, step, focus }: {
  chapterNumber: number
  role?: string
  title: string
  version: ReactNode
  step: number | null
  focus: boolean
}) {
  const text = useLocaleStore(s => s.text)
  const roleLabels = getChapterRoleLabels(role)
  const roleText = roleLabels ? text(roleLabels.zhCN, roleLabels.enUS, roleLabels.jaJP) : role
  return (
    <header className="stage-ch-head">
      {!focus && (
        <div className="stage-ch-kicker">
          <span className="stage-ch-numeral" aria-hidden="true">{chapterNumber}</span>
          <span className="stage-ch-eyebrow">{roleText ? `${chapterLabel(chapterNumber, text)} · ${roleText}` : chapterLabel(chapterNumber, text)}</span>
        </div>
      )}
      <div className="stage-ch-titlerow">
        <h1 className="stage-ch-title">{title || chapterLabel(chapterNumber, text)}</h1>
        {version}
      </div>
      {!focus && step !== null && (
        <Lifecycle label={text(`第 ${chapterNumber} 章进度`, `Chapter ${chapterNumber} progress`, `第${chapterNumber}章の進捗`)} steps={[text('写作', 'Write', '執筆'), text('审稿', 'Review', 'レビュー'), text('修稿', 'Revise', '改稿'), text('定稿', 'Finalize', '定稿')]} current={step} />
      )}
    </header>
  )
}

