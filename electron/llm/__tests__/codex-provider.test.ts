import { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { codexExecutable, CodexProvider } from '../codex-provider'
import { LLMFactory } from '../llm-factory'

const model: ModelProfile = { id: 'mock', name: '虚构', provider: 'codex', protocol: 'codex',
  modelName: 'fiction', apiKey: '', baseUrl: '', purposes: ['generation'], codexEffort: 'medium', maxTokens: 8192, temperature: 1 }
const opts = { temperature: undefined, maxTokens: 8192 }
const messages = [{ role: 'user', content: '虚构故事' }]

// An actual subprocess, with no Codex binary, network or credentials.
const fake = String.raw`
const mode = process.argv[1]
const send = obj => console.log(JSON.stringify(obj))
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line)
  const reply = result => send({id,result})
  const event = (method, params) => send({method,params:{threadId:'t',turnId:'a',...params}})
  switch(method) {
    case 'initialize': return reply({})
    case 'initialized': return
    case 'account/read': return reply({account:{type:mode === 'api'?'apiKey':'chatgpt'}})
    case 'model/list': return reply({data:[{model:'fiction',defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]})
    case 'thread/start':
      if (mode !== 'empty' && (params.config['mcp_servers.notes.enabled'] !== false ||
          params.config['mcp_servers.test-2.enabled'] !== false)) process.exit(6)
      if (!params.ephemeral || params.sandbox !== 'read-only' || mode === 'status') process.exit(2)
      return reply({thread:{id:'t'},model:'fiction',modelProvider:'openai',sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never'})
    case 'mcpServerStatus/list': {
      if (mode === 'empty') return reply({data:[]})
      if (!params.threadId) return reply({data:[{name:'notes'},{name:mode === 'unsafeName'?'bad.key':'test-2'}]})
      const server = {runtimeStatus:'disabled',tools:{},resources:[],resourceTemplates:[]}
      if (mode === 'tools') server.tools = {sample:{}}
      if (mode === 'active') server.runtimeStatus = 'connected'
      if (mode === 'unknown') server.runtimeStatus = null
      if (mode === 'resource') server.resources.push({})
      return reply({data:[server,server],nextCursor:mode === 'paged'?'more':null})
    }
    case 'turn/start':
      if (params.effort !== 'medium' || !params.input[0].text.includes('虚构故事')) process.exit(3)
      if (mode === 'exit') process.exit(4)
      if (mode === 'malformed') return console.log('not JSON')
      if (mode === 'approval') return send({method:'item/commandExecution/requestApproval',id:123,params:{}})
      if (mode === 'limit') return send({id,error:{message:'usageLimitExceeded'}})
      reply({turn:{id:'a'}})
      console.error('日志')
      event('item/started',{item:{type:'agentMessage',phase:'commentary',id:'note'}})
      event('item/agentMessage/delta',{itemId:'note',delta:'过程'})
      const item = {id:'body',type:'agentMessage',phase:'final_answer'}
      event('item/started',{item})
      const parts = mode === 'json'?['{"a":','1}']:['雨夜','来信。']
      for (const delta of parts) event('item/agentMessage/delta',{itemId:'body',delta})
      if (mode === 'hang') return
      if (mode !== 'missing') event('item/completed',{item:{...item,text:parts.join('')}})
      event('turn/completed',{turn:{id:'a',status:'completed'}})
      return
    default: process.exit(5)
  }
})
`
function provider(mode: string) {
  return new CodexProvider(() => spawn(process.execPath, ['-e', fake, mode], { detached: true, env: { APP_ROOT: '', VITE_PUBLIC: '' } }), mode === 'hang' ? 600 : 4000)
}

describe('Codex stdio', () => {
  it('prefers the desktop CLI on macOS and preserves PATH discovery elsewhere', () => {
    expect(codexExecutable('darwin', () => true)).toBe('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
    expect(codexExecutable('darwin', () => false)).toBe('codex')
    expect(codexExecutable('linux', () => true)).toBe('codex')
  })
  it('routes only matching profiles', () => {
    expect(LLMFactory.getProvider(model)).toBeInstanceOf(CodexProvider)
    expect(() => LLMFactory.getProvider({ ...model, protocol: 'openai' })).toThrow('CODEX_BLOCKED')
  })
  it('reports a missing executable and never starts an already cancelled request', async () => {
    const launch = vi.fn(() => spawn('/nonexistent/pagekin-codex-mock', [], { detached: true }))
    const cli = new CodexProvider(launch)
    expect(await cli.generate(model, messages, { ...opts, signal: AbortSignal.abort() })).toMatchObject({ finishReason: 'cancelled' })
    expect(launch).not.toHaveBeenCalled()
    expect(await cli.generate(model, messages, opts)).toMatchObject({ error: 'CODEX_UNAVAILABLE' })
  })
  it('checks status without a turn', async () => {
    expect(await provider('status').status()).toMatchObject({ installed: true, chatgpt: true, models: [{ name: 'fiction' }] })
  })
  it('accepts a CLI with no MCP registrations', async () => {
    expect(await provider('empty').generate(model, messages, opts)).toMatchObject({ success: true })
  })
  it.each(['active', 'unknown', 'resource', 'unsafeName', 'paged'])('blocks unsafe MCP state %s', async mode => {
    expect(await provider(mode).generate(model, messages, opts)).toMatchObject({ success: false, error: 'CODEX_TOOLS' })
  })
  it('accepts complete text and validates JSON', async () => {
    expect(await provider('ok').generate(model, messages, opts)).toMatchObject({ success: true, content: '雨夜来信。' })
    const json = { ...opts, responseFormat: { type: 'json_object' } }
    expect(await provider('json').generate(model, messages, json)).toMatchObject({ success: true, content: '{"a":1}' })
    expect(await provider('ok').generate(model, messages, json)).toMatchObject({ success: false, content: '' })
  })
  it.each([['api','CODEX_LOGIN'],['tools','CODEX_TOOLS'],['limit','CODEX_LIMIT'],['hang','CODEX_TIMEOUT'],
    ['approval','CODEX_TOOLS'],['malformed','CODEX_INCOMPLETE'],['exit','CODEX_INCOMPLETE'],['missing','CODEX_INCOMPLETE']])('fails closed on %s', async (mode, error) => {
    expect(await provider(mode).generate(model, messages, opts)).toMatchObject({ success: false, content: '', error })
  })
  it.each([true,false])('streams only answer deltas, cancel=%s', async cancel => {
    const controller = new AbortController()
    const chunks: string[] = []
    const onDone = vi.fn(), onError = vi.fn()
    await provider('ok').generateStream(model, messages, { ...opts, signal: controller.signal, onDone, onError,
      onChunk(chunk) { chunks.push(chunk); if (cancel) controller.abort() } })
    expect(chunks).toEqual(cancel ? ['雨夜'] : ['雨夜','来信。'])
    expect(onError).not.toHaveBeenCalled()
    if (cancel) expect(onDone).not.toHaveBeenCalled()
    else expect(onDone).toHaveBeenCalledWith('雨夜来信。', undefined, 'stop')
  })
})

vi.mock('../../database', () => ({ getProjectDb: vi.fn() }))

it('edits and reopens a fictional generated draft using the Pagekin repository', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { getProjectDb } = await import('../../database')
  const { DraftRepository } = await import('../../repositories/draft-repository')
  const { initializeLegacyBaselineSchema } = await import('../../migrations/baseline-schema')
  const { createLiveRowViews } = await import('../../../test/helpers/live-row-views')
  const db = new Database(':memory:')
  initializeLegacyBaselineSchema(db)
  createLiveRowViews(db)
  vi.mocked(getProjectDb).mockReturnValue(db)
  const { content } = await provider('ok').generate(model, messages, opts)
  const id = DraftRepository.create({ chapterNumber: 1, content, wordCount: 4, source: 'write' })
  DraftRepository.updateContent(id, content + '桥上无人。', 8)
  const saved = db.serialize()
  db.close()
  const reopened = new Database(saved)
  vi.mocked(getProjectDb).mockReturnValue(reopened)
  expect(DraftRepository.getFull(id)?.content).toBe('雨夜来信。桥上无人。')
  reopened.close()
})
