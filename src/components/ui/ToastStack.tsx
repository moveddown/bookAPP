/* eslint-disable react-refresh/only-export-components */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CircleCheck, Info, OctagonAlert, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { caughtFailure, failureText } from '../../i18n/app-errors'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from './Button'
import { toastStackMount } from './ink-overlay'

export type ToastTone = 'ok' | 'info' | 'warn' | 'danger'

export interface ToastStackAction {
  label: string
  onClick?: () => void | Promise<void>
  emphasis: 'secondary' | 'text'
}

interface ToastStackInput {
  tone: ToastTone
  message: string
  actions?: ToastStackAction[]
  duration: number
  onDismiss?: () => void
}

interface ToastStackEntry extends ToastStackInput {
  id: number
  postedAt: number
  exiting: boolean
}

const TOAST_STACK_LIMIT = 4
const EXIT_MS = 140

const toneIcons: Record<ToastTone, LucideIcon> = { ok: CircleCheck, info: Info, warn: TriangleAlert, danger: OctagonAlert }

let entries: ToastStackEntry[] = []
let counter = 0
const listeners = new Set<() => void>()
let mount: HTMLElement | null = null
let stackRoot: Root | null = null
const cards = new Map<number, HTMLElement>()
let lastTops = new Map<number, number>()

function publish(next: ToastStackEntry[]) {
  lastTops = new Map([...cards].map(([id, card]) => [id, card.getBoundingClientRect().top]))
  entries = next
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function ensureStack() {
  const target = toastStackMount()
  if (target === mount) return
  stackRoot?.unmount()
  mount = target
  stackRoot = createRoot(target)
  stackRoot.render(<ToastStack />)
}

const liveEntries = (list: ToastStackEntry[]) => list.filter(entry => !entry.exiting)

function dismissToast(id: number) {
  const leaving = liveEntries(entries).find(entry => entry.id === id)
  if (!leaving) return
  leaving.onDismiss?.()
  publish(entries.map(entry => (entry.id === id ? { ...entry, exiting: true } : entry)))
  setTimeout(() => publish(entries.filter(entry => entry.id !== id)), EXIT_MS)
}

const isPinned = (entry: ToastStackInput) => entry.duration <= 0 || entry.tone === 'danger' || Boolean(entry.actions?.length)

function yieldRank(entry: ToastStackEntry, now: number) {
  if (now - entry.postedAt >= entry.duration) return 0
  return entry.tone === 'warn' ? 2 : 1
}

export function pushToast(input: ToastStackInput): () => void {
  ensureStack()
  const now = Date.now()
  const live = liveEntries(entries)
  const same = !input.actions?.length && live.find(entry => !entry.actions?.length && entry.tone === input.tone && entry.message === input.message)
  if (same) {
    publish(entries.map(entry => (entry === same ? { ...entry, postedAt: now } : entry)))
    return () => dismissToast(same.id)
  }
  const ordinary = live.filter(entry => !isPinned(entry))
  const keep = Math.max(0, TOAST_STACK_LIMIT - 1 - (live.length - ordinary.length))
  const victims = ordinary
    .map(entry => ({ id: entry.id, rank: yieldRank(entry, now) }))
    .sort((a, b) => a.rank - b.rank || a.id - b.id)
    .slice(0, Math.max(0, ordinary.length - keep))
  const id = ++counter
  publish([...entries, { ...input, id, postedAt: now, exiting: false }])
  victims.forEach(victim => dismissToast(victim.id))
  return () => dismissToast(id)
}

export function keepToastStackClickable(event: { target: EventTarget | null; preventDefault: () => void }) {
  if (event.target instanceof Element && event.target.closest('.pi-toast-stack')) event.preventDefault()
}

function splitMessage(message: string) {
  const at = message.indexOf('\n\n')
  return at < 0 ? { title: message, text: '' } : { title: message.slice(0, at), text: message.slice(at + 2).trim() }
}

function ToastCard({ entry, paused }: { entry: ToastStackEntry; paused: boolean }) {
  const text = useLocaleStore(s => s.text)
  const remaining = useRef(entry.duration)
  const Icon = toneIcons[entry.tone]
  const { title, text: detail } = splitMessage(entry.message)

  useEffect(() => {
    remaining.current = entry.duration
  }, [entry.postedAt, entry.duration])

  useEffect(() => {
    if (paused || entry.exiting || entry.duration <= 0) return
    const startedAt = Date.now()
    const timer = setTimeout(() => dismissToast(entry.id), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current -= Date.now() - startedAt
    }
  }, [paused, entry.exiting, entry.duration, entry.id, entry.postedAt])

  const run = async (action: ToastStackAction) => {
    try {
      await action.onClick?.()
    } catch (error) {
      pushToast({ tone: 'danger', message: `${text('操作失败', 'Action failed', '操作に失敗しました。')}\n\n${failureText(currentInterfaceLocale(), caughtFailure(error))}`, duration: 8000 })
    } finally {
      dismissToast(entry.id)
    }
  }

  return (
    <div
      ref={card => {
        if (card) cards.set(entry.id, card)
        return () => { cards.delete(entry.id) }
      }}
      className="pi-toast"
      data-tone={entry.tone}
      data-exiting={entry.exiting || undefined}
    >
      <span className="pi-toast-mark" aria-hidden><Icon /></span>
      <div className="pi-toast-body">
        <p className="pi-toast-title">{title}</p>
        {detail && <p className="pi-toast-text">{detail}</p>}
      </div>
      <Button variant="icon" size="sm" aria-label={text('关闭通知', 'Dismiss notification', '通知を閉じる')} onClick={() => dismissToast(entry.id)}>
        <X aria-hidden />
      </Button>
      {entry.actions && entry.actions.length > 0 && (
        <div className="pi-toast-actions">
          {entry.actions.map(action => (
            <Button key={action.label} variant={action.emphasis} size="sm" onClick={() => void run(action)}>{action.label}</Button>
          ))}
        </div>
      )}
    </div>
  )
}

function measureOverflow(stack: HTMLElement, revealNewest: boolean) {
  const last = stack.lastElementChild as HTMLElement | null
  const overflowing = last !== null && last.offsetTop + last.offsetHeight > stack.clientHeight + 1
  const was = stack.hasAttribute('data-overflow')
  stack.toggleAttribute('data-overflow', overflowing)
  stack.style.marginRight = overflowing ? `${stack.clientWidth - stack.offsetWidth}px` : ''
  if (overflowing && (revealNewest || !was)) stack.scrollTop = stack.scrollHeight
}

function ToastStack() {
  const items = useSyncExternalStore(subscribe, () => entries)
  const [paused, setPaused] = useState(false)
  const stackRef = useRef<HTMLDivElement>(null)
  const newestId = useRef(0)
  if (paused && items.length === 0) setPaused(false)

  useLayoutEffect(() => {
    const stack = stackRef.current
    if (stack) {
      const newest = items.at(-1)?.id ?? 0
      measureOverflow(stack, newest > newestId.current)
      newestId.current = Math.max(newestId.current, newest)
    }
    for (const [id, card] of cards) {
      const before = lastTops.get(id)
      if (before === undefined || card.dataset.exiting !== undefined) continue
      card.style.transitionProperty = 'opacity'
      card.style.transform = ''
      const shift = before - card.getBoundingClientRect().top
      if (Math.abs(shift) >= 1) {
        card.style.transform = `translateY(${shift}px)`
        card.getBoundingClientRect()
      }
      card.style.transitionProperty = ''
      card.style.transform = ''
    }
  }, [items])

  useEffect(() => {
    const onResize = () => { if (stackRef.current) measureOverflow(stackRef.current, false) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return (
    <div
      ref={stackRef}
      className="pi-toast-stack"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onWheel={event => event.stopPropagation()}
      onTouchMove={event => event.stopPropagation()}
    >
      {items.map(entry => <ToastCard key={entry.id} entry={entry} paused={paused} />)}
    </div>
  )
}
