import { useCharacterStore } from '../../../stores/character-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { openBuiltinEditor } from '../../../stores/open-builtin-editor'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { PreflightExemptButtons, PreflightFindingSource } from '../write/PreflightFindingParts'
import type { BlueprintContinuityNotice } from './use-blueprint-continuity-notice'
import { BlueprintAiFindings } from './BlueprintAiCheckParts'
import type { BlueprintAiCheck } from './use-blueprint-ai-check'

function openCharacter(characterId: string, name: string) {
  useCharacterStore.getState().setSelectedId(characterId)
  openBuiltinEditor('character-editor', name, 'character')
}

export default function BlueprintContinuityNotices({ chapterNumber, notice, ai }: { chapterNumber: number; notice: BlueprintContinuityNotice; ai: BlueprintAiCheck }) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.locale)
  const exempted = notice.exempted(chapterNumber)
  return (
    <>
      {notice.findings(chapterNumber).map(finding => (
        <Notice
          key={finding.stableFactKey}
          tone="warn"
          title={locale === 'en-US' ? finding.issue.enUS : finding.issue.zhCN}
          actions={(
            <>
              <PreflightExemptButtons busy={notice.busy} onExempt={scope => void notice.exempt(chapterNumber, finding, scope)} />
              {finding.characterId && (
                <Button variant="text" size="sm" onClick={() => openCharacter(finding.characterId!, text('角色名单', 'Cast', '登場人物一覧'))}>
                  {text('去看这个角色', 'View character', 'この人物を見る')}
                </Button>
              )}
            </>
          )}
        >
          <p><PreflightFindingSource finding={finding} /></p>
          <p>{locale === 'en-US' ? finding.suggestion.enUS : finding.suggestion.zhCN}</p>
        </Notice>
      ))}
      {exempted && (
        <Notice
          tone="info"
          title={exempted.scope === 'book' ? text('已记下，全书不再提示。', 'Noted. No more reminders in this book.', '記録しました。この作品では以後表示しません。') : text('已记下，这一章不再提示。', 'Noted. No more reminders for this chapter.', '記録しました。この章では以後表示しません。')}
          actions={<Button variant="text" size="sm" disabled={notice.busy} onClick={() => void notice.undo()}>{text('撤销', 'Undo', '取り消す')}</Button>}
        />
      )}
      <BlueprintAiFindings chapterNumber={chapterNumber} ai={ai} />
    </>
  )
}
