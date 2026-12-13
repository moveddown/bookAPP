type Step =
  | { kind: 'write'; name: string; value: Record<string, unknown> }
  | { kind: 'backup'; name: string }

export function planPromptNormalization(files: readonly { name: string; content: string }[]): Step[][] {
  const names = new Set(files.filter(file => file.content.trim()).map(file => file.name))
  const groups: Step[][] = []
  for (const { name, content } of files) {
    if (!name.endsWith('.json') || !content.trim()) continue
    const stem = name.slice(0, -5)
    const suffix = stem.match(/\.(zh-CN|en-US)$/u)
    const key = suffix ? stem.slice(0, suffix.index) : stem
    if (!key) continue
    const language = suffix?.[1] ?? 'zh-CN'
    const localized = `${key}.${language}.json`
    if (!suffix && names.has(localized)) {
      groups.push([{ kind: 'backup', name }])
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch {
      continue
    }
    if (!value || typeof value !== 'object' || !('key' in value) || value.key !== key) continue
    if ('writingLanguage' in value && (suffix || value.writingLanguage !== language)) continue
    const steps: Step[] = [{ kind: 'write', name: localized, value: { ...value, writingLanguage: language } }]
    if (!suffix) steps.push({ kind: 'backup', name })
    groups.push(steps)
  }
  return groups
}
