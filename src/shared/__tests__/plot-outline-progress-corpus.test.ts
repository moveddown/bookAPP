import { describe, expect, it } from 'vitest'
import { PLOT_OUTLINE_CONTENT, PLOT_OUTLINE_PROTOCOL, derivePlotOutlineCursor, isPlotOutlineCoverageNote, plotOutlineConfirmedPrefix, plotOutlineLastChapter, plotOutlineNextChapter, plotOutlineRecoveryDraft, plotOutlineRequestContract, renderPlotOutlineRange,
  validPlotOutlineAuthorPrefix, withPlotOutlineCoverageNote, type PlotOutlineProgress } from '../plot-outline-contract'
import type { ProjectCoreSynopsisExpected } from '../../../electron/repositories/project-core-repository'
import { outlineProgress } from '../plot-outline-checkpoint'
import type { WritingLanguage } from '../writing-language'

const T = 24
const zhNote = (n: number, total = T) => `> 本大纲已覆盖至第 ${n} 章（全书 ${total} 章），其余章节将在后续批次继续生成。`
const enNote = (n: number, total = T) => `> This outline covers chapters 1-${n} of ${total}; the remaining chapters will be generated in later batches.`
const entry = (n: number, who: string) => `## 第${n}章：${who}${n}\n${who}写的第${n}章。`
const ai = (...ns: number[]) => ns.map(n => entry(n, 'AI')).join('\n\n')
const author = (...ns: number[]) => ns.map(n => entry(n, '作者')).join('\n\n')
const seq = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const doc = (...parts: string[]) => ['# 情节大纲', ...parts].join('\n\n')
const marker = '> ⚠️ **本大纲未完成**：生成被输出长度中断，以上为已自动保存的已完成部分。\n> 可在「AI 输出」提示处点击「继续生成情节大纲」，从断点续写补齐本批章节。'
const overview = '## 后续概览\n第 6-24 章：主角一路北上。'
const fenced = (n: number) => `## 第${n}章：作者${n}\n作者写的第${n}章。\n\`\`\`\n信件原文`
const quoting = (n: number) => `## 第${n}章：作者${n}\n作者写的第${n}章。\n作者批注：上次看到「本大纲已覆盖至第 2 章」那行时停的笔。`
const stopped = (chapterNumber: number) => ({ cursor: { kind: 'stopped', chapterNumber, reason: 'attempts-exhausted' } as const, composition: null })
const crlf = (s: string) => s.replaceAll('\n', '\r\n')
const fillBare = (s: string) => s.replace(/^(## 第\d+章：[^\n]*)(?=\n\n|(?![\s\S]))/gmu, '$1\n作者补上的内容。')
const enEntry = (n: number, who: string) => `## Chapter ${n}: ${who} ${n}\n${who} wrote chapter ${n}.`
const enAi = (...ns: number[]) => ns.map(n => enEntry(n, 'Model')).join('\n\n')
const enDoc = (...parts: string[]) => ['# Plot Outline', ...parts].join('\n\n')
const enQuoting = (n: number) => `## Chapter ${n}: Author ${n}\nAuthor wrote chapter ${n}.\nAuthor's note: I stopped when I saw "This outline covers chapters 1-2".`

interface Expectation {
  next?: number
  progress?: string
  append?: string
  rewrite?: { ch: number; progress?: string; next?: number; text?: string; throws?: boolean }
  full?: string
  hint?: string
  from1?: string
}
interface Case { id: string; synopsis: string; lang?: WritingLanguage; total?: number; expect: Expectation }

const changed: Case[] = [
  { id: 'I1151-a 说明在手写章之前，重写第 3 章', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5)),
    expect: { next: 6, progress: 'partial:5', rewrite: { ch: 3, progress: 'partial:5', next: 6, text: doc(ai(1, 2, 3), author(4, 5), zhNote(5)) }, full: 'complete' } },
  { id: 'I1152 中间留旧说明 + 末尾当前说明，写满全书', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', full: 'complete' } },
  { id: 'I1154-a 说明在手写章之前，手写到恰好全书章数', synopsis: doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 24))),
    expect: { next: 1, progress: 'complete' } },
  { id: 'I1154-b 说明留在文末，手写到恰好全书章数', synopsis: doc(ai(1, 2, 3), author(...seq(4, 24)), zhNote(3)),
    expect: { next: 1, progress: 'complete' } },
  { id: 'I1154-c 手写到超出全书章数（25/24）', synopsis: doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 25))),
    expect: { next: 1, progress: 'complete' } },
  { id: 'R2 中间旧说明 + 手写章带未闭合围栏 + 末尾当前说明', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), fenced(5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), zhNote(3), author(4), fenced(5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'R2a 中间旧说明 + 手写章 + 末尾当前说明', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), zhNote(3), author(4, 5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'R2b 单条当前说明，第 3 章正文引用说明字样', synopsis: doc(ai(1, 2), quoting(3), zhNote(3)),
    expect: { next: 4, progress: 'partial:3', append: doc(ai(1, 2), quoting(3), ai(4), zhNote(4)), full: 'complete' } },
  { id: 'R2c 中间旧说明 + 末尾当前说明，第 5 章正文引用说明字样', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), quoting(5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), zhNote(3), author(4), quoting(5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'T-quote 手写章正文引用了说明字样', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), quoting(5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), author(4), quoting(5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'T-quote-t 说明留在文末，手写章正文引用了说明字样', synopsis: doc(ai(1, 2, 3), author(4), quoting(5), zhNote(3)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), author(4), quoting(5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'T-quote-en 英文手写章正文引用了说明字样', lang: 'en-US', synopsis: enDoc(enAi(1, 2, 3), enNote(3), enEntry(4, 'Author'), enQuoting(5)),
    expect: { next: 6, progress: 'partial:5', append: enDoc(enAi(1, 2, 3), enEntry(4, 'Author'), enQuoting(5), enAi(6), enNote(6)), full: 'complete' } },
  ...([
    ['H-rename 标题改成别的字', '# 我的大纲\n\n'],
    ['H-delete 标题被删', ''],
    ['H-before 标题前多一行字', '草稿 v2\n\n# 情节大纲\n\n'],
    ['H-tight 标题后少一个空行', '# 情节大纲\n'],
  ] as const).map(([id, head]): Case => ({ id, synopsis: head + [ai(1, 2, 3), zhNote(3)].join('\n\n'),
    expect: { next: 4, progress: 'partial:3', append: head + [ai(1, 2, 3, 4), zhNote(4)].join('\n\n'),
      rewrite: { ch: 1, progress: 'partial:3', next: 4, text: head + [ai(1, 2, 3), zhNote(3)].join('\n\n') }, full: 'complete' } })),
  { id: 'H-en-rename 英文标题改成别的字', lang: 'en-US', synopsis: `# My Outline\n\n${enAi(1, 2, 3)}\n\n${enNote(3)}`,
    expect: { next: 4, progress: 'partial:3', append: `# My Outline\n\n${enAi(1, 2, 3, 4)}\n\n${enNote(4)}`,
      rewrite: { ch: 1, progress: 'partial:3', next: 4, text: `# My Outline\n\n${enAi(1, 2, 3)}\n\n${enNote(3)}` }, full: 'complete' } },
  { id: 'I1167-a 只有序章、序章末尾一行说明句（原 I1149-4 删掉它，现按作者原文保留）', synopsis: '# 情节大纲\n\n## 第0章：序\n作者写的序章。\n\n> 本大纲已覆盖至第 03 章（全书 24 章），其余章节将在后续批次继续生成。',
    expect: { from1: 'keeps-note' } },
]

const kept: Case[] = [
  { id: 'I1151-b 同形态，重写第 2 章', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5)),
    expect: { next: 6, progress: 'partial:5', rewrite: { ch: 2, progress: 'partial:5', next: 6, text: doc(ai(1, 2, 3), zhNote(3), author(4, 5)) } } },
  { id: 'I1151-c 同形态，重写第 5 章', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5)),
    expect: { next: 6, progress: 'partial:5', rewrite: { ch: 5, progress: 'partial:5', next: 6, text: doc(ai(1, 2, 3), zhNote(3), author(4), ai(5), zhNote(5)) } } },
  { id: 'I1153-a 全 CRLF 的分批大纲', synopsis: crlf(doc(ai(1, 2, 3), zhNote(3))), expect: { next: 1, progress: 'unresumable' } },
  { id: 'I1153-b 全 CRLF，重写第 2 章', synopsis: crlf(doc(ai(1, 2, 3), zhNote(3))),
    expect: { next: 1, progress: 'unresumable', rewrite: { ch: 2, progress: 'unresumable', next: 1 } } },
  { id: 'I1153-c 全 CRLF 且写满', synopsis: crlf(doc(ai(...seq(1, 24)))), expect: { next: 1, progress: 'complete' } },
  { id: 'I1154-d 写满但缺第 10 章且留旧说明', synopsis: doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 9), ...seq(11, 24))),
    expect: { next: 1, progress: 'unresumable' } },
  { id: 'I1154-e 写满 24 章但文末是未完成标记', synopsis: doc(ai(...seq(1, 24)), marker), expect: { next: 1, progress: 'unresumable' } },
  { id: 'I1149-2 写满的大纲在代码围栏里引用了「本大纲未完成」', synopsis: doc(ai(...seq(1, 23)), '## 第24章：AI24\nAI写的第24章。\n```\n本大纲未完成\n```'),
    expect: { next: 1, progress: 'unresumable' } },
  { id: 'I1149-3 改过的说明 + 手写章，从最后一章起选', synopsis: doc(ai(1, 2, 3), '> 本大纲已覆盖至第 3 章（全书 24 章）。', author(4, 5)),
    expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'R0 说明在手写章之前', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), author(4, 5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'R0t 说明留在手写章之后', synopsis: doc(ai(1, 2, 3), author(4, 5), zhNote(3)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), author(4, 5), ai(6), zhNote(6)), full: 'complete' } },
  { id: 'R1 旧说明 + 手写 4、5 + 未完成标记', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5), marker),
    expect: { next: 1, progress: 'unresumable', append: 'throws', hint: 'partial:6' } },
  { id: 'R1a 无说明，1–5 + 未完成标记', synopsis: doc(ai(1, 2, 3, 4, 5), marker),
    expect: { next: 1, progress: 'unresumable', append: 'throws', hint: 'partial:6' } },
  { id: 'R1b 旧说明 + 手写 4、5 + 旧版「后续概览」', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4, 5), overview),
    expect: { next: 1, progress: 'unresumable', append: 'throws', hint: 'partial:6' } },
  { id: 'R1c 无说明，1–5 + 后续概览', synopsis: doc(ai(1, 2, 3, 4, 5), overview), expect: { next: 1, progress: 'complete', append: 'throws' } },
  { id: 'R2d 说明在手写章之前 + 手写章带未闭合围栏', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), fenced(5)),
    expect: { next: 1, progress: 'unresumable', append: 'throws', hint: 'partial:6' } },
  { id: 'R2e 单条当前说明 + AI 章里有闭合围栏', synopsis: doc(ai(1, 2), fenced(3) + '\n```', zhNote(3)), expect: { next: 4, progress: 'partial:3', full: 'complete' } },
  { id: 'T-en 英文报告者场景', lang: 'en-US', synopsis: enDoc(enAi(1, 2, 3), enNote(3), [4, 5].map(n => enEntry(n, 'Author')).join('\n\n')),
    expect: { next: 6, progress: 'partial:5' } },
  { id: 'T-crlf CRLF 报告者场景', synopsis: crlf(doc(ai(1, 2, 3), zhNote(3), author(4, 5))),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3), author(4, 5), ai(6), zhNote(6)) } },
  { id: 'T-tail-rw3 说明留在末尾时重写第 3 章', synopsis: doc(ai(1, 2, 3), author(4, 5), zhNote(3)),
    expect: { next: 6, progress: 'partial:5', rewrite: { ch: 3, progress: 'partial:5', next: 6, text: doc(ai(1, 2, 3), author(4, 5), zhNote(3)) } } },
  { id: 'T-nobody 手写章只有标题', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), '## 第5章：作者5'), expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'T-h3 手写章标题不是二级标题', synopsis: doc(ai(1, 2, 3), zhNote(3), author(4), '### 第5章：作者5\n作者写的第5章。'),
    expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'T-para 说明和手写章之间夹了一段正文', synopsis: doc(ai(1, 2, 3), zhNote(3), '作者补的一段。', author(4, 5)), expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'T-total 说明的全书章数与设置不同', synopsis: doc(ai(1, 2, 3), zhNote(3, 30), author(4, 5)), expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'T-gap 追加的章号断开', synopsis: doc(ai(1, 2, 3), zhNote(3), author(5)), expect: { next: 1, progress: 'unresumable', append: 'throws' } },
  { id: 'T-dup 说明前后都有第 4 章', synopsis: doc(ai(1, 2, 3, 4), zhNote(3), author(4)),
    expect: { next: 1, progress: 'unresumable', append: 'throws', rewrite: { ch: 1, throws: true } } },
  { id: 'T-fence-ai 说明之前的 AI 章有未闭合围栏 + 手写 4、5', synopsis: doc(ai(1, 2), '## 第3章：AI3\nAI写的第3章。\n```\n信件原文', zhNote(3), author(4, 5)),
    expect: { next: 6, progress: 'partial:5' } },
  { id: 'M-batch 标准分批大纲 1–5 + 当前说明', synopsis: doc(ai(1, 2, 3, 4, 5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', append: doc(ai(1, 2, 3, 4, 5), ai(6), zhNote(6)), rewrite: { ch: 3, progress: 'partial:5', next: 6, text: doc(ai(1, 2, 3, 4, 5), zhNote(5)) }, full: 'complete' } },
  { id: 'M-authored 作者自己的 1–5 章，无说明', synopsis: doc(ai(1, 2, 3, 4, 5)),
    expect: { next: 1, progress: 'complete', append: 'throws', rewrite: { ch: 3, progress: 'complete', next: 1, text: doc(ai(1, 2, 3, 4, 5)) } } },
  { id: 'M-full 写满 24 章，无说明', synopsis: doc(ai(...seq(1, 24))), expect: { next: 1, progress: 'complete' } },
  { id: 'M-free 没有按章标题的自由大纲', synopsis: '# 情节大纲\n\n' + '主角从北方小城出发，一路南下，历经三次重大抉择，最终回到故乡。'.repeat(3),
    expect: { next: 1, progress: 'complete' } },
  { id: 'M-total-changed 全书章数后来从 24 改成 30', total: 30, synopsis: doc(ai(1, 2, 3, 4, 5), zhNote(5, 24)), expect: { next: 1, progress: 'unresumable', hint: 'partial:6' } },
  { id: 'B 可续写的大纲里说明前那章被删了正文，续写到全书', synopsis: doc(ai(1, 2), '## 第3章：AI3', zhNote(3), author(4, 5), zhNote(5)),
    expect: { next: 6, progress: 'partial:5', full: 'unresumable' } },
  { id: 'M-mixed-nl 标题与说明是 LF、章节正文是 CRLF', synopsis: doc(crlf(ai(1, 2, 3)), zhNote(3)),
    expect: { next: 4, progress: 'partial:3', append: doc(crlf(ai(1, 2, 3)), ai(4), zhNote(4)) } },
  { id: 'M-indent 标准标题 + 前言 + 缩进的首章', synopsis: doc('草稿备注', `  ${ai(1, 2, 3)}`, zhNote(3)),
    expect: { next: 4, progress: 'partial:3', append: doc('草稿备注', `  ${ai(1, 2, 3)}`, ai(4), zhNote(4)), full: 'complete' } },
]

function harness(item: Pick<Case, 'synopsis' | 'lang' | 'total'>) {
  const total = item.total ?? T, lang = item.lang ?? 'zh-CN'
  const source = (synopsis: string) => ({ synopsis, totalChapters: total, writingLanguage: lang })
  const body = (...ns: number[]) => lang === 'en-US' ? enAi(...ns) : ai(...ns)
  const progress = (synopsis: string) => {
    const result = outlineProgress(synopsis, null, lang, total)
    return result.kind === 'partial' ? `partial:${result.coveredTo}` : result.kind
  }
  const quotingBody = (...ns: number[]) => ns.map(n => lang === 'en-US' ? `## Chapter ${n}: Memory ${n}\nShe recalls the line "This outline covers chapters 1-2".` : `## 第${n}章：回忆${n}\n角色回忆「本大纲已覆盖至第 2 章」这行字。`).join('\n\n')
  const write = (synopsis: string, from: number, to: number, kind: 'plain' | 'quoting' = 'plain') => renderPlotOutlineRange((kind === 'plain' ? body : quotingBody)(...seq(from, to)), { from, to }, source(synopsis))
  const next = (synopsis: string) => plotOutlineNextChapter(source(synopsis))
  return { total, progress, write, next }
}

function observe(item: Case): Expectation {
  const { total, progress, write, next } = harness(item)
  const last = plotOutlineLastChapter(item.synopsis) ?? 0
  const e = item.expect
  const out: Expectation = {}
  if ('next' in e) out.next = next(item.synopsis)
  if ('progress' in e) out.progress = progress(item.synopsis)
  if ('append' in e) {
    try { out.append = write(item.synopsis, last + 1, last + 1) } catch { out.append = 'throws' }
  }
  if (e.rewrite) {
    try {
      const text = write(item.synopsis, e.rewrite.ch, e.rewrite.ch)
      out.rewrite = { ch: e.rewrite.ch, progress: progress(text), next: next(text), ...('text' in e.rewrite ? { text } : {}) }
    } catch { out.rewrite = { ch: e.rewrite.ch, throws: true } }
  }
  if (e.full) {
    let text = item.synopsis
    for (let n = next(text), guard = 0; n > 1 && guard < 40; n = next(text), guard++) text = write(text, n, n)
    out.full = (plotOutlineLastChapter(text) ?? 0) >= total ? progress(text) : `stuck@${plotOutlineLastChapter(text)}:${progress(text)}`
  }
  if (e.hint) {
    try { out.hint = progress(write(item.synopsis, last, last + 1)) } catch { out.hint = 'throws' }
  }
  if (e.from1) {
    try { out.from1 = write(item.synopsis, 1, 1).includes('第 03 章') ? 'keeps-note' : 'strips-note' } catch { out.from1 = 'throws' }
  }
  return out
}

describe('大纲进度与写回的固定语料（#1151、#1152、#1154）', () => {
  it('语料共 53 条', () => {
    expect(changed.length + kept.length).toBe(53)
  })

  const STANDARD_TITLE = /^# (?:情节大纲|Plot Outline)(\r?\n)\1/u
  const headEdits = [
    ['改成别的字', (s: string) => s.replace(STANDARD_TITLE, (_, nl: string) => `# 我的大纲${nl}${nl}`)],
    ['删掉', (s: string) => s.replace(STANDARD_TITLE, '')],
    ['前面多一行字', (s: string) => s.replace(STANDARD_TITLE, title => `草稿 v2\n\n${title}`)],
    ['后面少一个空行', (s: string) => s.replace(STANDARD_TITLE, (title, nl: string) => title.slice(0, -nl.length))],
    ['前面多一个空行', (s: string) => s.replace(STANDARD_TITLE, title => `\n${title}`)],
  ] as const
  const titled = [...changed, ...kept].filter(item => STANDARD_TITLE.test(item.synopsis) && plotOutlineLastChapter(item.synopsis))

  it.each(titled.flatMap(item => headEdits.map(([edit, apply]) => [item.id, edit, item, apply] as const)))('%s 的标题%s后：进度、续写起点与写回结果不变，写回保留改过的标题', (_, __, item, apply) => {
    const mapText = (value: string | undefined) => value === undefined || value === 'throws' ? value : apply(value)
    const expected = observe(item)
    const rewrite = expected.rewrite && { ...expected.rewrite, ...('text' in expected.rewrite ? { text: mapText(expected.rewrite.text) } : {}) }
    expect(observe({ ...item, synopsis: apply(item.synopsis) })).toEqual({ ...expected,
      ...('append' in expected ? { append: mapText(expected.append) } : {}), ...(rewrite ? { rewrite } : {}) })
  })

  it.each([['zh-CN', '# 我的大纲'], ['en-US', '# My Outline']] as const)('标题改过的大纲（%s）连续续写三批后标题仍是作者写的样子', (lang, title) => {
    const { write, next, progress } = harness({ synopsis: '', lang })
    const chapters = (...ns: number[]) => lang === 'en-US' ? enAi(...ns) : ai(...ns)
    const note = lang === 'en-US' ? enNote : zhNote
    let text = `${title}\n\n${chapters(1, 2, 3)}\n\n${note(3)}`
    for (const n of [4, 5, 6]) text = write(text, n, n)
    expect(text).toBe(`${title}\n\n${chapters(1, 2, 3, 4, 5, 6)}\n\n${note(6)}`)
    expect([next(text), progress(text)]).toEqual([7, 'partial:6'])
  })

  it.each(changed.map(item => [item.id, item] as const))('修复目标 %s', (_, item) => {
    expect(observe(item)).toEqual(item.expect)
  })

  it.each(kept.map(item => [item.id, item] as const))('保持原结果 %s', (_, item) => {
    expect(observe(item)).toEqual(item.expect)
  })

  const continuable = [...changed, ...kept].filter(item => harness(item).next(item.synopsis) > 1)

  it.each(continuable.flatMap(item => (['plain', 'quoting'] as const).map(kind => [item.id, kind, item] as const)))('可续写的 %s 经任一次成功写回（正文 %s）后仍可续写，写到全书时已完成', (_, kind, item) => {
    const { total, progress, write, next } = harness(item)
    const start = next(item.synopsis)
    for (let from = 1; from <= Math.min(start, total); from++) for (let to = from; to <= Math.min(from + 2, total); to++) {
      let written: string
      try { written = write(item.synopsis, from, to, kind) } catch { continue }
      const reach = Math.max(start - 1, to)
      if (reach >= total) expect(progress(written), `范围 ${from}-${to}`).toBe('complete')
      else expect(next(written), `范围 ${from}-${to}`).toBe(reach + 1)
    }
  })

  it.each(continuable.map(item => [item.id, item] as const))('可续写的 %s 一路续写到全书后已完成，有章被删了正文的补上内容后已完成', (_, item) => {
    const { progress, write, next } = harness(item)
    let text = item.synopsis
    for (let n = next(text), guard = 0; n > 1 && guard < 40; n = next(text), guard++) text = write(text, n, n)
    expect(progress(text)).toBe(item.expect.full ?? 'complete')
    expect(progress(fillBare(text))).toBe('complete')
  })

  it.each(continuable.map(item => [item.id, item] as const))('可续写的 %s 重写停在第一章时，作者补全恢复稿后能保存', (_, item) => {
    const lang = item.lang ?? 'zh-CN', total = item.total ?? T
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis: item.synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters: total, wordsPerChapter: 2000, writingLanguage: lang, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const last = plotOutlineLastChapter(item.synopsis) ?? 0
    for (let from = 1; from <= last; from++) for (let to = from; to <= Math.min(from + 1, total); to++) {
      let confirmedPrefix: string
      try { confirmedPrefix = plotOutlineConfirmedPrefix(sourceExpected, { from, to }) } catch { continue }
      const progress = { range: { from, to }, sourceExpected, confirmedPrefix, ...stopped(from) }
      const draft = plotOutlineRecoveryDraft({ ...progress, protocol: PLOT_OUTLINE_PROTOCOL, content: PLOT_OUTLINE_CONTENT, targetUnits: 600 })
      const placeholder = lang === 'en-US' ? `## Chapter ${from}:` : `## 第${from}章：`
      const fills = lang === 'en-US' ? ['Added\nAuthor-added content.', 'Memory\nShe recalls the line "This outline covers chapters 1-2".']
        : ['补写\n作者补写的内容。', '回忆\n角色回忆「本大纲已覆盖至第 2 章」这行字。']
      for (const fill of fills) {
        const filled = draft.replace(new RegExp(`${placeholder}(?=\\n|$)`), `${placeholder}${fill}`)
        expect(validPlotOutlineAuthorPrefix(filled, progress, { from, to: from }), `范围 ${from}-${to}，补写 ${fill}`).toBe(true)
      }
    }
  })

  it('说明在手写章之前时保存第 4 章：两种程序写回形态都能存，改了范围外的章、少了章、说明放在别处都拒绝', () => {
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5))
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters: T, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const progress = { range: { from: 4, to: 5 }, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, { from: 4, to: 5 }) }
    const save = (text: string) => validPlotOutlineAuthorPrefix(text, progress, { from: 4, to: 4 })
    expect(save(doc(ai(1, 2, 3), zhNote(3), ai(4), author(5)))).toBe(true)
    expect(save(doc(ai(1, 2, 3), ai(4), author(5), zhNote(5)))).toBe(true)
    expect(save(doc(ai(1, 2, 3), ai(4), ai(5), zhNote(5)))).toBe(false)
    expect(save(doc(ai(1, 2), author(3), ai(4), author(5), zhNote(5)))).toBe(false)
    expect(save(doc(ai(1, 2, 3), ai(4), zhNote(5)))).toBe(false)
    expect(save(doc(ai(1, 2, 3), ai(4), zhNote(3), author(5)))).toBe(false)
    expect(save(doc(ai(1, 2, 3), ai(4), author(5)))).toBe(false)
  })

  it('#1164 第 4 章末尾整行抄了说明：作者在恢复稿里这样写照常能保存，模型这样写不被接受、改走重试', () => {
    const synopsis = doc(ai(1, 2, 3), zhNote(3))
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters: T, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const range = { from: 4, to: 4 }
    const chapter = `${author(4)}\n\n${zhNote(4)}`
    const saved = renderPlotOutlineRange(chapter, range, sourceExpected)
    expect(saved).toBe(doc(ai(1, 2, 3), chapter, zhNote(4)))
    expect(validPlotOutlineAuthorPrefix(saved, { range, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range) }, range)).toBe(true)
    expect(derivePlotOutlineCursor(range, 0, [{ purpose: 'plot-outline:chapter:4:normal', status: 'settled', finishReason: 'stop',
      artifact: { artifactId: 'normal-4', text: chapter, revision: 1, textHash: 'a'.repeat(64) } }])).toEqual({ kind: 'request', chapterNumber: 4, attempt: 'compact' })
  })

  it('#1161 末章末尾抄了更早章的说明：重写说明前一章再续写，末章逐字保留，文末只有新说明', () => {
    const { write, next, progress } = harness({ synopsis: '' })
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5), zhNote(2))
    const rewritten = write(synopsis, 3, 3)
    expect([next(rewritten), progress(rewritten)]).toEqual([6, 'partial:5'])
    expect(write(rewritten, 3, 3)).toBe(rewritten)
    const continued = write(rewritten, 6, 6)
    expect(continued).toBe(doc(ai(1, 2, 3), author(4, 5), zhNote(2), ai(6), zhNote(6)))
    expect(write(write(continued, 3, 3), 7, 7)).toBe(doc(ai(1, 2, 3), author(4, 5), zhNote(2), ai(6, 7), zhNote(7)))
  })

  it('#1161 重写说明前一章后保存恢复稿：只接受程序写回的形态，删掉文末新说明（即原位换章的形态）拒绝', () => {
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5), zhNote(2))
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters: T, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const range = { from: 3, to: 3 }
    const progress = { range, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range) }
    const save = (text: string) => validPlotOutlineAuthorPrefix(text, progress, range)
    const draft = renderPlotOutlineRange(entry(3, '新'), range, sourceExpected)
    expect(draft).toBe(doc(ai(1, 2), entry(3, '新'), author(4, 5), zhNote(2), zhNote(5)))
    expect(save(draft)).toBe(true)
    expect(save(doc(ai(1, 2), entry(3, '新'), author(4, 5), zhNote(2)))).toBe(false)
  })

  it('说明在手写章之前、范围 2–3 只生成到第 2 章：恢复稿的说明在文末，终点改到第 3 章并改写第 3 章也能保存，续写后末章抄录逐字保留', () => {
    const { write } = harness({ synopsis: '' })
    for (const copied of [[], [zhNote(2)]]) {
      const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5), ...copied)
      const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
        totalChapters: T, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
      const range = { from: 2, to: 3 }
      const base = { range, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range), protocol: PLOT_OUTLINE_PROTOCOL as typeof PLOT_OUTLINE_PROTOCOL, content: PLOT_OUTLINE_CONTENT, targetUnits: 600 }
      const cases: [PlotOutlineProgress, string][] = [[{ ...base, ...stopped(2) }, entry(2, '补')], [{ ...base, ...stopped(3),
        composition: { algorithm: PLOT_OUTLINE_PROTOCOL, text: entry(2, '新'), textHash: 'h', artifactIds: ['a'], sources: [], chapters: [{ chapterNumber: 2, artifactIds: ['a'], textHash: 'h' }] } }, entry(2, '新')]]
      for (const [progress, chapter2] of cases) {
        const draft = plotOutlineRecoveryDraft(progress).replace(/^## 第2章：$/mu, entry(2, '补'))
        expect(draft).toBe(doc(ai(1), chapter2, ai(3), author(4, 5), ...copied, zhNote(5)))
        expect(validPlotOutlineAuthorPrefix(draft, progress, { from: 2, to: 2 })).toBe(true)
        expect(validPlotOutlineAuthorPrefix(draft, progress, { from: 2, to: 3 })).toBe(true)
        const edited = draft.replace(ai(3), entry(3, '改'))
        expect(validPlotOutlineAuthorPrefix(edited, progress, { from: 2, to: 3 })).toBe(true)
        expect(write(edited, 6, 6)).toBe(doc(ai(1), chapter2, entry(3, '改'), author(4, 5), ...copied, ai(6), zhNote(6)))
        const withoutNote = doc(ai(1), chapter2, entry(3, '改'), author(4, 5), ...copied)
        expect(validPlotOutlineAuthorPrefix(withoutNote, progress, { from: 2, to: 3 })).toBe(false)
        expect(validPlotOutlineAuthorPrefix(withPlotOutlineCoverageNote(withoutNote, 3, progress), progress, { from: 2, to: 3 })).toBe(false)
      }
    }
  })

  it('说明在手写章之前时用带 CRLF 的正文重写第 4 章：只换第 4 章，说明与缩进的第 5 章逐字不动', () => {
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4), `  ${author(5)}`)
    const body = '## 第4章：新4\r\n新写的第4章。\r\n第二行。'
    const written = renderPlotOutlineRange(body, { from: 4, to: 4 }, { synopsis, totalChapters: T, writingLanguage: 'zh-CN' })
    expect(written).toBe(doc(ai(1, 2, 3), zhNote(3), body, `  ${author(5)}`))
  })

  it('说明在手写章之前时重写第 4–5 章、正文章间多一个空行：说明留在第 3 章后，缩进的第 6 章与正文空行逐字不动', () => {
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5), `  ${author(6)}`)
    const body = '## 第4章：新4\n新4。\n\n\n## 第5章：新5\n新5。'
    const written = renderPlotOutlineRange(body, { from: 4, to: 5 }, { synopsis, totalChapters: T, writingLanguage: 'zh-CN' })
    expect(written).toBe(doc(ai(1, 2, 3), zhNote(3), body, `  ${author(6)}`))
  })

  it('两条更早章的说明：重写第 2 章再续写，第 1 章后的说明保留', () => {
    const { write } = harness({ synopsis: '' })
    const synopsis = doc(ai(1), zhNote(1), author(2), zhNote(2), author(3, 4))
    expect(write(write(synopsis, 2, 2), 5, 5)).toBe(doc(ai(1), zhNote(1), ai(2), author(3, 4), ai(5), zhNote(5)))
  })

  it('说明在手写章之前、重写第 3 章的新正文末尾逐字写了同章号说明：再续写时这一行保留', () => {
    const { write } = harness({ synopsis: '' })
    const synopsis = doc(ai(1, 2, 3), zhNote(3), author(4, 5))
    const body = `## 第3章：新3\n新3。\n\n${zhNote(3)}`
    const rewritten = renderPlotOutlineRange(body, { from: 3, to: 3 }, { synopsis, totalChapters: T, writingLanguage: 'zh-CN' })
    expect(write(rewritten, 6, 6)).toBe(doc(ai(1, 2), body, author(4, 5), ai(6), zhNote(6)))
  })

  it('章组标题的分批大纲写满全书、中间留着旧说明：已完成', () => {
    const synopsis = doc('## 第1–3章：开端\n三章的经过。', zhNote(3), author(...seq(4, 24)))
    expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'complete' })
  })

  it('英文分批大纲写满全书、中间留着旧说明：已完成', () => {
    const synopsis = enDoc(enAi(1, 2, 3), enNote(3), enAi(...seq(4, 24)))
    expect(outlineProgress(synopsis, null, 'en-US', 24)).toEqual({ kind: 'complete' })
  })

  it.each([
    ['说明在手写章之前', doc(ai(1, 2, 3), zhNote(3), ...seq(4, 24).map(n => `## 第${n}章：作者${n}`))],
    ['说明留在文末', doc(ai(1, 2, 3), ...seq(4, 24).map(n => `## 第${n}章：作者${n}`), zhNote(3))],
    ['只有最后一章没有正文', doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 23)), '## 第24章：作者24')],
    ['说明前那章只有标题', doc(ai(1, 2), '## 第3章：AI3', zhNote(3), author(...seq(4, 24)))],
  ])('手写章只有标题、没有正文时不算写满，补上内容后已完成（%s）', (_, synopsis) => {
    expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'unresumable' })
    expect(outlineProgress(fillBare(synopsis), null, 'zh-CN', 24)).toEqual({ kind: 'complete' })
  })
})

describe('保存恢复稿与从第 1 章写时，作者写在文末的说明句逐字保留（#1167）', () => {
  const { write } = harness({ synopsis: '' })
  const recovery = (synopsis: string, range: { from: number; to: number }, stop: number, written: number[]): PlotOutlineProgress => {
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters: T, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    return { range, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range), protocol: PLOT_OUTLINE_PROTOCOL, content: PLOT_OUTLINE_CONTENT, targetUnits: 600,
      cursor: { kind: 'stopped', chapterNumber: stop, reason: 'attempts-exhausted' },
      composition: { algorithm: PLOT_OUTLINE_PROTOCOL, text: written.map(n => entry(n, '新')).join('\n\n'), textHash: 'h', artifactIds: ['a'], sources: [],
        chapters: written.map(chapterNumber => ({ chapterNumber, artifactIds: ['a'], textHash: 'h' })) } }
  }
  const save = (text: string, progress: PlotOutlineProgress, end: number) => {
    const range = { from: progress.range.from, to: end }
    if (validPlotOutlineAuthorPrefix(text, progress, range)) return text
    const fallback = withPlotOutlineCoverageNote(text, end, progress)
    return validPlotOutlineAuthorPrefix(fallback, progress, range) ? fallback : null
  }

  it.each([
    ['说明夹在第 3 章后、末章末尾抄了第 1 章的说明', doc(ai(1, 2, 3), zhNote(3), author(4, 5), zhNote(1))],
    ['大纲里没有程序说明、末章末尾抄了第 2 章的说明', doc(ai(1, 2, 3), author(4, 5), zhNote(2))],
  ])('范围 4–5 停在第 5 章、终点选第 5 章原样保存：抄录保留，续写后仍在（%s）', (_, synopsis) => {
    const progress = recovery(synopsis, { from: 4, to: 5 }, 5, [4])
    const draft = plotOutlineRecoveryDraft(progress)
    expect(draft.endsWith(`${author(5)}\n\n${synopsis.slice(synopsis.lastIndexOf('\n') + 1)}`)).toBe(true)
    const saved = save(draft, progress, 5)
    expect(saved).toBe(`${draft}\n\n${zhNote(5)}`)
    expect(write(saved!, 6, 6)).toBe(`${draft}\n\n${ai(6)}\n\n${zhNote(6)}`)
  })

  it('恢复稿文末是本次写的说明、作者没动它：保存时换成终点的说明，末章末尾的抄录保留', () => {
    const progress = recovery(doc(ai(1, 2), zhNote(2)), { from: 3, to: 4 }, 4, [3])
    const draft = plotOutlineRecoveryDraft(progress)
    expect(draft).toBe(doc(ai(1, 2), entry(3, '新'), zhNote(3)))
    const edited = draft.replace(zhNote(3), `${entry(4, '作者')}\n\n${zhNote(1)}\n\n${zhNote(3)}`)
    expect(save(edited, progress, 4)).toBe(doc(ai(1, 2), entry(3, '新'), author(4), zhNote(1), zhNote(4)))
  })

  it('作者删掉恢复稿文末的说明、在自己补的章正文下一行引用了它：保存时引用行逐字保留', () => {
    const progress = recovery(doc(ai(1, 2), zhNote(2)), { from: 3, to: 5 }, 4, [3])
    const draft = plotOutlineRecoveryDraft(progress)
    expect(draft).toBe(doc(ai(1, 2), entry(3, '新'), zhNote(3)))
    const edited = draft.replace(zhNote(3), `${entry(4, '作者')}\n${zhNote(3)}`)
    expect(save(edited, progress, 4)).toBe(`${edited}\n\n${zhNote(4)}`)
  })

  it.each([['半角空格', '  '], ['制表符', '\t'], ['全角空格', '　']])('作者删掉恢复稿文末的说明、在自己补的章后空一行写了行首带%s的同一句：保存时这一行连同行首空白逐字保留', (_, indent) => {
    const progress = recovery(doc(ai(1, 2), zhNote(2)), { from: 3, to: 5 }, 4, [3])
    const draft = plotOutlineRecoveryDraft(progress)
    const edited = draft.replace(zhNote(3), `${entry(4, '作者')}\n\n${indent}${zhNote(3)}`)
    expect(save(edited, progress, 4)).toBe(`${edited}\n\n${zhNote(4)}`)
  })

  it('原文第 3-5 章是一个章组、停在组内：作者补完并多写一章后保存，恢复稿文末那条说明换成终点的说明', () => {
    const group = '## 第3-5章：组\n组写的三章。'
    const progress = recovery(doc(ai(1, 2), group, zhNote(5)), { from: 3, to: 6 }, 4, [3])
    const draft = plotOutlineRecoveryDraft(progress)
    expect(draft).toBe(doc(ai(1, 2), entry(3, '新'), '## 第4章：', zhNote(5)))
    const edited = draft.replace('## 第4章：', author(4, 5, 6))
    expect(save(edited, progress, 6)).toBe(doc(ai(1, 2), entry(3, '新'), author(4, 5, 6), zhNote(6)))
  })

  it('只有序章、序章末尾抄了说明：从第 1 章写时抄录留在序章里，发给模型的前缀也带着它', () => {
    const prologue = `## 第0章：序章\n作者写的序章。\n\n${zhNote(2)}`
    expect(write(doc(prologue), 1, 1)).toBe(doc(prologue, ai(1), zhNote(1)))
    const progress = recovery(doc(prologue), { from: 1, to: 2 }, 1, [])
    expect(plotOutlineRequestContract({ ...progress, composition: null }, 1, 'normal')).toContain(`【已接受大纲前缀】\n${prologue}\n【已接受大纲前缀结束】`)
  })
})

describe('发给模型的已接受前缀不带程序夹在中间的分批说明（#1171）', () => {
  const progressFor = (synopsis: string, range: { from: number; to: number }, writingLanguage: WritingLanguage = 'zh-CN', totalChapters = T): PlotOutlineProgress => {
    const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界', genre: '悬疑',
      totalChapters, wordsPerChapter: 2000, writingLanguage, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    return { range, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range), protocol: PLOT_OUTLINE_PROTOCOL, content: PLOT_OUTLINE_CONTENT, targetUnits: 600,
      cursor: { kind: 'request', chapterNumber: range.from, attempt: 'normal' }, composition: null }
  }
  const sentPrefix = (progress: PlotOutlineProgress, attempt: 'normal' | 'compact') => {
    const contract = plotOutlineRequestContract(progress, progress.range.from, attempt)
    const [open, close] = progress.sourceExpected.writingLanguage === 'en-US' ? ['[Accepted outline prefix]\n', '\n[/Accepted outline prefix]'] : ['【已接受大纲前缀】\n', '\n【已接受大纲前缀结束】']
    return contract.slice(contract.indexOf(open) + open.length, contract.indexOf(close))
  }
  const enAuthor = (...ns: number[]) => ns.map(n => enEntry(n, 'Author')).join('\n\n')

  it.each([
    ['重写说明后面那一章', doc(ai(1, 2, 3), zhNote(3), author(4, 5)), { from: 4, to: 5 }, ai(1, 2, 3)],
    ['重写说明后面第二章，说明夹在前缀中间', doc(ai(1, 2, 3), zhNote(3), author(4, 5)), { from: 5, to: 5 }, `${ai(1, 2, 3)}\n\n${author(4)}`],
    ['手写章写满全书、中间留着旧说明', doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 24))), { from: 4, to: 4 }, ai(1, 2, 3)],
    ['CRLF 换行', crlf(doc(ai(1, 2, 3), zhNote(3), author(4, 5))), { from: 4, to: 5 }, crlf(ai(1, 2, 3))],
    ['CRLF 换行、说明夹在前缀中间', crlf(doc(ai(1, 2, 3), zhNote(3), author(4, 5))), { from: 5, to: 5 }, crlf(`${ai(1, 2, 3)}\n\n${author(4)}`)],
    ['说明后的第 4 章标题有缩进、说明夹在前缀中间', doc(ai(1, 2, 3), zhNote(3), `  ${author(4)}`, author(5)), { from: 5, to: 5 }, `${ai(1, 2, 3)}\n\n  ${author(4)}`],
    ['后面的手写章只有标题', doc(ai(1, 2, 3), zhNote(3), author(4), '## 第5章：作者5'), { from: 4, to: 5 }, ai(1, 2, 3)],
    ['后面的手写章带未闭合围栏，重写其后一章', doc(ai(1, 2, 3), zhNote(3), author(4), fenced(5)), { from: 5, to: 5 }, `${ai(1, 2, 3)}\n\n${author(4)}`],
    ['手写章超出全书章数', doc(ai(1, 2, 3), zhNote(3), author(...seq(4, 25))), { from: 4, to: 4 }, ai(1, 2, 3)],
  ])('%s：首次与 compact 重试的前缀都不含程序说明', (_, synopsis, range, expected) => {
    const progress = progressFor(synopsis, range)
    expect(sentPrefix(progress, 'normal')).toBe(expected)
    expect(sentPrefix(progress, 'compact')).toBe(expected)
  })

  const blocks = (text: string) => text.split(/\r?\n[\t ]*\r?\n/u)
  it.each([...changed, ...kept].map(item => [item.id, item] as const))('%s 任一范围发给模型的前缀与已确认前缀相比至多少一段整段说明，其余逐字不变', (_, item) => {
    const last = plotOutlineLastChapter(item.synopsis) ?? 0
    for (let from = 2; from <= last + 1; from++) {
      let progress: PlotOutlineProgress
      try { progress = progressFor(item.synopsis, { from, to: from }, item.lang, item.total) } catch (error) {
        if ((error as Error).message === 'GENERATION_PLOT_OUTLINE_PREFIX_INVALID') continue
        throw error
      }
      const sent = blocks(sentPrefix(progress, 'normal')), confirmed = blocks(progress.confirmedPrefix!)
      if (sent.length === confirmed.length) { expect(sent, `范围 ${from}`).toEqual(confirmed); continue }
      const removed = confirmed.findIndex((block, index) => block !== sent[index])
      expect(isPlotOutlineCoverageNote(confirmed[removed]!.trimEnd()), `范围 ${from}`).toBe(true)
      expect(sent, `范围 ${from}`).toEqual(confirmed.filter((_, index) => index !== removed))
    }
  })

  it('程序重写过说明后面的章、文末换成新说明后再重写第 4 章：中间那条程序说明仍不发给模型', () => {
    const rewritten = harness({ synopsis: '' }).write(doc(ai(1, 2, 3), zhNote(3), author(4, 5)), 4, 5)
    expect(rewritten).toBe(doc(ai(1, 2, 3), zhNote(3), ai(4, 5), zhNote(5)))
    const progress = progressFor(rewritten, { from: 4, to: 5 })
    expect(sentPrefix(progress, 'normal')).toBe(ai(1, 2, 3))
    expect(sentPrefix(progress, 'compact')).toBe(ai(1, 2, 3))
  })

  it('英文大纲重写说明后面那一章：首次与 compact 重试的前缀都不含程序说明', () => {
    const progress = progressFor(enDoc(enAi(1, 2, 3), enNote(3), enAuthor(4, 5)), { from: 4, to: 5 }, 'en-US')
    expect(sentPrefix(progress, 'normal')).toBe(enAi(1, 2, 3))
    expect(sentPrefix(progress, 'compact')).toBe(enAi(1, 2, 3))
  })

  it.each([
    ['作者在程序说明前又抄了一条同样的说明', doc(ai(1, 2, 3), zhNote(3), zhNote(3), author(4, 5)), { from: 4, to: 5 }, `${ai(1, 2, 3)}\n\n${zhNote(3)}`],
    ['作者把说明紧贴在第 3 章正文下面', doc(ai(1, 2), `${entry(3, 'AI')}\n${zhNote(3)}`, author(4, 5)), { from: 4, to: 5 }, `${ai(1, 2)}\n\n${entry(3, 'AI')}\n${zhNote(3)}`],
    ['作者在程序说明前抄了一条，续写第 6 章', doc(ai(1, 2, 3), zhNote(3), zhNote(3), author(4, 5)), { from: 6, to: 6 }, `${ai(1, 2, 3)}\n\n${zhNote(3)}\n\n${author(4, 5)}`],
  ])('%s：作者抄的那一条照常留在前缀里', (_, synopsis, range, expected) => {
    const progress = progressFor(synopsis, range)
    expect(sentPrefix(progress, 'normal')).toBe(expected)
    expect(sentPrefix(progress, 'compact')).toBe(expected)
  })
})
