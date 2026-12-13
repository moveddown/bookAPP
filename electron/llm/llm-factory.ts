import { ILLMProvider } from './provider.interface'
import { ModelProfile } from '../../src/shared/ipc-channels'
import { isModelProtocol, type ModelProtocol } from '../../src/shared/model-protocols'
import { OpenAIProvider } from './openai-provider'
import { OpenAIResponsesProvider } from './openai-responses-provider'
import { GeminiProvider } from './gemini-provider'
import { AnthropicProvider } from './anthropic-provider'

const PROVIDERS = {
  openai: () => new OpenAIProvider(),
  'openai-responses': () => new OpenAIResponsesProvider(),
  gemini: () => new GeminiProvider(),
  anthropic: () => new AnthropicProvider(),
} satisfies Record<ModelProtocol, () => ILLMProvider>

export class LLMFactory {
  static getProvider(model: ModelProfile): ILLMProvider {
    return PROVIDERS[isModelProtocol(model.protocol) ? model.protocol : 'openai']()
  }
}
