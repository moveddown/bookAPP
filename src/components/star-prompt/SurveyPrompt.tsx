import { X } from 'lucide-react'
import { useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { usePromptLedger } from './prompt-ledger'
import { useOpenLink } from './use-open-link'

export default function SurveyPrompt({ chapter, onEnd }: { chapter: number; onEnd: () => void }) {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const markSurveyOpened = usePromptLedger(s => s.markSurveyOpened)
  const { failed, open } = useOpenLink('user-survey:open', () => {
    markSurveyOpened()
    onEnd()
  })

  return (
    <div className="survey-prompt">
      <p className="survey-prompt-text">
        {text(
          `写到第 ${chapter} 章了。想听听你是怎么用书童的：`,
          `You have reached chapter ${chapter}. Tell us how you use Pagekin: `,
          `第${chapter}章まで書けました。書童の使い方を聞かせてください：`,
        )}
        <button type="button" className="survey-prompt-link" onClick={open}>{text('2 分钟问卷', '2-minute survey', '2分のアンケート')}</button>
      </p>
      <Button variant="icon" size="sm" aria-label={text('关闭', 'Close', '閉じる')} onClick={onEnd}>
        <X size={14} aria-hidden="true" />
      </Button>
      {failed && <p className="survey-prompt-error" role="alert">{t('error.userSurveyOpenFailed')}</p>}
    </div>
  )
}
