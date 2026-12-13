import type { UsageReport } from '../../shared/usage-report'
import type { UsageStatsView } from '../../shared/usage-stats'
import { useLocaleStore } from '../../stores/locale-store'
import { ENVELOPE_LABELS, FIELD_LABELS, REPORT_TITLES } from './report-labels'

type AvailableView = Exclude<UsageStatsView, { state: 'unavailable' }>

function ReportRows({ values, labels }: { values: Readonly<Record<string, unknown>>; labels: Readonly<Record<string, readonly [string, string, string]>> }) {
  const text = useLocaleStore(s => s.text)
  return Object.entries(values).map(([name, value]) => (
    <div key={name} className="usage-stats-field">
      <dt>{text(...labels[name]!)}</dt>
      <dd><code>{`${JSON.stringify(name)}: ${JSON.stringify(value)}`}</code></dd>
    </div>
  ))
}

function Report({ report: { fields, ...envelope } }: { report: UsageReport }) {
  const text = useLocaleStore(s => s.text)
  return (
    <section className="usage-stats-report">
      <h3>{text(...REPORT_TITLES[envelope.kind])}</h3>
      <dl>
        <ReportRows values={envelope} labels={ENVELOPE_LABELS} />
        <ReportRows values={fields} labels={FIELD_LABELS} />
      </dl>
    </section>
  )
}

export default function UsageStatsContents({ view }: { view: AvailableView }) {
  const text = useLocaleStore(s => s.text)
  const time = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className="usage-stats-contents">
      <p>{text(
        '报告不带设备编号。发到 https://stats.orz.md/report，这个地址只接收，不能查看或下载。书童的接收程序不读取也不保存 IP；接收用的 Cloudflare 在境外，会自己保留约 30 天的连接记录。',
        'Reports carry no device ID. They go to https://stats.orz.md/report, which only receives and cannot be viewed or downloaded. Pagekin’s receiver does not read or store IP addresses; it runs on Cloudflare, outside mainland China, which keeps its own connection records for about 30 days.',
        'レポートに端末の番号は含まれません。送り先の https://stats.orz.md/report は受け取り専用で、閲覧もダウンロードもできません。書童の受信プログラムはIPアドレスを読み取らず、保存もしません。中国本土の外にあるCloudflareが、接続記録を約30日間保持します。',
      )}</p>
      {view.state !== 'stopped' && <p>{text(
        '关闭统计会立刻删除本机已记的数。已经发出的删不掉，因为服务器上分不出是谁的。',
        'Turning statistics off deletes what this computer has recorded right away. Reports already sent cannot be deleted, because the server cannot tell whose they are.',
        '統計を無効にすると、このパソコンの記録はすぐに削除されます。送信済みのレポートは、誰のものか区別できないため削除できません。',
      )}</p>}
      {view.lastSentAt && <p>{text(`上次发送：${time(view.lastSentAt)}`, `Last sent: ${time(view.lastSentAt)}`, `前回の送信：${time(view.lastSentAt)}`)}</p>}
      {view.upcoming.length > 0 && (
        <>
          <p className="usage-stats-heading">{view.state === 'on'
            ? text('下一次要发的原文（这一周还在记）', 'Exactly what will be sent next (this week is still being recorded)', '次に送る内容（今週はまだ記録中）')
            : text('开启后会发的原文', 'Exactly what would be sent once turned on', '有効にした場合に送る内容')}</p>
          {view.upcoming.map(report => <Report key={report.id} report={report} />)}
        </>
      )}
      {view.sentNewcomerReports.length > 0 && (
        <>
          <p className="usage-stats-heading">{text('已经发过的新用户进度', 'New user progress already sent', '送信済みの新規ユーザーの進み具合')}</p>
          {view.sentNewcomerReports.map(({ fields, sentAt }) => (
            <section key={JSON.stringify(fields)} className="usage-stats-report">
              <h3>{time(sentAt)}</h3>
              <dl><ReportRows values={fields} labels={FIELD_LABELS} /></dl>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
