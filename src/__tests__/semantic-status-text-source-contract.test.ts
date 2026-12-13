import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT, repoSourceFiles } from '../../test/helpers/repo-source-files'

const productionStyleSources = () => repoSourceFiles('src').filter(file => !file.includes('/__tests__/') && /\.(?:tsx|css)$/.test(file))

describe('semantic status text source contract', () => {
  it('does not encode information or category text with fixed Tailwind palette classes', () => {
    const violations = productionStyleSources().flatMap((path) => {
      const source = readFileSync(join(REPO_ROOT, path), 'utf8')
      return [...source.matchAll(/text-(?:red|green|yellow|amber|orange|blue|purple|violet|indigo|emerald|teal|cyan|sky|lime|rose|pink|fuchsia)-\d+(?:\/\d+)?/g)]
        .map((match) => `${path}:${match[0]}`)
    })

    expect(violations).toEqual([])
  })

  it('rejects decoration-only status colors on index.css text', () => {
    const violations = productionStyleSources().flatMap((path) => {
      const source = readFileSync(join(REPO_ROOT, path), 'utf8')
      if (path.endsWith('index.css')) {
        return [...source.matchAll(/([^{}]+)\{[^{}]*color:\s*var\(--color-(?:success|error|warning)\);[^{}]*\}/g)]
          .map((match) => `${path}:${match[1].trim()}`)
      }
      return []
    })

    expect(violations).toEqual([])
  })
})
