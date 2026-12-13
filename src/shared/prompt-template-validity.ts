import type { WritingLanguage } from './writing-language'

export type ValidPromptTemplate = {
  key: string
  writingLanguage: WritingLanguage
  content: string
}

export function isValidPromptTemplate(value: unknown): value is ValidPromptTemplate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const template = value as Record<string, unknown>
  return typeof template.key === 'string' && template.key.length > 0
    && typeof template.content === 'string'
    && (template.writingLanguage === 'zh-CN' || template.writingLanguage === 'en-US')
}
