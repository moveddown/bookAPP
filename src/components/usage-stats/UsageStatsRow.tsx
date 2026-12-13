import { useEffect, useState } from 'react'
import { failureText } from '../../i18n/app-errors'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'
import { Check } from '../ui/Check'
import UsageStatsContents from './UsageStatsContents'
import { useUsageStats } from './usage-stats-store'

export default function UsageStatsRow() {
  const text = useLocaleStore(s => s.text)
  const { view, load, choose, choice: { saving, failure } } = useUsageStats()
  const [showContents, setShowContents] = useState(false)

  useEffect(() => { void load() }, [load])

  if (view.state === 'unavailable') return null
  const title = text('匿名使用统计', 'Anonymous usage statistics', '匿名の利用統計')

  return (
    <div className="stage-set-row">
      <div>
        <p className="stage-set-row-title">{title}</p>
        <p className="stage-set-row-desc">{view.state === 'stopped'
          ? text('统计已经停止收集，书童不再记录或发送。', 'Collection has ended. Pagekin no longer records or sends anything.', '収集は終了しました。書童は記録も送信も行いません。')
          : text(
            '每周发送一次用了哪些功能、定稿最多的作品大约有多少章。新用户还会发送配置和首次写作的进度，以及首次连接失败的类别。不发送作品内容、书名、提示词、文件路径和 API Key。',
            'Once a week, sends which features you used and roughly how many finalized chapters your longest book has. For new users, also sends progress through setup and first writing, and the kind of failure if the first connection test fails. Never sends your writing, book titles, prompts, file paths or API keys.',
            '使った機能と、定稿が最も多い作品のおおよその章数を週に1回送信します。新規ユーザーの場合は、設定と最初の執筆の進み具合、最初の接続失敗の種類も送信します。作品の内容、タイトル、プロンプト、ファイルのパス、APIキーは送信しません。',
          )}</p>
        {failure && <p className="stage-set-error" role="alert">{failureText(currentInterfaceLocale(), failure)}</p>}
      </div>
      <div className="stage-set-row-ctl">
        <Button variant="text" size="sm" aria-expanded={showContents} onClick={() => { void load(); setShowContents(shown => !shown) }}>{text('查看内容', 'View contents', '内容を見る')}</Button>
        <Check kind="switch" checked={view.state === 'on'} disabled={saving || view.state === 'stopped'} onChange={enabled => void choose(enabled)}
          label={<span className="stage-visually-hidden">{title}</span>} />
      </div>
      {showContents && <div className="stage-set-row-extra"><UsageStatsContents view={view} /></div>}
    </div>
  )
}
