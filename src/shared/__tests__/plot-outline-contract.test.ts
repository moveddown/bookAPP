import { describe, expect, it } from 'vitest'
import { validPlotOutlineEntry, plotOutlineConfirmedPrefix, plotOutlineRangeEffect, renderPlotOutlineRange, renderPlotOutlineSynopsis, validPlotOutlineAuthorPrefix, isPlotOutlineCoverageNote,
  plotOutlineNextChapter, plotOutlineLastChapter, plotOutlineRequestContract, derivePlotOutlineCursor, plotOutlineRecoveryDraft, PLOT_OUTLINE_CONTENT, PLOT_OUTLINE_PROTOCOL } from '../plot-outline-contract'
import { outlineProgress } from '../plot-outline-checkpoint'
import type { ProjectCoreSynopsisExpected } from '../../../electron/repositories/project-core-repository'
import { synopsisForDraftChapter } from '../../services/workflows/commands/generate-draft.command'

describe('chapter Markdown outline contract', () => {
  it('作者手动调过章节顺序（1、5、2、3、4）时按范围重写会丢掉第 2 章：判无效，开跑与写回都拒绝', () => {
    const source = { synopsis: `# 情节大纲\n\n${[1, 5, 2, 3, 4].map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}`, totalChapters: 12, writingLanguage: 'zh-CN' as const }
    expect(plotOutlineRangeEffect(source, { from: 3, to: 5 })).toEqual({ kind: 'invalid', lastChapter: 5, hasEntries: true, orderIssue: { kind: 'unordered' } })
    expect(() => plotOutlineConfirmedPrefix(source, { from: 3, to: 5 })).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expect(() => renderPlotOutlineRange('## 第3章：新\n新事。\n\n## 第4章：新\n新事。\n\n## 第5章：新\n新事。', { from: 3, to: 5 }, source))
      .toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
  })

  it('同一章号出现两次（1、2、3、2）时判无效并指出重复的是第 2 章', () => {
    const source = { synopsis: `# 情节大纲\n\n${[1, 2, 3, 2].map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}`, totalChapters: 12, writingLanguage: 'zh-CN' as const }
    expect(plotOutlineRangeEffect(source, { from: 4, to: 5 })).toEqual({ kind: 'invalid', lastChapter: 3, hasEntries: true, orderIssue: { kind: 'duplicate', chapter: 2 } })
  })

  it.each(['第0章', '第零章', '第〇章', 'Chapter 0'])('带「%s」序章的大纲从第 1 章起重写：有效并保留序章；序章真重复时仍拒绝', prologue => {
    const synopsis = `# 情节大纲\n\n## ${prologue}：序章\n灯塔熄灭前夜。\n\n${[1, 2].map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}`
    const source = { synopsis, totalChapters: 2, writingLanguage: 'zh-CN' as const }
    expect(plotOutlineRangeEffect(source, { from: 1, to: 2 })).toEqual({ kind: 'overwrite', whole: false, from: 1, to: 2, lastChapter: 2, prologue: true })
    expect(plotOutlineRangeEffect(source, { from: 3, to: 4 }).kind).toBe('invalid')
    expect(renderPlotOutlineRange('## 第1章：新\n新事。\n\n## 第2章：新\n新事。', { from: 1, to: 2 }, source))
      .toBe(`# 情节大纲\n\n## ${prologue}：序章\n灯塔熄灭前夜。\n\n## 第1章：新\n新事。\n\n## 第2章：新\n新事。`)
    const repeated = { ...source, synopsis: synopsis.replace('## 第1章', `## ${prologue}：又一个序章\n重复。\n\n## 第1章`) }
    expect(plotOutlineRangeEffect(repeated, { from: 1, to: 2 })).toEqual({ kind: 'invalid', lastChapter: 2, hasEntries: true, orderIssue: { kind: 'duplicate', chapter: 0 } })
  })

  it.each([
    ['只有序章', 'zh-CN', '# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。', '## 第1章：新\n新事。\n\n## 第2章：新\n新事。',
      '# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n## 第1章：新\n新事。\n\n## 第2章：新\n新事。\n\n> 本大纲已覆盖至第 2 章（全书 5 章），其余章节将在后续批次继续生成。'],
    ['only a prologue', 'en-US', '# Plot Outline\n\n## Chapter 0: Prologue\nThe night before the lighthouse went dark.', '## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.',
      '# Plot Outline\n\n## Chapter 0: Prologue\nThe night before the lighthouse went dark.\n\n## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.\n\n> This outline covers chapters 1-2 of 5; the remaining chapters will be generated in later batches.'],
    ['序章加非章节说明文字', 'zh-CN', '# 情节大纲\n\n全书基调：冷。\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n> 作者备注：序章不改。', '## 第1章：新\n新事。\n\n## 第2章：新\n新事。',
      '# 情节大纲\n\n全书基调：冷。\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n> 作者备注：序章不改。\n\n## 第1章：新\n新事。\n\n## 第2章：新\n新事。\n\n> 本大纲已覆盖至第 2 章（全书 5 章），其余章节将在后续批次继续生成。'],
    ['a prologue with notes', 'en-US', '# Plot Outline\n\nTone: cold.\n\n## Chapter 0: Prologue\nThe night before.\n\nNote: keep the prologue.', '## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.',
      '# Plot Outline\n\nTone: cold.\n\n## Chapter 0: Prologue\nThe night before.\n\nNote: keep the prologue.\n\n## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.\n\n> This outline covers chapters 1-2 of 5; the remaining chapters will be generated in later batches.'],
    ['序章后有第 3 章', 'zh-CN', '# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n## 第3章：旧\n旧事。', '## 第1章：新\n新事。\n\n## 第2章：新\n新事。',
      '# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n## 第1章：新\n新事。\n\n## 第2章：新\n新事。\n\n## 第3章：旧\n旧事。'],
    ['a prologue followed by chapter 3', 'en-US', '# Plot Outline\n\n## Chapter 0: Prologue\nThe night before.\n\n## Chapter 3: Old\nOld event.', '## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.',
      '# Plot Outline\n\n## Chapter 0: Prologue\nThe night before.\n\n## Chapter 1: New\nNew event.\n\n## Chapter 2: New\nNew event.\n\n## Chapter 3: Old\nOld event.'],
  ] as const)('生成第 1–2 章时序章原样保留在最前面（%s）', (_, writingLanguage, synopsis, body, saved) => {
    const expected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界',
      genre: '悬疑', totalChapters: 5, wordsPerChapter: 2000, writingLanguage, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const range = { from: 1, to: 2 }
    expect(renderPlotOutlineRange(body, range, expected)).toBe(saved)
    expect(validPlotOutlineAuthorPrefix(saved, { range, sourceExpected: expected, confirmedPrefix: '' }, range)).toBe(true)
  })

  const prologueBook = (language: 'zh-CN' | 'en-US', prologue: string) => {
    const zh = language === 'zh-CN'
    const chapter = (n: number, title: string, body: string) => zh ? `## 第${n}章：${title}\n${body}` : `## Chapter ${n}: ${title}\n${body}`
    const chapters: Record<number, string> = zh
      ? { 1: chapter(1, '雨夜', '找到信件。'), 2: chapter(2, '码头', '追到码头。'), 3: chapter(3, '灯塔', '登上灯塔。'), 4: chapter(4, '钟声', '听见钟声。'), 5: chapter(5, '天亮', '守塔人离开。') }
      : { 1: chapter(1, 'Rain', 'A letter.'), 2: chapter(2, 'Dock', 'The chase.'), 3: chapter(3, 'Lighthouse', 'The climb.'), 4: chapter(4, 'Bell', 'The bell.'), 5: chapter(5, 'Dawn', 'The keeper leaves.') }
    const tail = (n: number) => zh ? `> 本大纲已覆盖至第 ${n} 章（全书 24 章），其余章节将在后续批次继续生成。` : `> This outline covers chapters 1-${n} of 24; the remaining chapters will be generated in later batches.`
    const title = zh ? '# 情节大纲' : '# Plot Outline'
    const head = zh ? `${title}\n\n## ${prologue}：序章\n灯塔熄灭前夜。` : `${title}\n\n## ${prologue}: Prologue\nThe night before.`
    const expected = (synopsis: string): ProjectCoreSynopsisExpected => ({ synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界',
      genre: '悬疑', totalChapters: 24, wordsPerChapter: 2000, writingLanguage: language, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' })
    const join = (...numbers: number[]) => numbers.map(n => chapters[n]).join('\n\n')
    return { head, tail, expected, join, chapters }
  }

  it.each([
    ['zh-CN', '第0章'], ['zh-CN', '第零章'], ['zh-CN', '第〇章'], ['en-US', 'Chapter 0'],
  ] as const)('只有「%s / %s」序章的作品生成第 1–2 章后：部分完成 2 / 24、下一批从第 3 章续写，续写与恢复都保留序章', (language, prologue) => {
    const { head, tail, expected, join } = prologueBook(language, prologue)
    const afterFirst = `${head}\n\n${join(1, 2)}\n\n${tail(2)}`
    expect(renderPlotOutlineRange(join(1, 2), { from: 1, to: 2 }, expected(head))).toBe(afterFirst)

    const source = expected(afterFirst)
    expect(outlineProgress(afterFirst, null, language, 24)).toEqual({ kind: 'partial', coveredTo: 2, total: 24 })
    expect(plotOutlineNextChapter(source)).toBe(3)
    expect(plotOutlineRangeEffect(source, { from: 3, to: 4 })).toEqual({ kind: 'continue', after: 2 })
    const confirmedPrefix = `${head.slice(head.indexOf('## '))}\n\n${join(1, 2)}`
    expect(plotOutlineConfirmedPrefix(source, { from: 3, to: 4 })).toBe(confirmedPrefix)
    expect(derivePlotOutlineCursor({ from: 3, to: 4 }, 0, [])).toEqual({ kind: 'request', chapterNumber: 3, attempt: 'normal' })

    const afterSecond = `${head}\n\n${join(1, 2, 3, 4)}\n\n${tail(4)}`
    expect(renderPlotOutlineRange(join(3, 4), { from: 3, to: 4 }, source)).toBe(afterSecond)
    expect(outlineProgress(afterSecond, null, language, 24)).toEqual({ kind: 'partial', coveredTo: 4, total: 24 })
    const progress = { range: { from: 3, to: 4 }, sourceExpected: source, confirmedPrefix }
    expect(validPlotOutlineAuthorPrefix(afterSecond, progress, { from: 3, to: 4 })).toBe(true)
    expect(validPlotOutlineAuthorPrefix(`${head}\n\n${join(1, 2, 3)}\n\n${tail(3)}`, progress, { from: 3, to: 3 })).toBe(true)

    const recovery = plotOutlineRecoveryDraft({ ...progress, protocol: PLOT_OUTLINE_PROTOCOL, content: PLOT_OUTLINE_CONTENT, targetUnits: 600,
      cursor: { kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' }, composition: null })
    expect(recovery).toBe(`${head}\n\n${join(1, 2)}\n\n${language === 'zh-CN' ? '## 第3章：' : '## Chapter 3:'}\n\n${tail(3)}`)
  })

  it.each([
    ['没有顶层标题', 'zh-CN', '## 第0章：序章\n灯塔熄灭前夜。'],
    ['no top-level title', 'en-US', '## Chapter 0: Prologue\nThe night before.'],
    ['自定义顶层标题', 'zh-CN', '# 灯塔纪事\n\n## 第0章：序章\n灯塔熄灭前夜。'],
    ['a custom top-level title', 'en-US', '# The Lighthouse\n\n## Chapter 0: Prologue\nThe night before.'],
  ] as const)('只有序章、%s的作品生成第 1–2 章后补上标准标题，能从第 3 章续写，序章与第 1–2 章逐字不变', (_, language, authored) => {
    const { tail, expected, join } = prologueBook(language, '')
    const title = language === 'zh-CN' ? '# 情节大纲' : '# Plot Outline'
    const afterFirst = `${title}\n\n${authored}\n\n${join(1, 2)}\n\n${tail(2)}`
    expect(renderPlotOutlineRange(join(1, 2), { from: 1, to: 2 }, expected(authored))).toBe(afterFirst)
    expect(validPlotOutlineAuthorPrefix(afterFirst, { range: { from: 1, to: 2 }, sourceExpected: expected(authored), confirmedPrefix: '' }, { from: 1, to: 2 })).toBe(true)

    const source = expected(afterFirst)
    expect(outlineProgress(afterFirst, null, language, 24)).toEqual({ kind: 'partial', coveredTo: 2, total: 24 })
    expect(plotOutlineNextChapter(source)).toBe(3)
    expect(plotOutlineRangeEffect(source, { from: 3, to: 4 })).toEqual({ kind: 'continue', after: 2 })
    expect(renderPlotOutlineRange(join(3, 4), { from: 3, to: 4 }, source)).toBe(`${title}\n\n${authored}\n\n${join(1, 2, 3, 4)}\n\n${tail(4)}`)
  })

  it.each([
    ['zh-CN', '# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。', '> 本大纲已覆盖至第 2 章（全书 30 章），其余章节将在后续批次继续生成。'],
    ['zh-CN', '## 第0章：序章\n灯塔熄灭前夜。', '> 本大纲已覆盖至第 5 章（全书 24 章），其余章节将在后续批次继续生成。'],
    ['en-US', '# Plot Outline\n\n## Chapter 0: Prologue\nThe night before.', '> This outline covers chapters 1-2 of 30; the remaining chapters will be generated in later batches.'],
  ] as const)('只有序章、序章末尾一行说明句（%s）：生成第 1–2 章后它按作者原文留在序章里，新说明只在最后一行，能从第 3 章续写', (language, prologueText, authoredTail) => {
    const { tail, expected, join } = prologueBook(language, '')
    const title = language === 'zh-CN' ? '# 情节大纲' : '# Plot Outline'
    const saved = renderPlotOutlineRange(join(1, 2), { from: 1, to: 2 }, expected(`${prologueText}\n\n${authoredTail}`))
    expect(saved).toBe(`${title}\n\n${prologueText.replace(`${title}\n\n`, '')}\n\n${authoredTail}\n\n${join(1, 2)}\n\n${tail(2)}`)
    expect(saved.split('\n').at(-1)).toBe(tail(2))
    expect(plotOutlineNextChapter(expected(saved))).toBe(3)
  })

  it.each([['zh-CN', '第0章'], ['en-US', 'Chapter 0']] as const)('序章加第 1–5 章（%s）从第 3 章重写第 3–5 章：有效，序章与第 1–2 章原样保留', (language, prologue) => {
    const { head, tail, expected, join } = prologueBook(language, prologue)
    const source = expected(`${head}\n\n${join(1, 2, 3, 4, 5)}\n\n${tail(5)}`)
    expect(plotOutlineRangeEffect(source, { from: 3, to: 5 })).toEqual({ kind: 'overwrite', whole: false, from: 3, to: 5, lastChapter: 5, prologue: true })
    const rewritten = language === 'zh-CN' ? '## 第3章：新\n新事。\n\n## 第4章：新\n新事。\n\n## 第5章：新\n新事。' : '## Chapter 3: New\nNew.\n\n## Chapter 4: New\nNew.\n\n## Chapter 5: New\nNew.'
    expect(renderPlotOutlineRange(rewritten, { from: 3, to: 5 }, source)).toBe(`${head}\n\n${join(1, 2)}\n\n${rewritten}\n\n${tail(5)}`)
  })

  it.each([
    ['第 0 章出现两次（0、1、2、0）', [0, 1, 2, 0], { kind: 'duplicate', chapter: 0 }],
    ['第 0 章不在最前（1、0、2）', [1, 0, 2], { kind: 'unordered' }],
  ] as const)('%s：续写第 3–4 章仍判无效并给出对应原因', (_, order, orderIssue) => {
    const synopsis = `# 情节大纲\n\n${order.map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}\n\n> 本大纲已覆盖至第 2 章（全书 24 章），其余章节将在后续批次继续生成。`
    const source = { synopsis, totalChapters: 24, writingLanguage: 'zh-CN' as const }
    expect(plotOutlineRangeEffect(source, { from: 3, to: 4 })).toEqual({ kind: 'invalid', lastChapter: 2, hasEntries: true, orderIssue })
    expect(() => plotOutlineConfirmedPrefix(source, { from: 3, to: 4 })).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expect(plotOutlineNextChapter(source)).toBe(1)
  })

  it.each([
    ['## 第一章：起点\n当前章事实。', '## 第二章：后续\n后续章事实。'],
    ['- 第1章：起点\n当前章事实。', '- 第2章：后续\n后续章事实。'],
    ['# 第1章：起点\n当前章事实。', '## 第2章：后续\n后续章事实。'],
  ])('rejects chapter styles whose real draft consumer would retain the whole outline', (first, second) => {
    const synopsis = `${first}\n\n${second}`
    expect(synopsisForDraftChapter(synopsis, 1)).toBe(synopsis)
    expect([first, second].every((entry, index) => validPlotOutlineEntry(entry, index + 1))).toBe(false)
  })
  const MASTER_EXTRA_CHAPTER_LINE = /^[\t ]*(?:#{1,6}[\t ]+|(?:[-*+][\t ]+)?(?:第[^\r\n]*章|Chapters?\b))/imu
  const ORDINAL_TIMES_PROSE = ['第一次见面时，她正在修改一篇文章。', '- 第一次见面时，她正在修改一篇文章。', '第一次读完这篇文章。', '第一次读第二章，她发现了秘密。', '第一次读完那篇文章，她哭了。', '第 8 次读完这篇文章。', '第8 次读第二章，她发现了秘密。', '- 第 8次见面时，她正在修改一篇文章。', '第　8　次读第二章。', '第 8 次读第二章。', '第 8 次读第二章。']
  const MASTER_ACCEPTED_PROSE = ['她第一次读第八和第九章。', '他翻开第三章，', 'She reread chapter three, then slept.', 'In chapter 3, she wept.']
  const MASTER_REJECTED_LINES = [
    '第7章：重复章', '## 第8章：下一章', '- 第8章：下一章', '第8章：下一章', '第8章 追逐',
    '第8至9章：合并章', '第八、九章：合并章', '第8/9章：合并章', '第八／九章：合并章', '第八和第九章：追逐与逃亡', '第八与第九章：追逐与逃亡', '第8到9章：追逐与逃亡', '第8~9章：追逐与逃亡', '第8，9章：合并章', '第8及9章：追逐与逃亡', '第8以及9章：合并章',
    '第8至第9章：后续分章', '第８章：下一章', '第八～第九章：合并章', '第廿八章：下一章', '第壹章：另一章',
    '第貳章：追逐', '第參章：逃亡', '第陸章：真相', '第兩章：合併', '第壹萬章：終章', '第一万章：终章', '第8.5章：下一章', '第8&9章：合并章', '第8/9章：', '第八、九章：', '第8和第9两个章节：合并章',
    '第2卷第8章：下一章', '- 第二部 第八章：下一章', '第三集第9章：下一章', '第壹篇第八至九章：合并章', '第二册第八章：下一章', '第一幕第八章：',
    '第二卷：第八章：下一章', '第二卷·第八章：下一章', '第二卷，第八章：下一章', '### 第八章', '- 第八章：',
    '第 八 章：下一章', '第 8–9 章：章组', '第八-九章：章组', '第8 — 9章：章组',
    '## 第二章：下一章', '第2章', '第8-9章：合并章', '第8　章：下一章',
    '## 章外概览', 'Chapter 8: Next', 'Chapter 8:', '- Chapters 8-9: Group', 'Chapters 8 and 9: The escape', 'Chapter VIII: The escape', 'Chapter Eight: The escape',
    '第三章的结尾让她落泪。', '第一，她不信任他；第二，她要读完第三章。', '第一部小说的第二章，她读完了。', '第三天，他重读了第二章的笔记。', '第一天读第二章，她发现了秘密。',
  ]
  const entryWithBodyLine = (line: string) => `## 第7章：标题\n行动和结果。\n\n${line}\n后续内容。`
  it.each([...ORDINAL_TIMES_PROSE, ...MASTER_ACCEPTED_PROSE])('accepts ordinary prose without requesting a compact retry: %s', prose => {
    const text = `## 第7章：标题\n\n${prose}`
    expect(validPlotOutlineEntry(text, 7)).toBe(true)
    expect(derivePlotOutlineCursor({ from: 1, to: 8 }, 6, [{
      purpose: 'plot-outline:chapter:7:normal', status: 'settled', finishReason: 'stop',
      artifact: { artifactId: 'normal-7', text, revision: 1, textHash: 'a'.repeat(64) },
    }])).toEqual({ kind: 'accept', chapterNumber: 7, artifactIds: ['normal-7'], text })
  })
  it.each(ORDINAL_TIMES_PROSE)('#613: a 第N次 prose line that master took for another chapter is accepted: %s', line => {
    const text = entryWithBodyLine(line)
    expect(MASTER_EXTRA_CHAPTER_LINE.test(text.slice(text.indexOf('\n')))).toBe(true)
    expect(validPlotOutlineEntry(text, 7)).toBe(true)
  })
  it.each([...MASTER_REJECTED_LINES, ...MASTER_ACCEPTED_PROSE, ...ORDINAL_TIMES_PROSE])('accepts a body line only where master accepts it or it is listed 第N次 prose: %s', line => {
    const text = entryWithBodyLine(line)
    if (validPlotOutlineEntry(text, 7)) expect(!MASTER_EXTRA_CHAPTER_LINE.test(text.slice(text.indexOf('\n'))) || ORDINAL_TIMES_PROSE.includes(line)).toBe(true)
  })
  it.each([...MASTER_REJECTED_LINES, '> 后续概览：下一章', '```\n围栏内容\n```'])('rejects an extra heading or forbidden marker after a valid first heading: %s', line => {
    expect(validPlotOutlineEntry(entryWithBodyLine(line), 7)).toBe(false)
  })
  it('still rejects a later chapter line after an accepted 第N次 prose line', () => {
    expect(validPlotOutlineEntry('## 第7章：标题\n第一次读完那篇文章。\n第8章 追逐\n后续内容。', 7)).toBe(false)
  })

  const zhCoverage = (n: number, total = 24) => `> 本大纲已覆盖至第 ${n} 章（全书 ${total} 章），其余章节将在后续批次继续生成。`
  const enCoverage = (n: number, total = 24) => `> This outline covers chapters 1-${n} of ${total}; the remaining chapters will be generated in later batches.`
  const modelAttempt = (chapter: number, kind: 'normal' | 'compact', text: string) => ({
    purpose: `plot-outline:chapter:${chapter}:${kind}`, status: 'settled' as const, finishReason: 'stop',
    artifact: { artifactId: `${kind}-${chapter}`, text, revision: 1, textHash: 'a'.repeat(64) },
  })
  it.each([
    ['章末整行中文说明', `## 第4章：新4\n新4。\n\n${zhCoverage(4)}`],
    ['章末整行英文说明', `## 第4章：新4\n新4。\n\n${enCoverage(4)}`],
    ['章号与全书章数都不是本书的', `## 第4章：新4\n新4。\n\n${zhCoverage(9, 30)}`],
    ['说明行在正文中间', `## 第4章：新4\n${zhCoverage(4)}\n新4。`],
    ['说明行末尾带空格', `## 第4章：新4\n新4。\n\n${zhCoverage(4)}  `],
    ['CRLF 换行、说明行后还有正文', `## 第4章：新4\r\n新4。\r\n${zhCoverage(4)}\r\n林岚在灯塔下停住。`],
  ])('#1164：模型产物里有一整行说明模板（%s）时不接受，改发 compact 重试', (_, text) => {
    expect(derivePlotOutlineCursor({ from: 4, to: 4 }, 0, [modelAttempt(4, 'normal', text)])).toEqual({ kind: 'request', chapterNumber: 4, attempt: 'compact' })
  })
  it.each([
    ['行内引用说明字样', `## 第4章：新4\n他想起那行「本大纲已覆盖至第 2 章」的字。`],
    ['说明前面还有别的文字', `## 第4章：新4\n新4。\n他念道${zhCoverage(4)}`],
    ['去掉引用符号的整行', `## 第4章：新4\n新4。\n\n${zhCoverage(4).slice(2)}`],
    ['改了一个字的整行', `## 第4章：新4\n新4。\n\n${zhCoverage(4).replace('后续批次', '下个批次')}`],
    ['行首缩进的说明', `## 第4章：新4\n新4。\n\n  ${zhCoverage(4)}`],
  ])('#1164：只是引用说明字样、不是整行模板（%s）的模型产物照常接受', (_, text) => {
    expect(derivePlotOutlineCursor({ from: 4, to: 4 }, 0, [modelAttempt(4, 'normal', text)])).toEqual({ kind: 'accept', chapterNumber: 4, artifactIds: ['normal-4'], text })
  })
  it('#1164：第一次章末抄了说明、重试写干净后，写回再续写，被接受的每一行都还在', () => {
    const chapter = (n: number) => `## 第${n}章：作者${n}\n作者写的第${n}章。`
    const synopsis = ['# 情节大纲', chapter(1), chapter(2), chapter(3), zhCoverage(3), chapter(4), chapter(5), chapter(6)].join('\n\n')
    const source = { synopsis, totalChapters: 24, writingLanguage: 'zh-CN' as const }
    const copied = `## 第4章：新4\n新4。\n\n${zhCoverage(4)}`, clean = '## 第4章：新4\n新4。\n\n林岚在灯塔下停住。'
    const cursor = derivePlotOutlineCursor({ from: 4, to: 4 }, 0, [modelAttempt(4, 'normal', copied), modelAttempt(4, 'compact', clean)])
    if (cursor.kind !== 'accept') throw new Error(`expected accept, got ${cursor.kind}`)
    const written = renderPlotOutlineRange(cursor.text, { from: 4, to: 4 }, source)
    const next = plotOutlineNextChapter({ ...source, synopsis: written })
    expect(next).toBe(7)
    const continued = renderPlotOutlineRange('## 第7章：续7\n续7。', { from: 7, to: 7 }, { ...source, synopsis: written }).split('\n')
    expect(cursor.text.split('\n').filter(line => line.trim() && !continued.includes(line))).toEqual([])
  })
  it('#1164：两次产物都带整行说明时停在重试用尽，不写回任何一次', () => {
    const copied = `## 第4章：新4\n新4。\n\n${zhCoverage(4)}`
    expect(derivePlotOutlineCursor({ from: 4, to: 4 }, 0, [modelAttempt(4, 'normal', copied), modelAttempt(4, 'compact', copied)]))
      .toEqual({ kind: 'stopped', chapterNumber: 4, reason: 'attempts-exhausted' })
  })
  it('returns within 200ms for a body line of 16000 repetitions of 第八、', () => {
    const run = '第八、'.repeat(16000)
    const started = performance.now()
    expect(validPlotOutlineEntry(`## 第7章：标题\n\n${run}`, 7)).toBe(true)
    expect(validPlotOutlineEntry(`## 第7章：标题\n\n${run}章`, 7)).toBe(false)
    expect(performance.now() - started).toBeLessThan(200)
  })
  it('counts the full entry in Unicode code points without truncating a 1201 point entry', () => {
    const heading = '## 第1章：标题\n'
    const maximum = heading + '😀'.repeat(1200 - [...heading].length)
    expect([...maximum]).toHaveLength(1200)
    expect(maximum.length).toBeGreaterThan(1200)
    expect(validPlotOutlineEntry(maximum, 1)).toBe(true)
    expect(validPlotOutlineEntry(`${maximum}尾`, 1)).toBe(true)
  })
  it.each([
    '第1–2章：组\n正文', 'Chapters 1-2: Group\nBody', 'Chapters 1: Group\nBody',
    '前言\n第1章：题\n正文', '第1章：题\n正文\nChapter 2: Other\nBody',
    '第1章：题\n正文\n## 章外概览\n正文', '第1章：题', '第2章：错章\n正文',
    '第1章：题\n正文\n> 后续概览：第二章', '```\n第1章：题\n正文\n```',
  ])('refuses a structurally ambiguous or extra-chapter entry: %s', text => {
    expect(validPlotOutlineEntry(text, 1)).toBe(false)
  })
  it.each(['## 第1章：起点\n行动和结果。', '## Chapter 1: Beginning\nAction and result.'])('accepts a uniform single chapter heading: %s', text => {
    expect(validPlotOutlineEntry(text, 1)).toBe(true)
  })
  it('retains a confirmed prefix and the untouched tail when replacing an earlier chapter', () => {
    const expected: ProjectCoreSynopsisExpected = { synopsis: '', premise: '前提', charactersArch: '角色', worldbuilding: '世界',
      genre: '悬疑', totalChapters: 3, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const prefix = '## 第1章：作者已确认\n原事实必须保留。'
    expected.synopsis = renderPlotOutlineSynopsis(prefix, 1, expected)
    expect(plotOutlineConfirmedPrefix(expected, { from: 2, to: 3 })).toBe(prefix)
    expect(() => plotOutlineConfirmedPrefix(expected, { from: 3, to: 3 })).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expected.synopsis = renderPlotOutlineSynopsis(`${prefix}\n\n## 第2章：确认尾部\n不能丢失。`, 2, expected)
    expect(plotOutlineConfirmedPrefix(expected, { from: 1, to: 1 })).toBe('')
    const replacement = renderPlotOutlineRange('## 第1章：新章\n替换首章。', { from: 1, to: 1 }, expected)
    expect(replacement.slice(replacement.indexOf('## 第2章'))).toBe(expected.synopsis.slice(expected.synopsis.indexOf('## 第2章')))
  })
  it('accepts only a complete continuous author prefix within the original selection and keeps prior author chapters exact', () => {
    const expected: ProjectCoreSynopsisExpected = { synopsis: '', premise: '前提', charactersArch: '角色', worldbuilding: '世界',
      genre: '悬疑', totalChapters: 4, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
    const confirmedPrefix = '## 第1章：已确认\n保留原章。'
    expected.synopsis = renderPlotOutlineSynopsis(confirmedPrefix, 1, expected)
    const progress = { range: { from: 2, to: 3 }, sourceExpected: expected, confirmedPrefix }
    const authored = '## 第2章：补齐\n完整作者内容。'
    expect(validPlotOutlineAuthorPrefix(renderPlotOutlineSynopsis(`${confirmedPrefix}\n\n${authored}`, 2, expected), progress, { from: 2, to: 2 })).toBe(true)
    for (const body of [authored, `${confirmedPrefix}\n\n## 第2章：\n`, `${confirmedPrefix}\n\n## 第3章：跳章\n完整作者内容。`,
      `${confirmedPrefix.replace('保留原章', '替换原章')}\n\n${authored}`, `${confirmedPrefix}\n\n${authored}\n\n## 第4章：越界\n未来。`]) {
      expect(validPlotOutlineAuthorPrefix(renderPlotOutlineSynopsis(body, 2, expected), progress, { from: 2, to: 2 })).toBe(false)
    }
  })

  describe('只有序章时开头的标准标题与末尾旧覆盖说明（#418）', () => {
    const expected = (synopsis: string) => ({ synopsis, totalChapters: 24, writingLanguage: 'zh-CN' as const })
    const zhNote = (n: number) => `> 本大纲已覆盖至第 ${n} 章（全书 24 章），其余章节将在后续批次继续生成。`
    const body = '## 第1章：新\n新事。\n\n## 第2章：新\n新事。'
    const saved = (authored: string) => `# 情节大纲\n\n${authored}\n\n${body}\n\n${zhNote(2)}`

    it('夹着十万行空白时清理旧说明仍是线性耗时', () => {
      for (const filler of ['\n', '\n \t']) {
        const synopsis = `# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。${filler.repeat(100_000)}\n备注`
        const started = performance.now()
        const result = renderPlotOutlineRange(body, { from: 1, to: 2 }, expected(synopsis))
        expect(performance.now() - started).toBeLessThan(1_000)
        expect(result.startsWith('# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。')).toBe(true)
        expect(result.endsWith(`备注\n\n${body}\n\n${zhNote(2)}`)).toBe(true)
      }
    })

    it('CRLF 换行的大纲生成后开头只有一行标准标题，序章末尾的说明句（可连续多条）按作者原文保留', () => {
      const crlf = (text: string) => text.replaceAll('\n', '\r\n')
      const synopsis = crlf(`# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。\n\n${zhNote(3)}\n\n${zhNote(5)}`)
      const result = renderPlotOutlineRange(body, { from: 1, to: 2 }, expected(synopsis))
      expect(result.match(/# 情节大纲/gu)).toHaveLength(1)
      expect(result).toBe(saved(`## 第0章：序章\r\n灯塔熄灭前夜。\r\n\r\n${zhNote(3)}\r\n\r\n${zhNote(5)}`))
    })

    it('前言写在标准标题之前时，生成后也只有一行标准标题，前言原样保留', () => {
      const result = renderPlotOutlineRange(body, { from: 1, to: 2 }, expected('全书基调：冷。\n\n# 情节大纲\n\n## 第0章：序章\n灯塔熄灭前夜。'))
      expect(result).toBe(saved('全书基调：冷。\n\n## 第0章：序章\n灯塔熄灭前夜。'))
    })

    it('与覆盖说明只差几个字的作者末行不当作旧说明删掉', () => {
      const authored = `## 第0章：序章\n灯塔熄灭前夜。\n\n${zhNote(3).replace('继续生成', '慢慢生成')}`
      expect(renderPlotOutlineRange(body, { from: 1, to: 2 }, expected(`# 情节大纲\n\n${authored}`))).toBe(saved(authored))
    })

    it('写入的覆盖说明能被同一来源认出：中英文、任意章数', () => {
      for (const language of ['zh-CN', 'en-US'] as const) {
        const tail = renderPlotOutlineSynopsis('', 7, { totalChapters: 30, writingLanguage: language }).split('\n').at(-1)!
        expect(isPlotOutlineCoverageNote(tail)).toBe(true)
        expect(isPlotOutlineCoverageNote(`${tail} `)).toBe(false)
      }
    })
  })

  describe('只有序章的大纲（#417）', () => {
    const prologueOnly = (language: 'zh-CN' | 'en-US') => language === 'zh-CN'
      ? `# 情节大纲\n\n## 第0章：序章\n${'守塔人听见第十三声钟，灯塔在那一夜熄灭。'.repeat(4)}`
      : `# Plot Outline\n\n## Chapter 0: Prologue\n${'The keeper hears the thirteenth bell and the lighthouse goes dark. '.repeat(2)}`

    it.each(['zh-CN', 'en-US'] as const)('超过 50 字也算还没开始生成（%s），不是已完成', language => {
      expect(outlineProgress(prologueOnly(language), null, language, 24)).toEqual({ kind: 'empty' })
    })

    it('没有按章标题的整份大纲仍算已完成', () => {
      expect(outlineProgress(`# 情节大纲\n\n${'全书分三幕，林舟追查失踪者。'.repeat(6)}`, null, 'zh-CN', 24)).toEqual({ kind: 'complete' })
    })

    it('从第 1 章起写是接在序章之后续写；重写中间几章时说明序章也保留', () => {
      const source = { synopsis: prologueOnly('zh-CN'), totalChapters: 24, writingLanguage: 'zh-CN' as const }
      expect(plotOutlineRangeEffect(source, { from: 1, to: 5 })).toEqual({ kind: 'continue', after: 0 })
      expect(plotOutlineNextChapter(source)).toBe(1)
      const withChapters = { ...source, synopsis: `${source.synopsis}\n\n${[1, 2, 3, 4, 5].map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}` }
      expect(plotOutlineRangeEffect(withChapters, { from: 3, to: 5 })).toEqual({ kind: 'overwrite', whole: false, from: 3, to: 5, lastChapter: 5, prologue: true })
    })
  })

  describe('从第 1 章起生成时发给模型的已接受前缀（#417）', () => {
    const request = (synopsis: string) => {
      const sourceExpected: ProjectCoreSynopsisExpected = { synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界',
        genre: '悬疑', totalChapters: 24, wordsPerChapter: 2000, writingLanguage: 'zh-CN', plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
      const range = { from: 1, to: 2 }
      const prompt = plotOutlineRequestContract({ protocol: PLOT_OUTLINE_PROTOCOL, range, content: PLOT_OUTLINE_CONTENT, targetUnits: 600,
        cursor: { kind: 'request', chapterNumber: 1, attempt: 'normal' }, sourceExpected, confirmedPrefix: plotOutlineConfirmedPrefix(sourceExpected, range), composition: null }, 1, 'normal')
      return prompt.slice(prompt.indexOf('【已接受大纲前缀】'), prompt.indexOf('【已接受大纲前缀结束】') + '【已接受大纲前缀结束】'.length)
    }
    const PROLOGUE = '## 第0章：序章\n守塔人听见第十三声钟。'

    it('有序章时模型写第 1 章能看到作者的序章（序章末尾的说明句按原文带上），看不到被替换的旧章', () => {
      const note = '> 本大纲已覆盖至第 2 章（全书 24 章），其余章节将在后续批次继续生成。'
      expect(request(`# 情节大纲\n\n${PROLOGUE}\n\n${note}`)).toBe(`【已接受大纲前缀】\n${PROLOGUE}\n\n${note}\n【已接受大纲前缀结束】`)
      expect(request(`# 情节大纲\n\n${PROLOGUE}\n\n## 第1章：旧\n旧事。\n\n## 第3章：留\n留下。`))
        .toBe(`【已接受大纲前缀】\n${PROLOGUE}\n【已接受大纲前缀结束】`)
    })

    it('没有序章时前缀仍为空', () => {
      expect(request('# 情节大纲\n\n## 第1章：旧\n旧事。')).toBe('【已接受大纲前缀】\n\n【已接受大纲前缀结束】')
      expect(request('')).toBe('【已接受大纲前缀】\n\n【已接受大纲前缀结束】')
    })
  })

  describe('AI 分批生成后作者手写后续章节（#1140）：master 放行的原样不变，只有 master 拒绝时才认「master 认可的大纲 + 紧接的手写章」', () => {
    const book = (language: 'zh-CN' | 'en-US') => {
      const zh = language === 'zh-CN'
      const entry = (n: number, who: string) => zh ? `## 第${n}章：${who}${n}\n${who}写的第${n}章。` : `## Chapter ${n}: ${who} ${n}\n${who} wrote chapter ${n}.`
      const ai = (...numbers: number[]) => numbers.map(n => entry(n, zh ? 'AI' : 'Model')).join('\n\n')
      const author = (...numbers: number[]) => numbers.map(n => entry(n, zh ? '作者' : 'Author')).join('\n\n')
      const note = (n: number) => zh ? `> 本大纲已覆盖至第 ${n} 章（全书 24 章），其余章节将在后续批次继续生成。` : `> This outline covers chapters 1-${n} of 24; the remaining chapters will be generated in later batches.`
      const title = zh ? '# 情节大纲' : '# Plot Outline'
      const doc = (...parts: string[]) => [title, ...parts].join('\n\n')
      const source = (synopsis: string) => ({ synopsis, totalChapters: 24, writingLanguage: language })
      const expected = (synopsis: string): ProjectCoreSynopsisExpected => ({ synopsis, premise: '前提', charactersArch: '角色', worldbuilding: '世界',
        genre: '悬疑', totalChapters: 24, wordsPerChapter: 2000, writingLanguage: language, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' })
      return { ai, author, note, title, doc, source, expected }
    }
    const zh = book('zh-CN')
    const marker = '> ⚠️ **本大纲未完成**：生成被输出长度中断，以上为已自动保存的已完成部分。'
    const overview = '## 后续概览\n第 6-24 章：主角一路北上。'
    const fenced = (n: number) => `## 第${n}章：作者${n}\n作者写的第${n}章。\n\`\`\`\n信件原文`
    const quoting = (n: number) => `## 第${n}章：作者${n}\n作者写的第${n}章。\n作者批注：上次看到「本大纲已覆盖至第 2 章」那行时停的笔。`
    const writeToEnd = (start: string) => {
      let synopsis = start
      for (let next = plotOutlineNextChapter(zh.source(synopsis)); next > 1; next = plotOutlineNextChapter(zh.source(synopsis)))
        synopsis = renderPlotOutlineRange(zh.ai(next), { from: next, to: next }, zh.source(synopsis))
      return synopsis
    }

    it.each([
      ['R0 说明在手写章之前', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5))],
      ['R0 说明留在手写章之后', zh.doc(zh.ai(1, 2, 3), zh.author(4, 5), zh.note(3))],
    ])('%s：从第 6 章续写，写第 6 章后逐字是规范大纲，写满 24 章显示已完成', (_, synopsis) => {
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(6)
      expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'partial', coveredTo: 5, total: 24 })
      expect(plotOutlineRangeEffect(zh.source(synopsis), { from: 6, to: 8 })).toEqual({ kind: 'continue', after: 5 })
      expect(plotOutlineConfirmedPrefix(zh.source(synopsis), { from: 6, to: 8 })).toBe(`${zh.ai(1, 2, 3)}\n\n${zh.author(4, 5)}`)
      const saved = renderPlotOutlineRange(zh.ai(6), { from: 6, to: 6 }, zh.source(synopsis))
      expect(saved).toBe(zh.doc(zh.ai(1, 2, 3), zh.author(4, 5), zh.ai(6), zh.note(6)))
      const full = writeToEnd(synopsis)
      expect(plotOutlineLastChapter(full)).toBe(24)
      expect(full).not.toContain('本大纲已覆盖至第')
      expect(outlineProgress(full, null, 'zh-CN', 24)).toEqual({ kind: 'complete' })
    })

    it.each([
      ['R1 末尾有未完成标记', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5), marker)],
      ['R1a 没有说明、末尾有未完成标记', zh.doc(zh.ai(1, 2, 3, 4, 5), marker)],
      ['R1b 末尾有旧版「后续概览」段', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5), overview)],
    ])('%s：与 master 一样拒绝续写，正式大纲不会写进未完成标记或概览段', (_, synopsis) => {
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(1)
      expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'unresumable' })
      expect(plotOutlineRangeEffect(zh.source(synopsis), { from: 6, to: 6 }).kind).toBe('invalid')
      expect(() => renderPlotOutlineRange(zh.ai(6), { from: 6, to: 6 }, zh.source(synopsis))).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    })

    it.each([
      ['R2 中间旧说明 + 手写章带未闭合代码块 + 末尾当前说明', [zh.ai(1, 2, 3), zh.note(3), zh.author(4), fenced(5)], 5],
      ['R2a 中间旧说明 + 手写章 + 末尾当前说明', [zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5)], 5],
      ['R2b 单条当前说明，第 3 章正文引用了说明字样', [zh.ai(1, 2), quoting(3)], 3],
      ['R2c 中间旧说明 + 末尾当前说明，第 5 章正文引用了说明字样', [zh.ai(1, 2, 3), zh.note(3), zh.author(4), quoting(5)], 5],
    ] as const)('%s：与 master 一样放行，续写只在末尾换说明，其余逐字不动', (_, parts, last) => {
      const synopsis = zh.doc(...parts, zh.note(last))
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(last + 1)
      expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'partial', coveredTo: last, total: 24 })
      expect(renderPlotOutlineRange(zh.ai(last + 1), { from: last + 1, to: last + 1 }, zh.source(synopsis)))
        .toBe(zh.doc(...parts, zh.ai(last + 1), zh.note(last + 1)))
    })

    it('英文大纲的报告者场景：从第 6 章续写，写第 6 章后逐字是规范大纲', () => {
      const en = book('en-US')
      for (const synopsis of [en.doc(en.ai(1, 2, 3), en.note(3), en.author(4, 5)), en.doc(en.ai(1, 2, 3), en.author(4, 5), en.note(3))]) {
        expect(plotOutlineNextChapter(en.source(synopsis))).toBe(6)
        expect(outlineProgress(synopsis, null, 'en-US', 24)).toEqual({ kind: 'partial', coveredTo: 5, total: 24 })
        expect(renderPlotOutlineRange(en.ai(6), { from: 6, to: 6 }, en.source(synopsis))).toBe(en.doc(en.ai(1, 2, 3), en.author(4, 5), en.ai(6), en.note(6)))
      }
    })

    it('CRLF 换行的报告者场景：从第 6 章续写，存下的大纲是 LF 规范形态', () => {
      const synopsis = zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5)).replaceAll('\n', '\r\n')
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(6)
      expect(renderPlotOutlineRange(zh.ai(6), { from: 6, to: 6 }, zh.source(synopsis))).toBe(zh.doc(zh.ai(1, 2, 3), zh.author(4, 5), zh.ai(6), zh.note(6)))
    })

    it.each([
      ['zh-CN', quoting(5)],
      ['en-US', '## Chapter 5: Author 5\nAuthor wrote chapter 5.\nAuthor\'s note: I stopped when I saw "This outline covers chapters 1-2".'],
    ] as const)('%s 手写章正文引用了说明字样（#1157）：从第 6 章续写，引用原样保留，写满 24 章显示已完成', (language, chapter5) => {
      const lang = book(language)
      for (const synopsis of [lang.doc(lang.ai(1, 2, 3), lang.note(3), lang.author(4), chapter5), lang.doc(lang.ai(1, 2, 3), lang.author(4), chapter5, lang.note(3))]) {
        expect(plotOutlineNextChapter(lang.source(synopsis))).toBe(6)
        expect(outlineProgress(synopsis, null, language, 24)).toEqual({ kind: 'partial', coveredTo: 5, total: 24 })
        const saved = renderPlotOutlineRange(lang.ai(6), { from: 6, to: 6 }, lang.source(synopsis))
        expect(saved).toBe(lang.doc(lang.ai(1, 2, 3), lang.author(4), chapter5, lang.ai(6), lang.note(6)))
        let full = saved
        for (let next = plotOutlineNextChapter(lang.source(full)); next > 1; next = plotOutlineNextChapter(lang.source(full)))
          full = renderPlotOutlineRange(lang.ai(next), { from: next, to: next }, lang.source(full))
        expect(full).toContain(chapter5)
        expect(outlineProgress(full, null, language, 24)).toEqual({ kind: 'complete' })
      }
    })

    it('说明在第 3 章后、第 5 章末尾逐字抄了第 2 章的说明（#1157）：从第 6 章续写，抄录原样留在第 5 章', () => {
      const chapter5 = `${zh.author(5)}\n\n${zh.note(2)}`
      const synopsis = zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4), chapter5)
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(6)
      expect(renderPlotOutlineRange(zh.ai(6), { from: 6, to: 6 }, zh.source(synopsis))).toBe(zh.doc(zh.ai(1, 2, 3), zh.author(4), chapter5, zh.ai(6), zh.note(6)))
    })

    it('说明在手写章之前时用引用了说明字样的正文重写第 4 章（#1157）：只替换第 4 章，仍从第 6 章续写', () => {
      const rewritten = renderPlotOutlineRange(quoting(4), { from: 4, to: 4 }, zh.source(zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5))))
      expect(rewritten).toBe(zh.doc(zh.ai(1, 2, 3), zh.note(3), quoting(4), zh.author(5)))
      expect(plotOutlineNextChapter(zh.source(rewritten))).toBe(6)
    })

    it('续写后的大纲能通过作者保存校验，下一批从第 9 章起', () => {
      const source = zh.expected(zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4, 5)))
      const range = { from: 6, to: 8 }
      const saved = renderPlotOutlineRange(zh.ai(6, 7, 8), range, source)
      expect(validPlotOutlineAuthorPrefix(saved, { range, sourceExpected: source, confirmedPrefix: plotOutlineConfirmedPrefix(source, range) }, range)).toBe(true)
      expect(plotOutlineNextChapter(zh.source(saved))).toBe(9)
    })

    it('说明留在末尾时照提示重写第 3 章：重写后仍能从第 6 章续写，不再循环要求重写', () => {
      const rewritten = renderPlotOutlineRange(zh.ai(3), { from: 3, to: 3 }, zh.source(zh.doc(zh.ai(1, 2, 3), zh.author(4, 5), zh.note(3))))
      expect(rewritten).toBe(zh.doc(zh.ai(1, 2, 3), zh.author(4, 5), zh.note(3)))
      expect(plotOutlineNextChapter(zh.source(rewritten))).toBe(6)
    })

    it.each([
      ['手写章带未闭合代码块', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4), fenced(5))],
      ['手写章只有标题没有正文', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4), '## 第5章：作者5')],
      ['手写章标题不是二级标题', zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(4), '### 第5章：作者5\n作者写的第5章。')],
      ['说明和手写章之间夹了一段正文', zh.doc(zh.ai(1, 2, 3), zh.note(3), '作者补的一段。', zh.author(4, 5))],
      ['说明被改过', zh.doc(zh.ai(1, 2, 3), '> 本大纲已覆盖至第 3 章（全书 24 章）。', zh.author(4, 5))],
      ['说明的全书章数与设置不同', zh.doc(zh.ai(1, 2, 3), zh.note(3).replace('全书 24 章', '全书 30 章'), zh.author(4, 5))],
    ])('追加的%s：按 master 拒绝；删掉以「>」开头的说明行、从最后一章起生成后能接着写', (_, synopsis) => {
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(1)
      expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'unresumable' })
      const last = plotOutlineLastChapter(synopsis)!
      expect(plotOutlineRangeEffect(zh.source(synopsis), { from: last + 1, to: last + 1 }).kind).toBe('invalid')
      const cleaned = zh.source(synopsis.split('\n').filter(line => !line.startsWith('>')).join('\n'))
      if (last >= 24) return
      const resumed = renderPlotOutlineRange(zh.ai(last, last + 1), { from: last, to: last + 1 }, cleaned)
      expect(outlineProgress(resumed, null, 'zh-CN', 24)).toEqual({ kind: 'partial', coveredTo: last + 1, total: 24 })
    })

    it('手写到超出全书章数：不能续写，进度显示已完成', () => {
      const synopsis = zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(...Array.from({ length: 22 }, (_, index) => index + 4)))
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(1)
      expect(outlineProgress(synopsis, null, 'zh-CN', 24)).toEqual({ kind: 'complete' })
    })

    it('追加的章号断开（缺第 4 章）：按 master 拒绝；删掉说明行、补上第 4 章，再从最后一章起生成后能接着写', () => {
      const synopsis = zh.doc(zh.ai(1, 2, 3), zh.note(3), zh.author(5))
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(1)
      const cleaned = zh.source(synopsis.split('\n').filter(line => !line.startsWith('>')).join('\n'))
      expect(plotOutlineRangeEffect(cleaned, { from: 5, to: 6 }).kind).toBe('invalid')
      const filled = zh.source(renderPlotOutlineRange(zh.ai(4), { from: 4, to: 4 }, cleaned))
      const resumed = renderPlotOutlineRange(zh.ai(5, 6), { from: 5, to: 6 }, filled)
      expect(outlineProgress(resumed, null, 'zh-CN', 24)).toEqual({ kind: 'partial', coveredTo: 6, total: 24 })
    })

    it.each([
      ['说明之前已有第 4 章、说明之后又手写一遍第 4 章', zh.doc(zh.ai(1, 2, 3, 4), zh.note(3), zh.author(4))],
      ['说明之前已有第 4–5 章、说明之后又手写第 4 章', zh.doc(zh.ai(1, 2, 3, 4, 5), zh.note(3), zh.author(4))],
    ])('%s：按 master 拒绝，续写不会丢掉说明之前的那一章', (_, synopsis) => {
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(1)
      const last = plotOutlineLastChapter(synopsis)!
      expect(plotOutlineRangeEffect(zh.source(synopsis), { from: last + 1, to: last + 1 }).kind).toBe('invalid')
      expect(() => renderPlotOutlineRange(zh.ai(last + 1), { from: last + 1, to: last + 1 }, zh.source(synopsis))).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    })

    it('说明之前已有第 4 章、说明之后又手写第 4 章时改写第 1 章：按 master 拒绝，不会丢掉说明之前的第 4 章', () => {
      const synopsis = zh.doc(zh.ai(1, 2, 3, 4), zh.note(3), zh.author(4))
      expect(plotOutlineRangeEffect(zh.source(synopsis), { from: 1, to: 1 }).kind).toBe('invalid')
      expect(() => renderPlotOutlineRange(zh.ai(1), { from: 1, to: 1 }, zh.source(synopsis))).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    })

    it('说明之前的 AI 章里有未闭合代码块：与 master 对同一份分批大纲的判定一致，续写后手写章与代码块逐字保留', () => {
      const ai3 = '## 第3章：AI3\nAI写的第3章。\n```\n信件原文'
      expect(plotOutlineNextChapter(zh.source(zh.doc(zh.ai(1, 2), ai3, zh.note(3))))).toBe(4)
      const synopsis = zh.doc(zh.ai(1, 2), ai3, zh.note(3), zh.author(4, 5))
      expect(plotOutlineNextChapter(zh.source(synopsis))).toBe(6)
      expect(renderPlotOutlineRange(zh.ai(6), { from: 6, to: 6 }, zh.source(synopsis))).toBe(zh.doc(zh.ai(1, 2), ai3, zh.author(4, 5), zh.ai(6), zh.note(6)))
    })
  })
})
