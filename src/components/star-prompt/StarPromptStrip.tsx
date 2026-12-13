import { clsx } from 'clsx'
import { Star, X } from 'lucide-react'
import { useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { usePromptLedger } from './prompt-ledger'
import { useOpenLink } from './use-open-link'

export default function StarPromptStrip({ compact = false, onEnd }: { compact?: boolean; onEnd?: () => void }) {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const dismissStar = usePromptLedger(s => s.dismissStar)
  const markStarClicked = usePromptLedger(s => s.markStarClicked)
  const { failed, open } = useOpenLink('official-homepage:open', () => {
    markStarClicked()
    onEnd?.()
  })
  const dismiss = () => {
    dismissStar()
    onEnd?.()
  }

  const error = failed && <p key="error" className="star-strip-error" role="alert">{t('error.officialHomepageOpenFailed')}</p>

  return (
    <div className={clsx('star-strip', compact && 'star-strip--compact')}>
      <Star className="star-strip-star" size={compact ? 14 : 16} aria-hidden="true" />
      {compact && error ? error : <p className="star-strip-text">{text(
        '如果书童帮到了你，请在 GitHub 点个 Star，这对我们意义重大',
        'If Pagekin has helped you, please star us on GitHub — it means a lot to us',
        '書童がお役に立てたなら、GitHub でスターをお願いします。私たちにとって大きな励みになります',
      )}</p>}
      <Button className="star-strip-go" variant={compact ? 'text' : 'secondary'} size="sm" onClick={open}>
        {text('去点 Star', 'Star on GitHub', 'GitHub でスター')}
      </Button>
      <Button className="star-strip-close" variant="icon" size="sm" aria-label={text('关闭', 'Close', '閉じる')} onClick={dismiss}>
        <X size={14} aria-hidden="true" />
      </Button>
      {!compact && error}
    </div>
  )
}
