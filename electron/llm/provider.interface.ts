import type {
  LLMFinishReason,
  LLMResponse as SharedLLMResponse,
  ModelProfile,
  TokenUsage,
} from '../../src/shared/ipc-channels'
import type { ProviderReasoningDirective } from '../../src/shared/reasoning-types'
import type { GenerationTransportDiagnostics } from '../../src/shared/generation-contract'
import type { ModelProtocol } from '../../src/shared/model-protocols'

export type LLMResponse = SharedLLMResponse

export interface LLMGenerateOptions {
  temperature: number | undefined
  maxTokens: number
  outputTokenParameter?: 'max_completion_tokens'
  responseFormat?: { type: string }
  reasoning?: ProviderReasoningDirective
  conversationId?: string
  signal?: AbortSignal
}

export interface LLMStreamOptions extends LLMGenerateOptions {
  onDiagnostics?: (diagnostics: GenerationTransportDiagnostics) => void
  onContextWindow?: (tokens: number) => void
  signal: AbortSignal
  visibleOnly?: boolean
  onUsageEvidence?: (evidence: ProviderUsageEvidence) => void
  onReasoning?: (chunk: string) => void
  onChunk: (chunk: string) => void
  onDone: (fullText: string, usage: TokenUsage | undefined, finishReason: LLMFinishReason) => void
  onError: (error: string, content?: string, usage?: TokenUsage) => void
}

export interface ProviderUsageEvidence {
  usage: TokenUsage
  reasoningTokens: number | null
  accounting: 'included-in-completion' | 'separately-billed' | 'unknown'
  totalIncludesReasoning: boolean
  protocol: ModelProtocol
}

export interface ILLMProvider {
  generate(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMGenerateOptions
  ): Promise<LLMResponse>

  generateStream(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMStreamOptions
  ): Promise<void>
}

export class InBandReasoningStream {
  private pending = ''
  private depth = 0

  constructor(private readonly onReasoning?: (chunk: string) => void) {}

  push(text: string): void {
    if (!this.onReasoning) return
    const input = this.pending + text
    const parts: string[] = []
    this.pending = ''
    let cursor = 0
    while (cursor < input.length) {
      const opening = input.indexOf('<', cursor)
      const end = opening < 0 ? input.length : opening
      if (this.depth > 0 && end > cursor) parts.push(input.slice(cursor, end))
      if (opening < 0) break
      cursor = opening
      const tail = input.slice(cursor, cursor + 8).toLowerCase()
      const tag = tail.startsWith('<think>') ? '<think>'
        : tail.startsWith('</think>') ? '</think>' : null
      if (tag) {
        this.depth = tag === '<think>' ? this.depth + 1 : Math.max(0, this.depth - 1)
        cursor += tag.length
        continue
      }
      if (['<think>', '</think>'].some(candidate => candidate.startsWith(tail))) {
        this.pending = input.slice(cursor)
        break
      }
      if (this.depth > 0) parts.push('<')
      cursor += 1
    }
    const reasoning = parts.join('')
    if (reasoning) this.onReasoning(reasoning)
  }
}
