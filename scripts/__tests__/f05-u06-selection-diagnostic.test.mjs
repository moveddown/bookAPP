import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test, vi } from 'vitest'

const driver = fileURLToPath(new URL('../f05-u06-editor-journey.mjs', import.meta.url))

test('selection diagnostic rejects qualification and older diagnostic flags together', () => {
  const run = spawnSync(process.execPath, [driver, '--historical-classic', '--selection-diagnostic', '--phase-diagnostic'],
    { encoding: 'utf8', windowsHide: true })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /selection diagnostic cannot combine with phase diagnostic/u)
})

test('paired selection diagnostic stays separate from other diagnostic modes', () => {
  const run = spawnSync(process.execPath, [driver, '--historical-classic', '--paired-selection-diagnostic', '--phase-diagnostic'],
    { encoding: 'utf8', windowsHide: true })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /paired selection diagnostic cannot combine/u)
})

async function typeIntoProbe({ mapNativeSelection }) {
  const { installEditorInteractionProbe } = await import('../f05-u06-editor-probe.mjs')
  const rect = { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }
  const text = { content: '春眠', anchor: 0 }
  const view = {
    state: {
      doc: { toString: () => text.content, get length() { return text.content.length } },
      selection: { main: { get anchor() { return text.anchor }, get head() { return text.anchor } } },
      sliceDoc: (from, to) => text.content.slice(from, to),
    },
    posAtDOM: (node, offset) => {
      if (!mapNativeSelection) throw new RangeError('Trying to find position for a DOM position outside of the document')
      return offset
    },
  }
  const line = { cloneNode: () => ({ querySelector: () => null, get textContent() { return text.content } }), getBoundingClientRect: () => rect }
  const editor = { cmTile: { root: { view } }, querySelector: () => line, contains: () => true, getBoundingClientRect: () => rect }
  const textNode = {}
  const selection = { toString: () => '', isCollapsed: true, anchorNode: textNode, focusNode: textNode,
    get anchorOffset() { return text.anchor }, get focusOffset() { return text.anchor }, rangeCount: 1,
    getRangeAt: () => ({ getBoundingClientRect: () => rect, startContainer: textNode, startOffset: text.anchor, endContainer: textNode, endOffset: text.anchor }) }
  let listener
  const window = { getSelection: () => selection }
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', { querySelector: () => editor, hasFocus: () => true, visibilityState: 'visible',
    addEventListener: (type, handler) => { listener = handler }, removeEventListener: () => {} })
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible', opacity: '1' }))
  vi.stubGlobal('requestAnimationFrame', callback => setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('innerHeight', 900)
  vi.stubGlobal('innerWidth', 1440)
  try {
    installEditorInteractionProbe({ action: 'input', expectedDocument: '春眠', editorSelector: '.cm-content', diagnostic: false, cpuProfileTitle: null })
    Object.assign(text, { content: '测春眠', anchor: 1 })
    listener({ type: 'beforeinput', data: '测', inputType: 'insertText', isTrusted: true, target: editor })
    return await window.__u06EditorProbe
  } finally { vi.unstubAllGlobals() }
}

test('编辑器旅程的原生选区映射不回文档位置时，这次测量判失败', async () => {
  await assert.rejects(typeIntoProbe({ mapNativeSelection: false }), /PERF_INPUT_NATIVE_SELECTION_UNMAPPED: RangeError: Trying to find position/u)
})

test('原生选区能映射回文档位置时，测量照常结束并记下映射结果', async () => {
  const result = await typeIntoProbe({ mapNativeSelection: true })
  assert.deepEqual([result.observation.terminal.nativeAnchor, result.observation.terminal.nativeSelectionError], [1, null])
})
