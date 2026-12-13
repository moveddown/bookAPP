import { ignoreFailure } from '../../src/shared/ignore-failure'
import { InBandReasoningStream, ILLMProvider, LLMGenerateOptions, LLMResponse, LLMStreamOptions } from './provider.interface'
import type { LLMFinishReason, ModelProfile, TokenUsage } from '../../src/shared/ipc-channels'
import { VisibleStreamFilter } from './visible-stream'
import { StreamTransportDiagnostics } from './transport-diagnostics'
import { providerFailureCode } from './provider-context-length'
import { readProviderJson, requestFailed } from './provider-http-failure'
import { MAX_STREAM_EVENT_CHARS } from './anthropic-provider'
import { responsesApiRoot, responsesApiUrl } from '../../src/shared/model-protocols'
import { modelFetch } from './model-fetch'

const temperatureRejectedBy = new Set<string>()

export function resolveOpenAIResponsesUrl(baseUrl: string): string {
  return responsesApiUrl(baseUrl, 'responses').toString()
}

export function embeddingBaseUrlFor(protocol: unknown, baseUrl: string): string {
  if (protocol !== 'openai-responses') return baseUrl
  try {
    return responsesApiRoot(baseUrl).toString().replace(/\/$/u, '')
  } catch {
    return baseUrl
  }
}

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const tokenCount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

interface ResponsesUsage {
  usage: TokenUsage
  reasoningTokens: number | null
}

function readUsage(raw: unknown): ResponsesUsage | undefined {
  if (!isRecord(raw)) return undefined
  const promptTokens = tokenCount(raw.input_tokens)
  const completionTokens = tokenCount(raw.output_tokens)
  const totalTokens = tokenCount(raw.total_tokens)
    ?? (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null)
  const details = raw.output_tokens_details
  return {
    usage: { promptTokens, completionTokens, totalTokens },
    reasoningTokens: isRecord(details) ? tokenCount(details.reasoning_tokens) : null,
  }
}

function completeUsage(usage: ResponsesUsage | undefined): TokenUsage | undefined {
  if (!usage) return undefined
  const { promptTokens, completionTokens, totalTokens } = usage.usage
  return promptTokens !== null && completionTokens !== null && totalTokens !== null ? usage.usage : undefined
}

function messageParts(response: JsonRecord): JsonRecord[] {
  const output = Array.isArray(response.output) ? response.output : []
  return output
    .filter((item): item is JsonRecord => isRecord(item) && item.type === 'message' && Array.isArray(item.content))
    .flatMap(item => (item.content as unknown[]).filter(isRecord))
}

function outputText(response: JsonRecord): string {
  return messageParts(response)
    .filter(part => part.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('')
}

function finishReasonOf(response: JsonRecord, status: unknown, sawRefusal: boolean): LLMFinishReason {
  if (status === 'incomplete') {
    const reason = isRecord(response.incomplete_details) ? response.incomplete_details.reason : undefined
    if (reason === 'max_output_tokens') return 'length'
    if (reason === 'content_filter') return 'content_filter'
    return 'unknown'
  }
  if (status === 'failed') return 'error'
  if (status === 'cancelled') return 'cancelled'
  if (status !== 'completed') return 'unknown'
  return sawRefusal || messageParts(response).some(part => part.type === 'refusal') ? 'content_filter' : 'stop'
}

function toResponsesInput(messages: Array<{ role: string; content: string }>): {
  instructions: string | undefined
  input: Array<{ role: 'user' | 'assistant'; content: string }>
} {
  const instructions: string[] = []
  const input: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const message of messages) {
    const content = message.content ?? ''
    if (message.role === 'system') {
      if (content.trim()) instructions.push(content)
      continue
    }
    input.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content })
  }
  return { instructions: instructions.length ? instructions.join('\n\n') : undefined, input }
}

function rejectsTemperature(responseBody: string): boolean {
  try {
    const error = JSON.parse(responseBody)?.error
    return isRecord(error) && error.param === 'temperature' && error.code === 'unsupported_parameter'
  } catch {
    return false
  }
}

export class OpenAIResponsesProvider implements ILLMProvider {
  private stripThinking(content: string): string {
    return content
      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
      .replace(/^[\s\S]*?<\/think>\s*/i, '')
      .replace(/<\/?think>/gi, '')
      .trim()
  }

  private buildRequestBody(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMGenerateOptions,
    stream: boolean,
    sendTemperature: boolean,
  ): JsonRecord {
    const { instructions, input } = toResponsesInput(messages)
    const body: JsonRecord = {
      model: model.modelName,
      input,
      max_output_tokens: opts.maxTokens ?? model.maxTokens,
      store: false,
      stream,
    }
    if (instructions !== undefined) body.instructions = instructions
    if (sendTemperature && opts.temperature !== undefined) body.temperature = opts.temperature
    if (opts.reasoning?.adapter === 'openai-reasoning-effort') body.reasoning = { effort: opts.reasoning.reasoningEffort }
    if (opts.responseFormat) body.text = { format: opts.responseFormat }
    return body
  }

  private async postResponses(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMGenerateOptions,
    stream: boolean,
  ): Promise<Response> {
    const url = resolveOpenAIResponsesUrl(model.baseUrl)
    const endpointModel = `${url} ${model.modelName} ${opts.reasoning?.adapter === 'openai-reasoning-effort' ? opts.reasoning.reasoningEffort : ''}`
    const post = (sendTemperature: boolean) => modelFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${model.apiKey}` },
      body: JSON.stringify(this.buildRequestBody(model, messages, opts, stream, sendTemperature)),
      signal: opts.signal,
      redirect: 'error',
    })

    const sentTemperature = opts.temperature !== undefined && !temperatureRejectedBy.has(endpointModel)
    const response = await post(sentTemperature)
    if (response.status !== 400 || !sentTemperature) return response

    const responseBody = await response.text()
    if (!rejectsTemperature(responseBody)) return new Response(responseBody, { status: 400, statusText: response.statusText, headers: response.headers })

    opts.signal?.throwIfAborted()
    const retried = await post(false)
    if (retried.ok) temperatureRejectedBy.add(endpointModel)
    return retried
  }

  async generate(model: ModelProfile, messages: Array<{ role: string; content: string }>, opts: LLMGenerateOptions): Promise<LLMResponse> {
    const res = await this.postResponses(model, messages, opts, false)

    const read = await readProviderJson(res, model.apiKey)
    if (!read.ok) return read.failure
    const response = read.data
    const content = this.stripThinking(outputText(response))
    const finishReason = finishReasonOf(response, response.status, false)
    const usage = completeUsage(readUsage(response.usage))

    if (finishReason === 'stop') return { success: true, content, finishReason, usage }
    if (finishReason === 'error') return requestFailed(res.status, JSON.stringify(response), model.apiKey)
    return { success: false, content, finishReason, error: 'LLM_RESPONSE_INCOMPLETE', usage }
  }

  async generateStream(model: ModelProfile, messages: Array<{ role: string; content: string }>, opts: LLMStreamOptions): Promise<void> {
    const transport = new StreamTransportDiagnostics(opts.onDiagnostics)
    let fullText = ''
    const visible = new VisibleStreamFilter()
    const reasoning = (chunk: string) => { transport.output('reasoningEvents'); opts.onReasoning?.(chunk) }
    const inBandReasoning = new InBandReasoningStream(reasoning)
    let usage: TokenUsage | undefined
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let protocolError: string | undefined
    const fail = (error: string) => {
      const visibleCandidate = opts.visibleOnly ? visible.text : this.stripThinking(fullText)
      opts.onError(error, visibleCandidate || undefined, usage)
    }

    try {
      const res = await transport.response(this.postResponses(model, messages, opts, true))

      if (!res.ok) {
        transport.fail('HTTP_ERROR')
        fail(await providerFailureCode(res, opts))
        return
      }

      reader = res.body?.getReader()
      if (!reader) {
        transport.fail('RESPONSE_BODY_MISSING')
        fail('LLM_STREAM_UNREADABLE')
        return
      }
      transport.streaming()

      const decoder = new TextDecoder()
      let isThinking = false
      let lineBuffer = ''
      let dataLines: string[] = []
      let eventChars = 0
      let finished = false
      let sawRefusal = false
      let finishReason: LLMFinishReason = 'unknown'
      let fatalError: string | null = null
      let streamedText = ''

      const emitReasoning = (text: string) => {
        reasoning(text)
        if (opts.visibleOnly) return
        const chunk = isThinking ? text : `<think>\n${text}`
        isThinking = true
        fullText += chunk
        opts.onChunk(chunk)
      }

      const emitText = (text: string) => {
        streamedText += text
        inBandReasoning.push(text)
        if (opts.visibleOnly) {
          const chunk = visible.push(text)
          if (chunk) { transport.output('visibleEvents'); opts.onChunk(chunk) }
          return
        }
        const chunk = isThinking ? `\n</think>\n\n${text}` : text
        isThinking = false
        transport.output('visibleEvents')
        fullText += chunk
        opts.onChunk(chunk)
      }

      const finish = (response: unknown, eventStatus: 'completed' | 'incomplete') => {
        const final = isRecord(response) ? response : {}
        if (final.status === 'failed' || (final.error !== undefined && final.error !== null)) {
          fatalError = 'LLM_STREAM_PROVIDER_ERROR'
          return
        }
        const terminalText = outputText(final)
        if (terminalText.length > streamedText.length && terminalText.startsWith(streamedText)) {
          emitText(terminalText.slice(streamedText.length))
        }
        const reported = readUsage(final.usage)
        if (reported) {
          opts.onUsageEvidence?.({
            usage: reported.usage,
            reasoningTokens: reported.reasoningTokens,
            accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'openai-responses',
          })
          usage = completeUsage(reported)
        }
        finishReason = finishReasonOf(final, eventStatus === 'incomplete' ? 'incomplete' : final.status ?? eventStatus, sawRefusal)
        finished = true
      }

      const processEvent = (data: string) => {
        if (fatalError || finished || opts.signal.aborted) return
        const json = data.trim()
        if (!json) return

        let parsed: unknown
        try {
          parsed = JSON.parse(json)
        } catch {
          fatalError = 'LLM_STREAM_INVALID'
          return
        }
        if (!isRecord(parsed)) {
          fatalError = 'LLM_STREAM_INVALID'
          return
        }
        if (parsed.type === 'error' || parsed.type === 'response.failed' || (parsed.error !== undefined && parsed.error !== null)) {
          fatalError = 'LLM_STREAM_PROVIDER_ERROR'
          return
        }

        switch (parsed.type) {
          case 'response.output_text.delta':
          case 'response.reasoning_summary_text.delta':
          case 'response.reasoning_text.delta':
          case 'response.refusal.delta': {
            if (typeof parsed.delta !== 'string') {
              fatalError = 'LLM_STREAM_INVALID'
              return
            }
            if (!parsed.delta) return
            if (parsed.type === 'response.output_text.delta') emitText(parsed.delta)
            else if (parsed.type === 'response.refusal.delta') sawRefusal = true
            else emitReasoning(parsed.delta)
            return
          }
          case 'response.completed':
            finish(parsed.response, 'completed')
            return
          case 'response.incomplete':
            finish(parsed.response, 'incomplete')
            return
          default:
            return
        }
      }

      const processLine = (line: string) => {
        if (line === '') {
          if (dataLines.length > 0) processEvent(dataLines.join('\n'))
          dataLines = []
          eventChars = 0
          return
        }
        if (line.startsWith(':')) return
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        if (field !== 'data') return
        let value = colon === -1 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        eventChars += value.length + 1
        if (eventChars > MAX_STREAM_EVENT_CHARS) {
          fatalError = 'LLM_STREAM_INVALID'
          return
        }
        dataLines.push(value)
      }

      const processText = (text: string, final = false) => {
        lineBuffer += text
        let consumed = 0
        for (let index = 0; index < lineBuffer.length;) {
          const character = lineBuffer[index]
          if (character !== '\r' && character !== '\n') {
            index += 1
            continue
          }
          if (character === '\r' && index + 1 === lineBuffer.length && !final) break
          processLine(lineBuffer.slice(consumed, index))
          index += character === '\r' && lineBuffer[index + 1] === '\n' ? 2 : 1
          consumed = index
          if (fatalError || finished) break
        }
        lineBuffer = lineBuffer.slice(consumed)
        if (!fatalError && lineBuffer.length > MAX_STREAM_EVENT_CHARS) {
          fatalError = 'LLM_STREAM_INVALID'
          return
        }
        if (final && !fatalError && !finished) {
          if (lineBuffer) processLine(lineBuffer)
          lineBuffer = ''
          processLine('')
        }
      }

      while (!fatalError && !finished) {
        const { done, value } = await transport.read(reader)
        if (done) break
        processText(decoder.decode(value, { stream: true }))
      }

      if (!fatalError && !finished) {
        processText(decoder.decode(), true)
      }

      if (fatalError) {
        transport.errorCode(fatalError === 'LLM_STREAM_PROVIDER_ERROR' ? 'PROVIDER_STREAM_ERROR' : 'STREAM_INVALID')
        protocolError = fatalError
        throw new Error(fatalError)
      }

      if (!finished) {
        transport.errorCode('STREAM_INCOMPLETE')
        protocolError = 'LLM_STREAM_INCOMPLETE'
        throw new Error(protocolError)
      }

      if (isThinking) {
        const closeTag = '\n</think>\n\n'
        opts.onChunk(closeTag)
        fullText += closeTag
      }

      opts.signal.throwIfAborted()
      transport.completed()
      opts.onDone(opts.visibleOnly ? visible.text : this.stripThinking(fullText), usage, finishReason)
    } catch (error) {
      transport.interrupted(error, opts.signal.aborted)
      if (opts.signal.aborted) {
        fail('LLM_CANCELLED')
      } else {
        fail(protocolError ?? (transport.networkFailure ? 'LLM_STREAM_NETWORK_FAILED' : 'LLM_STREAM_FAILED'))
      }
    } finally {
      const cancellation = reader?.cancel?.()
      if (cancellation) void ignoreFailure('Failed to cancel OpenAI Responses stream reader', () => cancellation)
      reader?.releaseLock?.()
    }
  }
}
