import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'

export const FAKE_MODEL = Object.freeze({ id: 'redesign-drive-fixture', name: '驱动夹具模型', provider: 'openai', protocol: 'openai',
  modelName: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1', apiKey: 'redesign-drive-offline-key',
  maxTokens: 4096, temperature: 0.7, purposes: ['generation'] })

export const FIXTURE_ENDPOINT_MODELS = Object.freeze(['gpt-5.5-mini', 'gpt-4.1', 'gateway/novel-writer-pro', 'text-embedding-3-small',
  'gateway/very-long-model-identifier-for-layout-checks-2026-10-24-preview', ...Array.from({ length: 12 }, (_, index) => `gateway/model-${String(index + 1).padStart(2, '0')}`)])

export const FIXTURE_ENDPOINT_CONTEXT_WINDOW = Object.freeze(['gateway/novel-writer-pro', 128_000])

export const FIXTURE_PROSE = '林岚沿着旧港的石阶往下走，潮水刚退，青石上还留着一层薄薄的盐霜。她把父亲留下的地图摊在膝头，对照远处灯塔的位置，一格一格数过去。守塔人站在塔下朝她招手，说昨夜的钟声比往常早了一刻。'
const FIXTURE_REVISED = `${FIXTURE_PROSE}林岚把这句话记进日志，又核对了一遍潮位表。`
const REVIEW = JSON.stringify({ summary: '时间线需要核对。', items: [
  { category: '连续性', severity: 'warning', description: '核对钟声提前一刻与潮位的关系。', quote: '昨夜的钟声比往常早了一刻' },
], goalReviews: [] })

function characterExtraction(prompt, cards) {
  const sourceIds = [...prompt.matchAll(/【资料 ([^｜】]+)｜/gu)].map(match => match[1])
  return JSON.stringify({ results: sourceIds.map(sourceId => ({ sourceId, characterCards: [
    { name: '守塔人', role: 'supporting', background: '灯塔看守，记得每一次钟声。' },
    { name: '林岚', role: 'protagonist', background: '旧港潮汐记录的测绘师。' },
  ].slice(0, cards) })) })
}

export const FIXTURE_CONFIG = Object.freeze({
  genre: '悬疑', targetAudience: '全龄', subGenre: '海港悬疑',
  coreOutline: '测绘师在停用的灯塔里追查一条沉船。',
  worldSetting: '旧港以潮汐计时，港务局的档案按潮期装订。',
  goldenFinger: '林岚能从潮位刻痕里读出年份。',
  protagonistProfile: '林岚，测绘师，冷静而执拗，相信一切都能量出来。',
  globalGuidance: ['对白克制，不替人物解释动机。', '每章至少写到一次潮水或灯光。', '线索先于解释出现。', '不使用倒叙开篇。'].join('\n'),
  writingStyle: '短句为主，多用潮汐与灯光的意象，叙述距离贴近林岚。',
  plotStructure: 'three_act', narrativePOV: 'third_limited',
})

export const outlineChapter = number => `## 第${number}章：灯下第${number}夜
林岚在第${number}夜核对雾钟与潮位，找到一条新的线索，并决定下一步去问守塔人。她把这一夜的发现记进父亲的地图边上。`

export function fixturePlotTree(facts) {
  const finals = new Set(facts.finalizedChapters.map(chapter => chapter.chapterNumber))
  const planned = facts.blueprints.filter(blueprint => !finals.has(blueprint.chapterNumber))
  const plan = blueprint => ({ status: 'planned', chapterNumber: blueprint.chapterNumber, summary: blueprint.title,
    sources: [{ type: 'blueprint', chapterNumber: blueprint.chapterNumber }] })
  const main = [
    ...facts.finalizedChapters.map(chapter => ({ status: 'occurred', chapterNumber: chapter.chapterNumber, summary: chapter.title,
      sources: [{ type: 'finalized-chapter', draftId: chapter.draftId, chapterNumber: chapter.chapterNumber }] })),
    ...planned.filter((_, index) => index % 2 === 0).map(plan),
  ].sort((left, right) => left.chapterNumber - right.chapterNumber)
  const side = planned.filter((_, index) => index % 2 === 1).map(plan)
  const span = events => ({ startChapter: Math.min(...events.map(event => event.chapterNumber)), endChapter: Math.max(...events.map(event => event.chapterNumber)) })
  return { tracks: [
    { id: 'main', title: '雾钟与沉船', role: 'main', ...span([...main, ...side]), summary: '林岚追查钟声提前的原因。', events: main },
    ...(side.length > 0 ? [{ id: 'side', title: '父亲的地图', role: 'subplot', parentTrackId: 'main', ...span(side), summary: '父亲留下的地图指向北堤外。', events: side }] : []),
  ] }
}

const IMPORT_CARD = { gender: '未知', age: '30', appearance: '风衣', personality: '谨慎', background: '旧港居民', abilities: '观察',
  motivation: '查明灯塔的秘密', relationships: [], arc: '从旁观到行动', notes: '导入推演',
  currentState: { location: '旧港', powerLevel: '普通', physicalState: '正常', mentalState: '警觉', keyItems: '地图', recentEvents: '找到旧信', updatedAtChapter: 0 } }

function importReply(prompt) {
  if (prompt.includes('【不可变导入推演 JSON 合同】')) {
    return { kind: 'import-global', content: JSON.stringify({
      novelConfig: { genre: '悬疑', subGenre: '海港', targetAudience: '成年读者', plotStructure: 'three_act', narrativePOV: 'third_limited',
        coreOutline: '林岚追查灯塔与沉船的旧事', worldSetting: '雾中的旧港', goldenFinger: '无', protagonistProfile: '旧港测绘师', globalGuidance: '克制叙事' },
      architectureFiles: { premise: '灯塔里藏着沉船的真相', worldbuilding: '潮汐与雾钟主宰旧港', synopsis: '林岚一章章揭开沉船旧事' },
      characterCards: [['林岚', 'protagonist'], ['周叔', 'supporting'], ['沈舟', 'antagonist']].map(([name, role]) => ({ name, role, ...IMPORT_CARD })),
    }) }
  }
  const batch = /本批必须且只能完整返回以下 chapterNumber：([\d、]+)。/u.exec(prompt)
  if (batch) {
    return { kind: 'import-blueprints', content: JSON.stringify({ blueprints: batch[1].split('、').map(Number).map(chapterNumber => ({
      chapterNumber, title: `第${chapterNumber}章`, role: '发展', purpose: '推进灯塔线索', keyEvents: '林岚沿着潮汐表继续追查沉船的来历',
      characters: ['林岚'], relationships: [], suspenseHook: '雾钟又在深夜响起' })) }) }
  }
  return null
}

function directoryReply(prompt, newcomerChapter) {
  const range = /为接下来的 第(\d+)章到第(\d+)章/u.exec(prompt)
  if (!range) return null
  const [from, to] = [Number(range[1]), Number(range[2])]
  return { kind: 'directory-blueprints', content: JSON.stringify({ blueprints: Array.from({ length: to - from + 1 }, (_, index) => from + index).map(chapterNumber => ({
    chapterNumber, title: `雾港第${chapterNumber}夜`, role: '发展', purpose: '推进灯塔线索', keyEvents: '林岚沿着潮汐表继续追查沉船的来历',
    ...(chapterNumber === newcomerChapter
      ? { characters: ['林岚', '雾灯人'], newCharacterCandidates: [{ name: '雾灯人', role: 'supporting' }], relationships: [{ from: '雾灯人', to: '林岚', relation: '暗中守护' }] }
      : { characters: ['林岚'], relationships: [] }),
    suspenseHook: '雾钟又在深夜响起' })) }) }
}

function responseFor(prompt, { extraction, plotTree, review, characterState, importInference, directoryBlueprints }) {
  const imported = importInference ? importReply(prompt) : null
  if (imported) return imported
  const directory = directoryBlueprints ? directoryReply(prompt, directoryBlueprints) : null
  if (directory) return directory
  if (prompt.includes('不可变小说配置 JSON 合同') || prompt.includes('Immutable novel-configuration JSON contract')) {
    return { kind: 'config', content: JSON.stringify(FIXTURE_CONFIG) }
  }
  if (typeof review === 'function') {
    const custom = review(prompt)
    if (custom !== null && custom !== undefined && typeof custom !== 'string') throw new Error('replyReview 的函数只能返回文本或空值')
    if (custom) return { kind: 'review', content: custom }
  }
  const outline = prompt.match(/本次只写第 (\d+) 章/)
  if (outline) return { kind: 'outline-chapter', content: outlineChapter(Number(outline[1])) }
  if (prompt.includes('【已确认纳入本次修稿的审稿项】')) return { kind: 'revision', content: FIXTURE_REVISED }
  if (prompt.includes('goalReviews')) return { kind: 'review', content: typeof review === 'string' ? review : REVIEW }
  if (prompt.includes('{"updates"')) return { kind: 'character-state', content: characterState?.(prompt) ?? '{"updates":[]}' }
  if (extraction && prompt.includes('【资料 ')) return { kind: 'character-extraction', content: characterExtraction(prompt, extraction) }
  if (plotTree && prompt.includes('小说剧情结构编辑')) return { kind: 'plot-tree', content: JSON.stringify(fixturePlotTree(JSON.parse(prompt.split('\n').find(line => line.startsWith('{"synopsis"'))))) }
  if (prompt.includes('只写短细纲')) return { kind: 'outline', content: FIXTURE_PROSE }
  return { kind: 'prose', content: FIXTURE_PROSE }
}

export function streamingProse(chunks, chunkChars) {
  const filler = '林岚沿着旧港的石阶往下走潮水刚退青石上还留着一层薄薄的盐霜她把父亲留下的地图摊在膝头对照远处灯塔的位置一格一格数过去'
  return Array.from({ length: chunks }, (_, index) => {
    const head = `第${index + 1}句`
    return `${head}${filler.repeat(2).slice(0, chunkChars - head.length - 1)}。`
  })
}

export async function startFakeModel(diagnostics) {
  const requests = []
  const chats = []
  let held = null
  let holdEmbeddings = false
  let waiting = 0
  let stream = null
  let extraction = 0
  let brokenCharacterState = false
  let droppedCharacterStates = 0
  let plotTree = false
  let failedProse = false
  let review = null
  let cutAtLength = null
  let characterState = null
  let keylessEmbeddings = false
  let failedRerank = false
  let importInference = false
  let directoryBlueprints = false
  let contextLengthRejection = null
  let contextLengthRejectionsLeft = Infinity
  const embeddingAuthorizations = []
  const streamLog = []
  const gate = {
    hold: ({ embeddings = false } = {}) => { held ??= Promise.withResolvers(); holdEmbeddings = embeddings },
    release: () => { held?.resolve(); held = null; holdEmbeddings = false },
    get waiting() { return waiting },
  }
  const pass = async () => {
    if (!held) return
    waiting++
    try { await held.promise } finally { waiting-- }
  }
  const streamProse = plan => { stream = plan; streamLog.length = 0 }
  const replyCharacterCards = (cards = 2) => {
    if (cards !== 1 && cards !== 2) throw new Error(`replyCharacterCards: cards 只能是 1 或 2，收到 ${cards}`)
    extraction = cards
  }
  const breakCharacterState = (broken = true) => { brokenCharacterState = broken }
  const dropCharacterState = (times = 1) => { droppedCharacterStates = times }
  const replyPlotTree = () => { plotTree = true }
  const failProse = (failed = true) => { failedProse = failed }
  const replyReview = content => { review = content }
  const stopAtLength = predicate => { cutAtLength = predicate }
  const replyCharacterState = build => { characterState = build }
  const acceptKeylessEmbeddings = (accepted = true) => { keylessEmbeddings = accepted }
  const failRerank = (failed = true) => { failedRerank = failed }
  const replyImport = () => { importInference = true }
  const replyDirectoryBlueprints = (on = true) => { directoryBlueprints = on }
  const rejectContextLength = (rejected = true, { sample: sampleName = 'deepseek', times = Infinity } = {}) => {
    if (!rejected) { contextLengthRejection = null; return }
    contextLengthRejectionsLeft = times
    const sample = new URL('../../electron/llm/__tests__/provider-context-length-samples.json', import.meta.url)
    try { contextLengthRejection = JSON.parse(readFileSync(sample, 'utf8'))[sampleName] }
    catch (error) { throw new Error(`rejectContextLength: 读不出错误体样本 ${fileURLToPath(sample)}`, { cause: error }) }
    if (!contextLengthRejection) throw new Error(`rejectContextLength: 样本缺少 ${sampleName} 错误体`)
  }
  let handledByScenario = null
  const setScenarioRequestHandler = handler => { handledByScenario = handler }
  const record = (kind, detail) => {
    requests.push(kind)
    diagnostics.push(`[fake-model] ${kind} <- ${detail}`)
  }
  const server = createServer(async (request, response) => {
    if (handledByScenario?.(request, response)) return
    if (request.method === 'GET' && request.url === '/v1/models' && request.headers.authorization === `Bearer ${FAKE_MODEL.apiKey}`) {
      record('models', 'GET /v1/models')
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: FIXTURE_ENDPOINT_MODELS.map(id => ({ id, ...(id === FIXTURE_ENDPOINT_CONTEXT_WINDOW[0] ? { context_window: FIXTURE_ENDPOINT_CONTEXT_WINDOW[1] } : {}) })) }))
      return
    }
    if (request.method === 'POST' && request.url.endsWith('/v1/messages')) {
      if (request.headers['x-api-key'] !== FAKE_MODEL.apiKey) { response.writeHead(401).end(); return }
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
      await pass()
      const prompt = [body.system ?? '', ...(body.messages ?? []).map(message => message.content)].join('\n')
      const { kind, content } = responseFor(prompt, { extraction, plotTree, review, characterState, importInference, directoryBlueprints })
      chats.push({ kind, model: body.model, messages: body.messages, protocol: 'anthropic',
        anthropicVersion: request.headers['anthropic-version'] ?? null, system: body.system ?? null, maxTokens: body.max_tokens, stream: body.stream === true })
      record(kind, `anthropic ${prompt.slice(0, 100).replace(/\s+/g, ' ')}`)
      const usage = { input_tokens: 400, output_tokens: 200 }
      if (body.stream !== true) {
        response.writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ content: [{ type: 'text', text: content }], stop_reason: 'end_turn', usage }))
        return
      }
      const event = (type, payload = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
      const half = Math.ceil(content.length / 2)
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(event('message_start', { message: { usage: { input_tokens: usage.input_tokens, output_tokens: 1 } } }))
      for (const text of [content.slice(0, half), content.slice(half)].filter(Boolean)) {
        response.write(event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }))
      }
      response.write(event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: usage.output_tokens } }))
      response.end(event('message_stop'))
      return
    }
    const keyless = keylessEmbeddings && request.url === '/v1/embeddings' && !(request.headers.authorization ?? '').replace(/^Bearer\s*/u, '')
    if (request.method !== 'POST' || (request.headers.authorization !== `Bearer ${FAKE_MODEL.apiKey}` && !keyless)) {
      response.writeHead(403).end(); return
    }
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
    if (request.url === '/v1/embeddings') {
      if (holdEmbeddings) await pass()
      const input = Array.isArray(body.input) ? body.input : [body.input]
      embeddingAuthorizations.push(request.headers.authorization ?? null)
      record('embedding', `${input.length} 条${keyless ? '（无 Key）' : ''}`)
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })) }))
      return
    }
    if (request.url === '/v1/rerank') {
      record('rerank', `${body.documents?.length ?? 0} 段${failedRerank ? '（回错误）' : ''}`)
      if (failedRerank) { response.writeHead(500).end(); return }
      const results = Array.from({ length: Math.min(body.top_n, body.documents.length) }, (_, rank) => ({ index: rank, relevance_score: 1 - rank / 100 }))
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ results }))
      return
    }
    if (request.url === '/v1/responses') {
      await pass()
      const prompt = [body.instructions ?? '', ...(body.input ?? []).map(message => message.content)].join('\n')
      const { kind, content } = responseFor(prompt, { extraction, plotTree, review, characterState, importInference, directoryBlueprints })
      chats.push({ kind, model: body.model, messages: body.input, protocol: 'openai-responses', instructions: body.instructions ?? null,
        store: body.store, maxTokens: body.max_output_tokens, stream: body.stream === true })
      record(kind, `responses ${prompt.slice(0, 100).replace(/\s+/g, ' ')}`)
      const usage = { input_tokens: 400, output_tokens: 200, total_tokens: 600, output_tokens_details: { reasoning_tokens: 0 } }
      const message = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content, annotations: [] }] }
      if (body.stream !== true) {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'completed', output: [message], usage }))
        return
      }
      const event = (type, payload = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
      const half = Math.ceil(content.length / 2)
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(event('response.created', { response: { status: 'in_progress' } }))
      for (const delta of [content.slice(0, half), content.slice(half)].filter(Boolean)) {
        response.write(event('response.output_text.delta', { delta }))
      }
      response.end(event('response.completed', { response: { status: 'completed', output: [message], usage } }))
      return
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return }
    await pass()
    if (contextLengthRejection && contextLengthRejectionsLeft-- > 0) {
      record('context-length', `${Buffer.byteLength(JSON.stringify(body.messages ?? []))} 字节`)
      response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(contextLengthRejection))
      return
    }
    const prompt = (body.messages ?? []).map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
    const reply = responseFor(prompt, { extraction, plotTree, review, characterState, importInference, directoryBlueprints })
    const { kind } = reply
    const content = kind === 'character-state' && brokenCharacterState ? '角色状态暂时无法整理。' : reply.content
    chats.push({ kind, model: body.model, messages: body.messages, maxTokens: body.max_tokens ?? body.max_completion_tokens })
    record(kind, prompt.slice(0, 120).replace(/\s+/g, ' '))
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (kind === 'character-state' && droppedCharacterStates > 0) {
      droppedCharacterStates--
      response.flushHeaders()
      response.destroy()
      return
    }
    const finish = kind === 'prose' && failedProse ? 'content_filter' : cutAtLength?.(prompt) ? 'length' : 'stop'
    if (kind === 'prose' && stream) {
      for (const [index, chunk] of stream.chunks.entries()) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk }, finish_reason: null }] })}\n\n`)
        streamLog.push({ at: Date.now(), count: index + 1 })
        await new Promise(resolve => setTimeout(resolve, stream.intervalMs))
      }
      response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`)
    } else {
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`)
    }
    response.write('data: {"choices":[],"usage":{"prompt_tokens":400,"completion_tokens":200,"total_tokens":600}}\n\n')
    response.end('data: [DONE]\n\n')
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  server.unref()
  return { port: server.address().port, setScenarioRequestHandler, requests, chats, gate, streamProse, streamLog, replyCharacterCards, breakCharacterState, dropCharacterState, replyPlotTree, failProse, replyReview, stopAtLength, replyCharacterState, acceptKeylessEmbeddings, failRerank, replyImport, replyDirectoryBlueprints, rejectContextLength, embeddingAuthorizations,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
