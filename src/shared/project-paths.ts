
export const DIR_VELA_INTERNAL = '.ai-novel'

export const DIR_PROMPTS = '.ai-novel/prompts'

export type CoreResourceKey = 'premise' | 'worldbuilding' | 'characters' | 'synopsis'
export type ResourceAddress =
  | { kind: 'core'; key: CoreResourceKey }
  | { kind: 'draft' | 'manuscript' | 'revision' | 'review'; id: number }
  | { kind: 'chapter'; chapter: number; version?: number; reviewIndex?: number }
  | { kind: 'recovery'; candidateId: string }
const positiveId = (value: string): number | null => /^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
export function parseResourceUri(value: string): ResourceAddress | null {
  const match = /^ai-novel:\/\/([^?#%\\\s]+)$/u.exec(value)
  if (!match) return null
  const parts = match[1]!.split('/')
  if (parts[0] === 'core' && parts.length === 2 && ['premise', 'worldbuilding', 'characters', 'synopsis'].includes(parts[1]!)) return { kind: 'core', key: parts[1] as CoreResourceKey }
  if (['draft', 'manuscript', 'revision', 'review'].includes(parts[0]!) && parts.length === 2) {
    const id = positiveId(parts[1]!)
    if (id !== null) return { kind: parts[0] as 'draft' | 'manuscript' | 'revision' | 'review', id }
  }
  const chapter = /^draft\/ch([1-9]\d*)(?:\/v([1-9]\d*)(?:\/review(0|[1-9]\d*))?)?$/u.exec(match[1]!)
  if (chapter && positiveId(chapter[1]!) !== null && (!chapter[2] || positiveId(chapter[2]) !== null)
    && (!chapter[3] || Number.isSafeInteger(Number(chapter[3])))) return { kind: 'chapter', chapter: Number(chapter[1]), ...(chapter[2] ? { version: Number(chapter[2]) } : {}), ...(chapter[3] !== undefined ? { reviewIndex: Number(chapter[3]) } : {}) }
  if (parts[0] === 'recovery' && parts.length === 2 && /^[A-Za-z0-9_-]+$/u.test(parts[1]!)) return { kind: 'recovery', candidateId: parts[1]! }
  return null
}
export function formatResourceUri(resource: ResourceAddress): string {
  const suffix = resource.kind === 'core' ? `core/${resource.key}`
    : resource.kind === 'chapter' ? `draft/ch${resource.chapter}${resource.version === undefined ? '' : `/v${resource.version}`}${resource.reviewIndex === undefined ? '' : `/review${resource.reviewIndex}`}`
      : resource.kind === 'recovery' ? `recovery/${resource.candidateId}` : `${resource.kind}/${resource.id}`
  const uri = `ai-novel://${suffix}`
  if (!parseResourceUri(uri)) throw new Error('INVALID_RESOURCE_URI')
  return uri
}
export function draftResourceUri(id: number): string {
  return formatResourceUri({ kind: 'draft', id })
}
export function isResourceUri(value: string): boolean { return parseResourceUri(value) !== null }
export function resourceWriteAllowed(value: string): boolean {
  const resource = parseResourceUri(value)
  return resource !== null && (resource.kind === 'draft' || resource.kind === 'core' && resource.key !== 'characters')
}
