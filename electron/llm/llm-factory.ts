import { ILLMProvider } from './provider.interface'
import { ModelProfile } from '../../src/shared/ipc-channels'
import { isModelProtocol, type ModelProtocol } from '../../src/shared/model-protocols'
import { OpenAIProvider } from './openai-provider'
import { OpenAIResponsesProvider } from './openai-responses-provider'
import { GeminiProvider } from './gemini-provider'
import { AnthropicProvider } from './anthropic-provider'
import { CodexProvider } from './codex-provider'

const PROVIDERS = {
  codex: () => new CodexProvider(),
  openai: () => new OpenAIProvider(),
  'openai-responses': () => new OpenAIResponsesProvider(),
  gemini: () => new GeminiProvider(),
  anthropic: () => new AnthropicProvider(),
} satisfies Record<ModelProtocol, () => ILLMProvider>

export class LLMFactory {
  static getProvider(model: ModelProfile): ILLMProvider {
    if ((model.provider === 'codex') !== (model.protocol === 'codex')) throw new Error('CODEX_BLOCKED')
    return PROVIDERS[isModelProtocol(model.protocol) ? model.protocol : 'openai']()
  }
}
