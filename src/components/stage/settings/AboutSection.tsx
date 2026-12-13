import { Star } from 'lucide-react'
import { APP_BRAND } from '../../../shared/brand'
import { activeInterfaceLocale, useLocaleStore } from '../../../stores/locale-store'
import { usePromptLedger } from '../../star-prompt/prompt-ledger'
import { surveyAvailable } from '../../star-prompt/spine-prompt'
import StarPromptStrip from '../../star-prompt/StarPromptStrip'
import { useOpenLink } from '../../star-prompt/use-open-link'
import { Button } from '../../ui/Button'
import UsageStatsRow from '../../usage-stats/UsageStatsRow'
import { UpdateSettings } from '../StageUpdate'

function GitHubSupportRow() {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const { failed, open } = useOpenLink('official-homepage:open', () => undefined)

  return (
    <div className="stage-set-row">
      <div>
        <p className="stage-set-row-title">{text('在 GitHub 上支持书童', 'Support Pagekin on GitHub', 'GitHubで書童を応援する')}</p>
        <p className="stage-set-row-desc">{text(
          '书童免费开源。觉得好用，就去 GitHub 点个 Star，让更多写长篇的作者找到它；有问题或想法，也欢迎去讨论区说。',
          'Pagekin is free and open source. If it helps you, give it a star on GitHub so more novelists can find it. Questions and ideas are welcome in Discussions.',
          '書童は無料のオープンソースです。役に立ったら、GitHubでStarを付けてください。ほかの長編作家にも見つけてもらいやすくなります。質問やアイデアはDiscussionsへどうぞ。',
        )}</p>
        {failed && <p className="stage-set-error" role="alert">{t('error.officialHomepageOpenFailed')}</p>}
      </div>
      <div className="stage-set-row-ctl">
        <Button variant="secondary" size="sm" onClick={open}>
          <Star size={13} aria-hidden="true" />{text('去 GitHub 点 Star', 'Star on GitHub', 'GitHubでStarする')}
        </Button>
      </div>
    </div>
  )
}

function UserSurveyRow() {
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const { failed, open } = useOpenLink('user-survey:open', usePromptLedger(s => s.markSurveyOpened))

  return (
    <div className="stage-set-row">
      <div>
        <p className="stage-set-row-title">{text('说说你怎么用书童', 'Tell us how you use Pagekin', '書童の使い方を教えてください')}</p>
        <p className="stage-set-row-desc">{text('13 道题，大约 2 分钟，在腾讯问卷里填。', '13 questions, about 2 minutes, on Tencent Survey.', '全13問、約2分です。Tencentのアンケートで回答します。')}</p>
        {failed && <p className="stage-set-error" role="alert">{t('error.userSurveyOpenFailed')}</p>}
      </div>
      <div className="stage-set-row-ctl">
        <Button variant="secondary" size="sm" onClick={open}>{text('去填问卷', 'Take the survey', 'アンケートに答える')}</Button>
      </div>
    </div>
  )
}

export default function AboutSection() {
  const text = useLocaleStore(s => s.text)
  const starDismissed = usePromptLedger(s => s.starDismissed)
  const surveyShown = useLocaleStore(s => surveyAvailable(activeInterfaceLocale(s)))
  return (
    <div className="stage-set-rows">
      <div className="stage-set-about">
        <span className="stage-set-about-mark" aria-hidden="true" />
        <div>
          <p className="stage-set-about-name">{text(`${APP_BRAND.zhName} ${APP_BRAND.enName}`, APP_BRAND.enName, APP_BRAND.enName)}</p>
          <p className="stage-set-about-former">{text(`原名「${APP_BRAND.formerZhName}」`, `Formerly “${APP_BRAND.formerEnName}”`, `旧称「${APP_BRAND.formerEnName}」`)}</p>
          <p className="stage-set-about-version">{text('版本', 'Version', 'バージョン')} <span className="pi-num">{__APP_VERSION__}</span></p>
        </div>
      </div>
      <p className="stage-set-about-text">{text(
        '面向长篇小说的本地写作工具。作品都存在你的电脑上，每一步都可以交给你选的模型协助。',
        'A local writing tool for long-form fiction. Your books stay on your computer, and every step can be assisted by the models you choose.',
        '長編小説を手元のパソコンで書くためのツールです。作品はパソコンに保存され、どの工程でも選んだモデルに手伝ってもらえます。',
      )}</p>
      {starDismissed ? <GitHubSupportRow /> : <StarPromptStrip />}
      {surveyShown && <UserSurveyRow />}
      <UsageStatsRow />
      <UpdateSettings />
    </div>
  )
}
