import type { LocalizedText } from '../../../i18n/core'
import { useEffect, useId, useRef, useState } from 'react'
import { Copy, Lock, Trash2 } from 'lucide-react'
import type { LLMCallRecord } from '../../../services/stats-service'
import { sqliteTime } from '../../../shared/sqlite-time'
import { useLocaleStore } from '../../../stores/locale-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { copySafeDiagnostic, useModelCalls } from '../../run/use-model-calls'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { InlineConfirm } from '../../ui/InlineConfirm'
import { StatGrid } from '../../ui/StatGrid'
import { callPurpose, clockTime, compactNumber } from './run-format'
import { pluralEn } from '../../../shared/plural-en'

const LEVEL_TEXT: Record<'info' | 'warn' | 'error', [string, string, string]> = {
  info: ['信息', 'Info', '情報'],
  warn: ['提醒', 'Warning', '警告'],
  error: ['失败', 'Error', '失敗'],
}

export function RunDiagnostics() {
  const text = useLocaleStore(s => s.text)
  return (
    <div className="run-diagnostics">
      <p className="run-note">{text(`诊断信息只用于排查问题，不影响写作 · 版本 ${__APP_VERSION__}`, `Diagnostics are for troubleshooting only and do not affect writing · version ${__APP_VERSION__}`, `問題調査用の診断情報で、執筆には影響しません · バージョン ${__APP_VERSION__}`)}</p>
      <RunLog text={text} />
      <ModelCallLog text={text} />
    </div>
  )
}

function RunLog({ text }: { text: LocalizedText }) {
  const logs = useWorkflowStore(s => s.globalLogs)
  const [follow, setFollow] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const clearButton = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLOListElement>(null)
  const titleId = useId()

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [logs, follow])

  return (
    <section className="run-section" aria-labelledby={titleId}>
      <header className="run-section-head">
        <h3 id={titleId} className="run-section-title">{text('日志', 'Log', 'ログ')}</h3>
        <Check kind="switch" checked={follow} onChange={setFollow} label={text('自动滚动', 'Auto-scroll', '自動スクロール')} />
        <Button ref={clearButton} variant="text" size="sm" disabled={logs.length === 0 || confirming} onClick={() => setConfirming(true)}>
          <Trash2 size={14} aria-hidden />{text('清空日志…', 'Clear log…', 'ログを消去…')}
        </Button>
      </header>
      {confirming && (
        <InlineConfirm
          message={text(`清空后这 ${logs.length} 行日志无法找回。`, `Clearing removes the ${logs.length} log ${pluralEn(logs.length, 'line')} for good.`, `消去するとログ${logs.length}行は復元できません。`)}
          confirmLabel={text('清空', 'Clear', 'すべて消去')}
          cancelLabel={text('保留', 'Keep', '残す')}
          onConfirm={() => { setConfirming(false); useWorkflowStore.getState().clearLogs() }}
          onCancel={() => setConfirming(false)}
          returnFocusRef={clearButton}
        />
      )}
      {logs.length === 0
        ? <p className="run-empty-line">{text('还没有日志。', 'No log yet.', 'ログはまだありません。')}</p>
        : (
          <ol ref={box} className="run-log" aria-label={text('日志内容', 'Log lines', 'ログの内容')}>
            {logs.map((line, index) => (
              <li key={index} className="run-log-line" data-level={line.level}>
                <span className="run-log-time">{line.time}</span>
                <span className="run-log-level">{text(...LEVEL_TEXT[line.level])}</span>
                <span className="run-log-message">{line.message}</span>
              </li>
            ))}
          </ol>
        )}
    </section>
  )
}

function ModelCallLog({ text }: { text: LocalizedText }) {
  const locale = useLocaleStore(s => s.locale)
  const { stats, history, workflowFor } = useModelCalls()
  const count = (value: number | null) => compactNumber(value, locale)
  const titleId = useId()
  return (
    <section className="run-section" aria-labelledby={titleId}>
      <header className="run-section-head">
        <h3 id={titleId} className="run-section-title">{text('AI 调用记录', 'AI calls', 'AI呼び出し履歴')}</h3>
        <p className="run-section-aside"><Lock size={12} aria-hidden />{text('安全诊断不含正文和密钥', 'Safe diagnostics exclude your text and keys', '診断情報に本文やAPIキーは含まれません。')}</p>
      </header>
      {stats && (
        <StatGrid label={text('调用统计', 'Call summary', '呼び出し統計')} items={[
          { id: 'calls', label: text('调用次数', 'Calls', '呼び出し回数'), value: count(stats.totalCalls) },
          { id: 'input', label: text('输入用量', 'Input usage', '入力使用量'), value: count(stats.totalPromptTokens) },
          { id: 'output', label: text('输出用量', 'Output usage', '出力使用量'), value: count(stats.totalCompletionTokens),
            hint: stats.knownUsageCalls < stats.totalCalls ? text(`${stats.totalCalls - stats.knownUsageCalls} 次未上报用量`, `${stats.totalCalls - stats.knownUsageCalls} ${pluralEn(stats.totalCalls - stats.knownUsageCalls, 'call')} without usage`, `${stats.totalCalls - stats.knownUsageCalls}回分の使用量が未報告`) : undefined },
          { id: 'failed', label: text('失败', 'Failed', '失敗'), value: count(stats.failedCalls) },
        ]} />
      )}
      {history.length === 0
        ? <p className="run-empty-line">{text('还没有调用记录。', 'No AI calls yet.', '呼び出し履歴はまだありません。')}</p>
        : (
          <div className="run-table-frame">
            <table className="run-table">
              <thead>
                <tr>
                  <th scope="col">{text('时间', 'Time', '時刻')}</th>
                  <th scope="col">{text('用途', 'Purpose', '用途')}</th>
                  <th scope="col">{text('模型', 'Model', 'モデル')}</th>
                  <th scope="col" data-align="end">{text('输入', 'Input', '入力')}</th>
                  <th scope="col" data-align="end">{text('输出', 'Output', '出力')}</th>
                  <th scope="col" data-align="end">{text('耗时', 'Time taken', '所要時間')}</th>
                  <th scope="col">{text('状态', 'Status', '状態')}</th>
                  <th scope="col"><span className="run-visually-hidden">{text('诊断', 'Diagnostics', '診断')}</span></th>
                </tr>
              </thead>
              <tbody>
                {history.map(call => <CallRow key={call.id} call={call} text={text} onCopy={() => void copySafeDiagnostic(call, workflowFor(call), locale)} />)}
              </tbody>
            </table>
          </div>
        )}
    </section>
  )
}

function CallRow({ call, text, onCopy }: { call: LLMCallRecord; text: LocalizedText; onCopy: () => void }) {
  const locale = useLocaleStore(s => s.locale)
  const usage = (value: number | null) => value === null ? '—' : value.toLocaleString(locale)
  return (
    <tr>
      <td className="run-table-num">{clockTime(sqliteTime(call.createdAt), locale)}</td>
      <td>{callPurpose(call.purpose, text)}</td>
      <td>{call.modelName || '—'}</td>
      <td className="run-table-num" data-align="end">{usage(call.promptTokens)}</td>
      <td className="run-table-num" data-align="end">{usage(call.completionTokens)}</td>
      <td className="run-table-num" data-align="end">{text(`${(call.durationMs / 1000).toFixed(1)} 秒`, `${(call.durationMs / 1000).toFixed(1)}s`, `${(call.durationMs / 1000).toFixed(1)}秒`)}</td>
      <td><span className="run-badge" data-tone={call.success ? 'ok' : 'danger'}>{call.success ? text('成功', 'OK', '成功') : text('失败', 'Failed', '失敗')}</span></td>
      <td data-align="end">
        <Button variant="icon" size="sm" aria-label={text('复制安全诊断', 'Copy safe diagnostics', '安全な診断情報をコピー')} title={text('复制安全诊断', 'Copy safe diagnostics', '安全な診断情報をコピー')} onClick={onCopy}>
          <Copy size={14} aria-hidden />
        </Button>
      </td>
    </tr>
  )
}
