import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const prohibitedPaths = [
  'AGENTS.md',
  'CONTEXT.md',
  'design-qa.md',
  'rule.md',
  'rule.lite.md',
  'docs/superpowers',
  'public/screenshot',
  'public/logos',
  'tsconfig.node.tsbuildinfo',
]

describe('public repository hygiene', () => {
  it('does not contain internal process material or generated output', () => {
    for (const target of prohibitedPaths) {
      expect(existsSync(target), target).toBe(false)
    }
  })

  it('ignores prohibited local material before it can be staged', () => {
    const rootGitignore = readFileSync('.gitignore', 'utf8')

    for (const entry of [
      '/AGENTS.md',
      '/CONTEXT.md',
      '/docs/superpowers/',
      '/output/',
      '/public/screenshot/',
      '/public/logos/',
      '*.tsbuildinfo',
    ]) {
      expect(rootGitignore).toContain(entry)
    }
  })

  it('redirects tsconfig.node tsbuildinfo out of the repository root', () => {
    const expectedTsBuildInfo = './node_modules/.tmp/tsconfig.node.tsbuildinfo'
    const nodeTsconfig = JSON.parse(readFileSync('tsconfig.node.json', 'utf8'))
    expect(nodeTsconfig.compilerOptions?.tsBuildInfoFile).toBe(expectedTsBuildInfo)

    rmSync(expectedTsBuildInfo, { force: true })
    execFileSync(
      process.execPath,
      [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.node.json', '--noEmit'],
      { stdio: 'pipe' },
    )

    expect(existsSync('tsconfig.node.tsbuildinfo')).toBe(false)
    expect(existsSync(expectedTsBuildInfo)).toBe(true)
  })
})
