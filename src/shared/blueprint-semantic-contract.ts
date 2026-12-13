import { StructuredContractDiagnostic } from './structured-contract-diagnostic'
import { CHARACTER_ROLES, type CharacterRole } from './character-role'
import type { WritingLanguage } from './writing-language'
import { BLUEPRINT_BRIDGE_FIELDS, filledBlueprintBridge, type BlueprintBridge, type BlueprintBridgeField } from './blueprint-bridge-fields'
import { stripDraftThinkingTags } from './draft-visible-text'

export interface BlueprintRelationshipFact {
  from: string
  to: string
  relation: string
}

export interface BlueprintNewCharacterCandidate {
  name: string
  role: CharacterRole
}

export const BLUEPRINT_SEMANTIC_CONTRACT_MANIFEST = Object.freeze({
  schemaVersion: 1,
  requiredFields: Object.freeze([
    'chapterNumber',
    'title',
    'role',
    'purpose',
    'keyEvents',
    'characters',
    'relationships',
    'suspenseHook',
  ] as const),
  characters: Object.freeze({ minimumItems: 1, unique: true } as const),
  relationships: Object.freeze({
    required: true,
    emptyAllowed: true,
    requiredFields: Object.freeze(['from', 'to', 'relation'] as const),
    endpointsMustAppearInCharacters: true,
  } as const),
  exactChapterCoverage: true,
} as const)

export function blueprintSemanticGenerationContract(writingLanguage: WritingLanguage): string {
  if (writingLanguage === 'en-US') {
    return `[Immutable blueprint JSON contract]
Output {"blueprints":[...]} only. Every item must contain all of these fields: ${BLUEPRINT_SEMANTIC_CONTRACT_MANIFEST.requiredFields.join(', ')}.
chapterNumber must cover every target chapter exactly once, without duplicates or out-of-range values. title, role, purpose, keyEvents, and suspenseHook must be non-empty strings.
suspenseHook is always required; even without a mystery, state one concrete unresolved decision, threat, revelation, or consequence that creates forward pressure.
characters must be an array containing at least one unique, non-empty full character name.
newCharacterCandidates is optional. When present, include only important named characters first introduced by this blueprint and expected to recur. Every item must contain name and role, name must exactly copy one entry from characters, and role must be protagonist, antagonist, supporting, or minor. Omit it or use [] when there are no candidates; never include incidental figures.
relationships is required and may be []; every item must contain non-empty from, to, and relation fields. from and to must exactly copy full names from the same item's characters array and may not self-reference.
Preserve complete narrative content.
Do not omit required fields, combine chapters, rename fields, explain, or output Markdown or code fences.`
  }
  return `【不可变蓝图 JSON 合同】
只输出 {"blueprints":[...]}，每项必须完整包含：${BLUEPRINT_SEMANTIC_CONTRACT_MANIFEST.requiredFields.join('、')}。
chapterNumber 必须覆盖本批每个目标章节且不得重复或越界；title、role、purpose、keyEvents、suspenseHook 必须是非空字符串。
suspenseHook 始终必填；即使本章没有谜团，也要写明一个制造推进压力的具体未决决定、威胁、揭示或后果。
characters 必须是至少含一个唯一非空角色名的字符串数组。
newCharacterCandidates 可选；提供时只声明由本章首次引入且预计后续复用的重要具名角色，每项必须包含 name、role，name 必须逐字复制 characters 中的一个完整姓名，role 只能是 protagonist、antagonist、supporting、minor。无候选时可省略或传 []，一次性路人不得声明为候选。
relationships 必须是数组，无关系时传 []；每项必须含非空 from、to、relation，from/to 必须精确出现在同项 characters 中且不能自指。
from/to 必须逐字复制同一项 characters 中的完整字符串；任一端点不在 characters 时，删除该关系或使用 []，不得发明别名、简称或补写角色。
叙述内容须保持完整。
不得省略必填字段、合并章节、输出近义字段、解释、Markdown 或代码围栏。`
}

const BRIDGE_GENERATION_RULES: Record<BlueprintBridgeField, { zhCN: string; enUS: string }> = {
  startState: { zhCN: '本章开场时的局面，接上一章的 endState', enUS: 'the situation when this chapter opens, continuing from the previous chapter\'s endState' },
  endState: { zhCN: '本章写到哪个局面收住，下一章的 startState 从这里接', enUS: 'the situation where this chapter stops; the next chapter\'s startState continues from it' },
  mustAvoid: { zhCN: '本章正文不能写出的内容，每条一行', enUS: 'what the chapter prose must not contain, one item per line' },
  povCharacter: { zhCN: '本章的视角人物，逐字复制本项 characters 中的一个姓名', enUS: 'the point-of-view character, copied exactly from one name in this item\'s characters' },
}

export function blueprintBridgeGenerationContract(
  writingLanguage: WritingLanguage,
  settled: readonly ({ chapterNumber: number } & BlueprintBridge)[],
): string {
  const english = writingLanguage === 'en-US'
  const rules = BLUEPRINT_BRIDGE_FIELDS.map(({ key }) => `- ${key}: ${english ? BRIDGE_GENERATION_RULES[key].enUS : BRIDGE_GENERATION_RULES[key].zhCN}`)
  const known = settled.flatMap(item => {
    const bridge = filledBlueprintBridge(item)
    return Object.keys(bridge).length ? [{ chapterNumber: item.chapterNumber, ...bridge }] : []
  })
  const knownText = known.length
    ? `\n${english ? 'Already settled (connect to these; do not rewrite them):' : '已经定下的衔接内容（新内容要与它们接上，不要改写）：'}${JSON.stringify(known)}`
    : ''
  return english
    ? `[Chapter bridge fields]\nEach item may also contain four optional string fields so the chapters connect:\n${rules.join('\n')}\nOmit a field when unsure.${knownText}`
    : `【章节衔接字段】\n每项可以另加四个可选的字符串字段，让前后章接得上：\n${rules.join('\n')}\n拿不准的字段直接省略。${knownText}`
}

function generatedBridgeText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && value.every(line => typeof line === 'string')) {
    return value.map(line => line.trim()).filter(Boolean).join('\n')
  }
  return ''
}

function generatedBridge(value: Record<string, unknown>, characters: readonly string[]): BlueprintBridge {
  return Object.fromEntries(BLUEPRINT_BRIDGE_FIELDS.flatMap(({ key, column }) => {
    const text = generatedBridgeText(fieldValue(value, key, [column]))
    if (!text || (key === 'povCharacter' && !characters.includes(text))) return []
    return [[key, text]]
  }))
}

export interface BlueprintSemanticItem extends BlueprintBridge {
  chapterNumber: number
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string[]
  newCharacterCandidates: BlueprintNewCharacterCandidate[]
  relationshipHints: BlueprintRelationshipFact[]
  suspenseHook: string
}

export interface BlueprintAuthorItem extends BlueprintSemanticItem, BlueprintBridge {
  userGuidance: string
  notes: string
  notesUpdatedAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function fieldValue(
  value: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[] = [],
): unknown {
  if (Object.hasOwn(value, canonical)) return value[canonical]
  for (const alias of aliases) {
    if (Object.hasOwn(value, alias)) return value[alias]
  }
  return undefined
}

function requiredText(value: unknown, path: string): string {
  if (value === undefined) throw new StructuredContractDiagnostic('missing_field', path)
  if (typeof value !== 'string') throw new StructuredContractDiagnostic('invalid_type', path)
  if (!value.trim()) throw new StructuredContractDiagnostic('empty_value', path)
  return value.trim()
}

function normalizedChapterNumber(value: Record<string, unknown>, path: string): number {
  const candidate = fieldValue(value, 'chapterNumber', ['chapter_number'])
  if (candidate === undefined) throw new StructuredContractDiagnostic('missing_field', `${path}.chapterNumber`)
  if (typeof candidate !== 'number' && typeof candidate !== 'string') {
    throw new StructuredContractDiagnostic('invalid_type', `${path}.chapterNumber`)
  }
  const chapterNumber = Number(candidate)
  if (!Number.isSafeInteger(chapterNumber) || chapterNumber < 1) {
    throw new StructuredContractDiagnostic('invalid_value', `${path}.chapterNumber`)
  }
  return chapterNumber
}

function normalizedCharacters(value: unknown, path: string): string[] {
  if (value === undefined) throw new StructuredContractDiagnostic('missing_field', path)
  if (!Array.isArray(value)) throw new StructuredContractDiagnostic('invalid_type', path)
  if (value.length === 0) throw new StructuredContractDiagnostic('invalid_value', path)
  const characters = value.map((candidate, index) => requiredText(candidate, `${path}[${index}]`))
  if (new Set(characters).size !== characters.length) {
    throw new StructuredContractDiagnostic('duplicate_item', path)
  }
  return characters
}

function normalizedRelationships(
  value: unknown,
  path: string,
  characters: readonly string[],
): BlueprintRelationshipFact[] {
  if (value === undefined) throw new StructuredContractDiagnostic('missing_field', path)
  if (!Array.isArray(value)) throw new StructuredContractDiagnostic('invalid_type', path)
  const characterSet = new Set(characters)
  const seen = new Set<string>()
  return value.map((candidate, index) => {
    const relationshipPath = `${path}[${index}]`
    if (!isRecord(candidate)) {
      throw new StructuredContractDiagnostic('invalid_type', relationshipPath)
    }
    const from = requiredText(fieldValue(candidate, 'from', ['source']), `${relationshipPath}.from`)
    const to = requiredText(fieldValue(candidate, 'to', ['target']), `${relationshipPath}.to`)
    const relation = requiredText(candidate.relation, `${relationshipPath}.relation`)
    if (from === to) {
      throw new StructuredContractDiagnostic('relationship_self_reference', relationshipPath)
    }
    if (!characterSet.has(from) || !characterSet.has(to)) {
      throw new StructuredContractDiagnostic('relationship_endpoint_not_in_characters', relationshipPath)
    }
    const key = `${from}\u0000${to}\u0000${relation}`
    if (seen.has(key)) throw new StructuredContractDiagnostic('duplicate_item', path)
    seen.add(key)
    return { from, to, relation }
  })
}

function normalizedNewCharacterCandidates(
  value: unknown,
  path: string,
  characters: readonly string[],
): BlueprintNewCharacterCandidate[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new StructuredContractDiagnostic('invalid_type', path)
  const characterSet = new Set(characters)
  const seen = new Set<string>()
  return value.map((candidate, index) => {
    const candidatePath = `${path}[${index}]`
    if (!isRecord(candidate)) throw new StructuredContractDiagnostic('invalid_type', candidatePath)
    const name = requiredText(candidate.name, `${candidatePath}.name`)
    if (!characterSet.has(name)) {
      throw new StructuredContractDiagnostic('invalid_value', `${candidatePath}.name`)
    }
    if (seen.has(name)) throw new StructuredContractDiagnostic('duplicate_item', path)
    seen.add(name)
    const role = requiredText(candidate.role, `${candidatePath}.role`)
    if (!CHARACTER_ROLES.includes(role as CharacterRole)) {
      throw new StructuredContractDiagnostic('invalid_value', `${candidatePath}.role`)
    }
    return { name, role: role as CharacterRole }
  })
}

export function validateBlueprintSemanticItem(value: unknown): string | undefined {
  try {
    normalizeBlueprintSemanticItem(value)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function normalizeBlueprintSemanticItem(value: unknown, path = 'blueprint'): BlueprintSemanticItem {
  if (!isRecord(value)) throw new StructuredContractDiagnostic('invalid_type', path)
  const chapterNumber = normalizedChapterNumber(value, path)
  const characters = normalizedCharacters(value.characters, `${path}.characters`)
  const newCharacterCandidates = normalizedNewCharacterCandidates(
    fieldValue(value, 'newCharacterCandidates', ['new_character_candidates']),
    `${path}.newCharacterCandidates`,
    characters,
  )
  const relationshipHints = normalizedRelationships(
    fieldValue(value, 'relationships', ['relationshipHints', 'relations']),
    `${path}.relationships`,
    characters,
  )
  return {
    chapterNumber,
    title: requiredText(value.title, `${path}.title`),
    role: requiredText(value.role, `${path}.role`),
    purpose: requiredText(value.purpose, `${path}.purpose`),
    keyEvents: requiredText(
      fieldValue(value, 'keyEvents', ['key_events']),
      `${path}.keyEvents`,
    ),
    characters,
    newCharacterCandidates,
    relationshipHints,
    suspenseHook: requiredText(
      fieldValue(value, 'suspenseHook', ['suspense_hook']),
      `${path}.suspenseHook`,
    ),
    ...generatedBridge(value, characters),
  }
}

export function decodeBlueprintSemanticPayload(
  payload: unknown,
  expectedChapterNumbers: readonly number[],
): BlueprintSemanticItem[] {
  const candidates = isRecord(payload) && Object.hasOwn(payload, 'blueprints')
    ? payload.blueprints
    : payload
  if (!Array.isArray(candidates)) throw new StructuredContractDiagnostic('invalid_envelope', 'blueprints')

  const expected = new Set(expectedChapterNumbers)
  if (
    expected.size !== expectedChapterNumbers.length
    || expectedChapterNumbers.some(chapter => !Number.isSafeInteger(chapter) || chapter < 1)
  ) {
    throw new StructuredContractDiagnostic('invalid_value', 'expectedChapterNumbers')
  }

  const decoded = candidates.map((candidate, index) => normalizeBlueprintSemanticItem(candidate, `blueprints[${index}]`))
  const seen = new Set<number>()
  for (const blueprint of decoded) {
    if (seen.has(blueprint.chapterNumber)) {
      throw new StructuredContractDiagnostic('duplicate_item', 'blueprints')
    }
    seen.add(blueprint.chapterNumber)
    if (!expected.has(blueprint.chapterNumber)) {
      throw new StructuredContractDiagnostic('unexpected_item', 'blueprints')
    }
  }
  const missing = expectedChapterNumbers.filter(chapter => !seen.has(chapter))
  if (missing.length > 0) {
    throw new StructuredContractDiagnostic('missing_item', 'blueprints')
  }
  return decoded.sort((left, right) => left.chapterNumber - right.chapterNumber)
}

function parseBlueprintJsonText(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed)
  const candidate = fenced ? fenced[1].trim() : trimmed
  if (!candidate || !/^[{[]/u.test(candidate)) {
    throw new StructuredContractDiagnostic('invalid_envelope', '$')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    throw new StructuredContractDiagnostic('invalid_json', '$')
  }
  return parsed
}

export function parseBlueprintSemanticResponseText(text: string, expectedChapterNumbers: readonly number[]): BlueprintSemanticItem[] {
  return decodeBlueprintSemanticPayload(parseBlueprintJsonText(text), expectedChapterNumbers)
}

export function decodeBlueprintAuthorPayload(payload: unknown, expectedChapterNumbers: readonly number[]): BlueprintAuthorItem[] {
  const decoded = decodeBlueprintSemanticPayload(payload, expectedChapterNumbers)
  const candidates = isRecord(payload) && Object.hasOwn(payload, 'blueprints') ? payload.blueprints : payload
  if (!Array.isArray(candidates)) throw new StructuredContractDiagnostic('invalid_envelope', 'blueprints')
  const authorFields = new Map(candidates.map((candidate, index) => {
    const path = `blueprints[${index}]`
    if (!isRecord(candidate)) throw new StructuredContractDiagnostic('invalid_type', path)
    const optionalText = (key: 'userGuidance' | 'notes' | 'notesUpdatedAt'): string => {
      const value = candidate[key]
      if (value === undefined) return ''
      if (typeof value !== 'string') throw new StructuredContractDiagnostic('invalid_type', `${path}.${key}`)
      return value
    }
    return [normalizedChapterNumber(candidate, path), {
      userGuidance: optionalText('userGuidance'), notes: optionalText('notes'), notesUpdatedAt: optionalText('notesUpdatedAt'),
    }] as const
  }))
  return decoded.map(item => ({
    ...item,
    ...Object.fromEntries(BLUEPRINT_BRIDGE_FIELDS.map(({ key }) => [key, item[key] ?? ''])),
    ...authorFields.get(item.chapterNumber)!,
  }))
}

export function parseBlueprintAuthorResponseText(text: string, expectedChapterNumbers: readonly number[]): BlueprintAuthorItem[] {
  return decodeBlueprintAuthorPayload(parseBlueprintJsonText(text), expectedChapterNumbers)
}

function completeArrayElements(text: string): string[] {
  const opening = /^\s*(?:```(?:json)?\s*)?\[|"blueprints"\s*:\s*\[/iu.exec(text)
  if (!opening) return []
  const elements: string[] = []
  let depth = 1, start = -1, inString = false, escaped = false
  for (let index = opening.index + opening[0].length; index < text.length && depth > 0; index += 1) {
    const character = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
    } else if (character === '"') inString = true
    else if (character === '{' || character === '[') {
      if (depth === 1) start = index
      depth += 1
    } else if (character === '}' || character === ']') {
      depth -= 1
      if (depth === 1 && start >= 0) elements.push(text.slice(start, index + 1))
    }
  }
  return elements
}

export function candidateBlueprintsByChapter(text: string): ReadonlyMap<number, BlueprintSemanticItem> {
  const byChapter = new Map<number, BlueprintSemanticItem | null>()
  for (const element of completeArrayElements(stripDraftThinkingTags(text))) {
    let item: BlueprintSemanticItem
    try { item = normalizeBlueprintSemanticItem(JSON.parse(element)) } catch { continue }
    byChapter.set(item.chapterNumber, byChapter.has(item.chapterNumber) ? null : item)
  }
  return new Map([...byChapter].flatMap(([chapterNumber, item]) => item ? [[chapterNumber, item] as const] : []))
}
