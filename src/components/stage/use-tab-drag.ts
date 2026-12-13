import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'

const PRIMARY_BUTTON = 1
const DRAG_THRESHOLD = 5
const EDGE_ZONE = 32
const EDGE_SPEED = 1.4

type Press = { pointerId: number; tabId: string; startX: number; grab: number }
type Gesture =
  | Press & { phase: 'pressed' }
  | Press & { phase: 'dragging'; tab: HTMLElement; x: number; leftmost: number; rightmost: number; target: number; stop: () => void }

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const tabsOf = (strip: HTMLElement) => [...strip.children] as HTMLElement[]

export function useTabDrag({ tabIds, onSelect, onMove }: {
  tabIds: readonly string[]
  onSelect: (tabId: string) => void
  onMove: (tabId: string, index: number) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)

  const revealActive = useCallback(() => {
    if (gesture.current) return
    strip.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])

  const follow = () => {
    const list = strip.current
    const drag = gesture.current
    if (!list || drag?.phase !== 'dragging') return
    const tabs = tabsOf(list)
    const from = tabs.indexOf(drag.tab)
    const { width } = drag.tab.getBoundingClientRect()
    const last = tabs[tabs.length - 1]
    const pointer = clamp(drag.x - list.getBoundingClientRect().left, 0, list.clientWidth) + list.scrollLeft
    const left = clamp(pointer - drag.grab, tabs[0].offsetLeft, last.offsetLeft + last.offsetWidth - width)
    const center = (tab: HTMLElement) => tab.offsetLeft + tab.offsetWidth / 2
    const passedLeft = tabs.slice(0, from).filter(tab => left < center(tab)).length
    const passedRight = tabs.slice(from + 1).filter(tab => left + width > center(tab)).length
    drag.target = from - passedLeft + passedRight
    const room = width + parseFloat(getComputedStyle(list).columnGap)
    tabs.forEach((tab, index) => {
      const shift = index === from ? left - tab.offsetLeft
        : index > from && index <= drag.target ? -room
          : index < from && index >= drag.target ? room
            : 0
      tab.style.transform = shift ? `translateX(${shift}px)` : ''
    })
  }

  const finish = useCallback((commit?: (tabId: string, target: number) => void) => {
    const list = strip.current
    const drag = gesture.current
    if (!list || drag?.phase !== 'dragging') return
    drag.stop()
    gesture.current = null
    const shown = new Map(tabsOf(list).map(tab => [tab, tab.getBoundingClientRect().left]))
    for (const tab of shown.keys()) {
      tab.style.transition = 'none'
      tab.style.transform = ''
    }
    delete drag.tab.dataset.dragging
    commit?.(drag.tabId, drag.target)
    revealActive()
    for (const [tab, left] of shown) {
      const shift = left - tab.getBoundingClientRect().left
      if (shift) tab.style.transform = `translateX(${shift}px)`
    }
    list.getBoundingClientRect()
    for (const tab of shown.keys()) {
      tab.style.transition = ''
      tab.style.transform = ''
    }
  }, [revealActive])

  const start = (press: Press, tab: HTMLElement, x: number) => {
    const list = strip.current!
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish()
    }
    let frame = 0
    let previous = performance.now()
    const keepUp = (now: number) => {
      const drag = gesture.current
      if (drag?.phase !== 'dragging') return
      const bounds = list.getBoundingClientRect()
      const pull = (drag.x < drag.rightmost ? Math.min(0, drag.x - bounds.left - EDGE_ZONE) : 0)
        + (drag.x > drag.leftmost ? Math.max(0, drag.x - bounds.right + EDGE_ZONE) : 0)
      if (pull) list.scrollLeft += clamp(pull / EDGE_ZONE, -1, 1) * EDGE_SPEED * (now - previous)
      follow()
      previous = now
      frame = requestAnimationFrame(keepUp)
    }
    frame = requestAnimationFrame(keepUp)
    window.addEventListener('keydown', onKeyDown, true)
    gesture.current = {
      ...press, phase: 'dragging', tab, x, leftmost: Math.min(press.startX, x), rightmost: Math.max(press.startX, x),
      target: tabsOf(list).indexOf(tab),
      stop: () => {
        cancelAnimationFrame(frame)
        window.removeEventListener('keydown', onKeyDown, true)
      },
    }
    tab.dataset.dragging = ''
    follow()
  }

  const letGo = useCallback((commit?: (tabId: string, target: number) => void) => {
    if (gesture.current?.phase === 'pressed') {
      gesture.current = null
      revealActive()
    } else {
      finish(commit)
    }
  }, [revealActive, finish])

  const order = tabIds.join('\n')
  useLayoutEffect(() => letGo(), [order, letGo])
  useEffect(() => () => { if (gesture.current?.phase === 'dragging') gesture.current.stop() }, [])

  const onPointer = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (current?.pointerId !== event.pointerId) return
    if (current.phase === 'dragging') {
      current.x = event.clientX
      current.leftmost = Math.min(current.leftmost, event.clientX)
      current.rightmost = Math.max(current.rightmost, event.clientX)
      follow()
    }
    if (!(event.buttons & PRIMARY_BUTTON)) {
      letGo((tabId, target) => flushSync(() => onMove(tabId, target)))
    } else if (current.phase === 'pressed' && Math.abs(event.clientX - current.startX) >= DRAG_THRESHOLD) {
      start(current, event.currentTarget.parentElement!, event.clientX)
    }
  }
  const onPointerLost = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId === event.pointerId) letGo()
  }

  return {
    strip,
    revealActive,
    labelHandlers: (tabId: string) => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType !== 'mouse' || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        gesture.current = {
          phase: 'pressed', pointerId: event.pointerId, tabId, startX: event.clientX,
          grab: event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left,
        }
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        onSelect(tabId)
      },
      onPointerMove: onPointer,
      onPointerUp: onPointer,
      onPointerCancel: onPointerLost,
      onLostPointerCapture: onPointerLost,
      onClick: ({ nativeEvent }: MouseEvent<HTMLElement>) => {
        if (!(nativeEvent instanceof window.PointerEvent && nativeEvent.pointerType === 'mouse')) onSelect(tabId)
      },
    }),
  }
}
