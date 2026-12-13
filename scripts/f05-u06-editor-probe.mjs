export function installEditorInteractionProbe({ action, expectedDocument, editorSelector, diagnostic, cpuProfileTitle }) {
  const editor = document.querySelector(editorSelector)
  if (!editor) throw new Error('PERF_EDITOR_MISSING')
  const view = editor.cmTile?.root?.view
  if (!view?.state?.doc || !view.state.selection?.main) throw new Error('PERF_EDITOR_STATE_UNAVAILABLE')
  const firstLine = () => {
    const line = editor.querySelector('.cm-line')?.cloneNode(true)
    line?.querySelector('.cm-lp-paperhead')?.remove()
    return line?.textContent ?? ''
  }
  const before = view.state.selection.main
  const nativeSelection = window.getSelection()
  if (!document.hasFocus()) throw new Error('PERF_WINDOW_NOT_FOCUSED')
  if (view.state.doc.toString() !== expectedDocument || before.anchor !== 0 || before.head !== 0 || nativeSelection?.toString()) {
    throw new Error('PERF_PRESTATE_MISMATCH')
  }
  let settle, fail
  window.__u06EditorProbe = new Promise((resolve, reject) => { settle = resolve; fail = reject })
  const longTasks = []
  const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
    ? new PerformanceObserver(list => longTasks.push(...list.getEntries())) : null
  observer?.observe({ entryTypes: ['longtask'] })
  let start = null
  let firstVisibleAt = null
  let frameChecks = 0
  let profileStarted = false
  const eventType = action === 'input' ? 'beforeinput' : 'keydown'
  const terminal = () => {
    const selection = view.state.selection.main
    const browserSelection = window.getSelection()
    const documentMatches = action === 'input'
      ? view.state.doc.toString() === `测${expectedDocument}`
      : view.state.doc.toString() === expectedDocument
    const caretOrSelectionMatches = action === 'input'
      ? selection.anchor === 1 && selection.head === 1 && !!browserSelection?.isCollapsed
      : selection.anchor === 0 && selection.head === 1 && view.state.sliceDoc(0, 1) === '春' && browserSelection?.toString() === '春'
    const line = editor.querySelector('.cm-line')
    const lineText = firstLine()
    const editorRect = editor.getBoundingClientRect()
    const lineRect = line?.getBoundingClientRect()
    const browserRange = browserSelection?.rangeCount ? browserSelection.getRangeAt(0) : null
    const rangeRect = browserRange?.getBoundingClientRect()
    let nativeAnchor = null, nativeHead = null, nativeRangeStart = null, nativeRangeEnd = null, nativeSelectionError = null
    if (browserSelection?.anchorNode && browserSelection.focusNode) {
      try {
        nativeAnchor = view.posAtDOM(browserSelection.anchorNode, browserSelection.anchorOffset)
        nativeHead = view.posAtDOM(browserSelection.focusNode, browserSelection.focusOffset)
        if (browserRange) {
          nativeRangeStart = view.posAtDOM(browserRange.startContainer, browserRange.startOffset)
          nativeRangeEnd = view.posAtDOM(browserRange.endContainer, browserRange.endOffset)
        }
      } catch (error) { nativeSelectionError = String(error) }
    }
    const focused = document.hasFocus()
    const visible = document.visibilityState === 'visible'
    const editorStyle = getComputedStyle(editor)
    const lineInViewport = !!lineRect && lineRect.top < innerHeight && lineRect.bottom > 0 && lineRect.left < innerWidth && lineRect.right > 0
    const visibleDomMatches = visible && editorStyle.visibility !== 'hidden' && Number(editorStyle.opacity) > 0 &&
      editorRect.width > 0 && editorRect.height > 0 && lineInViewport && lineRect.width > 0 && lineRect.height > 0 &&
      (action === 'input' ? lineText.startsWith('测') : lineText.startsWith('春') && !!rangeRect && rangeRect.height > 0)
    return { documentMatches, caretOrSelectionMatches, visibleDomMatches, secondRaf:true, nativeAnchor, nativeHead,
      nativeRangeStart, nativeRangeEnd, nativeSelectionError, focused, visible,
      documentLength: view.state.doc.length, anchor: selection.anchor, head: selection.head, visiblePrefix: lineText.slice(0, 8) }
  }
  const finish = (error, end, observation) => {
    clearTimeout(timeout)
    document.removeEventListener(eventType, onEvent, true)
    if (observer) {
      longTasks.push(...observer.takeRecords())
      observer.disconnect()
    }
    if (error && profileStarted) console.profileEnd(cpuProfileTitle)
    if (error) fail(error)
    else settle({ elapsedMs: end - start, longTasksMs: longTasks.filter(entry =>
      entry.startTime <= end && entry.startTime + entry.duration >= start).map(entry => entry.duration),
      trusted: true, eventType, observation,
      ...(diagnostic ? { phase: action === 'input' ? { totalMs: end - start,
        beforeInputToVisibleFrameMs: firstVisibleAt - start,
        visibleFrameToNextFrameMs: end - firstVisibleAt, frameChecks } : { totalMs: end - start,
        eventToFirstVisibleRafMs: firstVisibleAt - start,
        firstVisibleToNextRafMs: end - firstVisibleAt, frameChecks } } : {}) })
  }
  const nextFrame = () => requestAnimationFrame(() => {
    if (diagnostic) frameChecks++
    const observed = terminal()
    if (!observed.focused || !observed.visible) return finish(new Error('PERF_WINDOW_NOT_FOCUSED_AFTER_EVENT'))
    if (!observed.documentMatches || !observed.caretOrSelectionMatches || !observed.visibleDomMatches) return nextFrame()
    if (diagnostic) firstVisibleAt = performance.now()
    if (profileStarted) { console.profileEnd(cpuProfileTitle); profileStarted = false }
    requestAnimationFrame(() => {
      const finalState = terminal()
      if (!finalState.focused || !finalState.visible) return finish(new Error('PERF_WINDOW_NOT_FOCUSED_AFTER_EVENT'))
      if (!finalState.documentMatches || !finalState.caretOrSelectionMatches || !finalState.visibleDomMatches) return nextFrame()
      if (finalState.nativeSelectionError) return finish(new Error(`PERF_${action.toUpperCase()}_NATIVE_SELECTION_UNMAPPED: ${finalState.nativeSelectionError}`))
      finish(null, performance.now(), { eventCapturedInRenderer:true, trustedEvent:true, targetIsEditor:true,
        capturePhase:true, preStateMatched:true, terminal:finalState })
    })
  })
  const onEvent = event => {
    const expectedEvent = action === 'input' ? event.type === 'beforeinput' && event.data === '测' && event.inputType === 'insertText'
      : event.type === 'keydown' && event.key === 'ArrowRight' && event.shiftKey
    if (start !== null || !event.isTrusted || !editor.contains(event.target) || !expectedEvent) return
    start = performance.now()
    if (cpuProfileTitle) { console.profile(cpuProfileTitle); profileStarted = true }
    nextFrame()
  }
  const timeout = setTimeout(() => finish(new Error(start === null ? `PERF_${action.toUpperCase()}_EVENT_NOT_CAPTURED`
    : `PERF_${action.toUpperCase()}_TERMINAL_STATE_TIMEOUT`)), 10_000)
  document.addEventListener(eventType, onEvent, true)
}
