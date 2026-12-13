import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Minus, Moon, Plus, Sun } from 'lucide-react'
import type { InterfaceLocale } from '../../../i18n/types'
import { useLocaleStore } from '../../../stores/locale-store'
import { FONT_OPTIONS, useThemeStore, type FontId } from '../../../stores/theme-store'
import { useConfigSwitch } from '../../settings/use-config-switch'
import { Button } from '../../ui/Button'
import { Check } from '../../ui/Check'
import { commandLabel } from '../shortcut-keys'

const JAPANESE_ENDONYM = '日本語'

function Row({ title, desc, control, children, htmlFor }: { title: string; desc?: ReactNode; control: ReactNode; children?: ReactNode; htmlFor?: string }) {
  return (
    <div className="stage-set-row">
      <div>
        {htmlFor ? <label className="stage-set-row-title" htmlFor={htmlFor}>{title}</label> : <p className="stage-set-row-title">{title}</p>}
        {desc && <p className="stage-set-row-desc">{desc}</p>}
      </div>
      <div className="stage-set-row-ctl">{control}</div>
      {children && <div className="stage-set-row-extra">{children}</div>}
    </div>
  )
}

const THEME_KEYS = new Set(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'])

function ThemeChoice() {
  const text = useLocaleStore(s => s.text)
  const theme = useThemeStore(s => s.theme)
  const setTheme = useThemeStore(s => s.setTheme)
  const radios = useRef<(HTMLButtonElement | null)[]>([])
  const themes = [
    { id: 'light', icon: <Sun size={18} aria-hidden="true" />, name: text('浅色', 'Light', 'ライト'), desc: text('纸面与墨色', 'Paper and ink', '紙とインク') },
    { id: 'dark', icon: <Moon size={18} aria-hidden="true" />, name: text('深色', 'Dark', 'ダーク'), desc: text('夜里写作', 'For the night', '夜の執筆に') },
  ] as const
  const selected = themes.findIndex(option => option.id === theme)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!THEME_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? themes.length - 1 : 1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? themes.length - 1 : (selected + step) % themes.length
    if (next !== selected) setTheme(themes[next].id)
    radios.current[next]?.focus()
  }

  return (
    <div className="stage-set-themes" role="radiogroup" aria-label={text('主题', 'Theme', 'テーマ')} onKeyDown={onKeyDown}>
      {themes.map((option, index) => (
        <button key={option.id} ref={element => { radios.current[index] = element }} type="button" role="radio"
          aria-checked={theme === option.id} tabIndex={index === selected ? 0 : -1} className="stage-set-theme"
          data-theme-option={option.id} onClick={() => { if (theme !== option.id) setTheme(option.id) }}>
          {option.icon}
          <span className="stage-set-theme-name">{option.name}</span>
          <span className="stage-set-theme-desc">{option.desc}</span>
        </button>
      ))}
    </div>
  )
}

function FontSelect({ id, value, onChange }: { id: string; value: FontId; onChange: (font: FontId) => void }) {
  const text = useLocaleStore(s => s.text)
  return (
    <select id={id} className="stage-select" value={value} onChange={event => onChange(event.target.value as FontId)}>
      {FONT_OPTIONS.map(option => <option key={option.id} value={option.id}>{text(option.label, option.labelEn, option.labelJa)}</option>)}
    </select>
  )
}

export default function AppearanceSection() {
  const text = useLocaleStore(s => s.text)
  const interfaceLocale = useLocaleStore(s => s.interfaceLocale)
  const setLocale = useLocaleStore(s => s.setLocale)
  const { zoom, zoomIn, zoomOut, zoomReset, uiFont, setUiFont, writingFont, setWritingFont } = useThemeStore()
  const autoOpenNext = useConfigSwitch('autoOpenNextChapterAfterFinalize', false,
    reason => text(`自动打开下一章设置保存失败：${reason}`, `Could not save the open-next-chapter setting: ${reason}`, `次の章を自動で開く設定を保存できませんでした：${reason}`))
  const notifyInBackground = useConfigSwitch('backgroundStageNotifications', true,
    reason => text(`后台通知设置保存失败：${reason}`, `Could not save the background notification setting: ${reason}`, `バックグラウンド通知の設定を保存できませんでした：${reason}`))
  const languageId = useId()
  const uiFontId = useId()
  const writingFontId = useId()
  const writingFontFamily = FONT_OPTIONS.find(option => option.id === writingFont)?.family
  return (
    <div className="stage-set-rows">
      <Row title={text('主题', 'Theme', 'テーマ')} control={<ThemeChoice />} />
      <Row htmlFor={languageId} title={text('界面语言', 'Interface language', '表示言語')}
        desc={text('菜单、按钮与提示的语言。AI 写作用的语言在作品设定里单独设置。', 'Menus, buttons and messages. The language AI writes in is set per book, in setup.', 'メニュー、ボタン、メッセージに使う言語です。AIの執筆言語は作品の設定で個別に選べます。')}
        control={(
          <select id={languageId} className="stage-select" value={interfaceLocale} onChange={event => void setLocale(event.target.value as InterfaceLocale)}>
            <option value="zh-CN">{text('简体中文', 'Simplified Chinese', '中国語（簡体字）')}</option>
            <option value="en-US">English</option>
            <option value="ja-JP">{JAPANESE_ENDONYM}</option>
          </select>
        )} />
      <Row htmlFor={uiFontId} title={text('界面字体', 'Interface font', '画面のフォント')} desc={text('菜单、表单和列表使用的字体。', 'Used for menus, forms and lists.', 'メニュー、フォーム、一覧に使うフォントです。')}
        control={<FontSelect id={uiFontId} value={uiFont} onChange={setUiFont} />} />
      <Row htmlFor={writingFontId} title={text('写作字体', 'Writing font', '執筆用フォント')} desc={text('正文编辑区使用的字体。', 'Used in the manuscript editor.', '本文の編集欄に使うフォントです。')}
        control={<FontSelect id={writingFontId} value={writingFont} onChange={setWritingFont} />}>
        <p className="stage-set-font-sample" style={{ fontFamily: writingFontFamily }}>
          {text('雨从傍晚开始就没有停过。林岚站在空荡的站台上。', 'The rain had not stopped since dusk. Lin Lan stood on the empty platform.', '夕暮れから雨は降りやまなかった。林嵐は誰もいないホームに立っていた。')}
        </p>
      </Row>
      <Row
        title={text('界面缩放', 'Zoom', '画面の拡大率')}
        desc={text(`也可以用 ${commandLabel('=')} 放大、${commandLabel('-')} 缩小、${commandLabel('0')} 还原。`, `Or press ${commandLabel('=')} to zoom in, ${commandLabel('-')} to zoom out, ${commandLabel('0')} to reset.`, `${commandLabel('=')}で拡大、${commandLabel('-')}で縮小、${commandLabel('0')}で元の倍率に戻せます。`)}
        control={(
          <div className="stage-set-zoom" role="group" aria-label={text('界面缩放', 'Zoom', '画面の拡大率')}>
            <Button variant="icon" size="sm" aria-label={text('缩小', 'Zoom out', '縮小')} disabled={zoom <= 0.7} onClick={zoomOut}><Minus size={14} aria-hidden="true" /></Button>
            <output className="stage-set-zoom-value" aria-live="polite">{Math.round(zoom * 100)}%</output>
            <Button variant="icon" size="sm" aria-label={text('放大', 'Zoom in', '拡大')} disabled={zoom >= 1.5} onClick={zoomIn}><Plus size={14} aria-hidden="true" /></Button>
            <Button variant="text" size="sm" disabled={zoom === 1} onClick={zoomReset}>{text('还原', 'Reset', '元に戻す')}</Button>
          </div>
        )}
      />
      <Row
        title={text('定稿后打开下一章', 'Open the next chapter after finalizing', '定稿後に次の章を開く')}
        desc={text('一章定稿与后处理都完成后，自动打开下一章的写作页。不会自动生成正文，也不会覆盖已有草稿。', 'When a chapter is finalized and processed, open the next planned chapter. It never starts writing or overwrites a draft.', '章の定稿と後処理が終わると、次の章の執筆画面を自動で開きます。本文の自動生成や既存の草稿の上書きは行いません。')}
        control={<Check kind="switch" checked={autoOpenNext.enabled} disabled={autoOpenNext.saving} onChange={checked => void autoOpenNext.set(checked)}
          label={<span className="stage-visually-hidden">{text('定稿后打开下一章', 'Open the next chapter after finalizing', '定稿後に次の章を開く')}</span>} />}
      >
        {autoOpenNext.error && <p className="stage-set-error" role="alert">{autoOpenNext.error}</p>}
      </Row>
      <Row
        title={text('在后台时通知我', 'Notify me in the background', 'バックグラウンドで通知')}
        desc={text('书童不在前台时，写作、审稿、修稿或定稿结束会弹系统通知。', 'When Pagekin is in the background, get a system notification when drafting, review, revision or finalizing ends.', 'アプリがバックグラウンドにあるときは、執筆、レビュー、改稿、定稿の完了をシステム通知でお知らせします。')}
        control={<Check kind="switch" checked={notifyInBackground.enabled} disabled={notifyInBackground.saving} onChange={checked => void notifyInBackground.set(checked)}
          label={<span className="stage-visually-hidden">{text('在后台时通知我', 'Notify me in the background', 'バックグラウンドで通知')}</span>} />}
      >
        {notifyInBackground.error && <p className="stage-set-error" role="alert">{notifyInBackground.error}</p>}
      </Row>
    </div>
  )
}
