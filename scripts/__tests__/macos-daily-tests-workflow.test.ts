import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'

const workflowPath = path.resolve(import.meta.dirname, '../../.github/workflows/macos-daily-tests.yml')
const workflow = readFileSync(workflowPath, 'utf8').replaceAll('\r\n', '\n')
const [, nodeTests, browserTests, report] = workflow.split(/\n {2}(?:node-tests|browser-tests|report):\n/)

function namedStep(job: string, name: string) {
  const start = job.indexOf(`- name: ${name}`)
  expect(start, `Missing workflow step: ${name}`).toBeGreaterThanOrEqual(0)
  return job.slice(start).split('\n      - name:')[0]
}

describe('macOS daily tests workflow', () => {
  it.each([
    { name: 'macOS node tests', job: nodeTests, suite: 'Run node test suite', command: 'pnpm test ' },
    { name: 'macOS browser tests', job: browserTests, suite: 'Run renderer browser tests', command: 'pnpm run test:browser' },
  ])('$name records success after its test suite', ({ name, job, suite, command }) => {
    expect(job).toMatch(new RegExp(`^ {4}name: ${name}$`, 'm'))
    expect(job).toMatch(/^ {4}continue-on-error: true$/m)
    expect(job).toContain('passed: ${{ steps.passed.outputs.value }}')
    expect(namedStep(job, suite)).toContain(`run: ${command}`)

    const passed = namedStep(job, 'Mark tests passed')
    expect(passed).toContain('id: passed')
    expect(passed).toContain('run: echo "value=true" >> "$GITHUB_OUTPUT"')
    expect(passed).not.toContain('if:')
    expect(job.indexOf(passed)).toBeGreaterThan(job.indexOf(namedStep(job, suite)))
  })

  it('always reports each job with its passed output and read access to workflow jobs', () => {
    expect(report).toMatch(/^ {4}needs: \[node-tests, browser-tests\]$/m)
    expect(report).toMatch(/^ {6}fail-fast: false$/m)
    expect(report).toContain('- id: node-tests\n            name: macOS node tests\n')
    expect(report).toContain('- id: browser-tests\n            name: macOS browser tests\n')
    expect(report).toMatch(/^ {4}if: always\(\)$/m)
    expect(report).toMatch(/^ {4}permissions:\n {6}actions: read$/m)
    const step = namedStep(report, 'Report macOS test result')
    expect(step).toContain('GH_TOKEN: ${{ github.token }}')
    expect(step).toContain('JOB_NAME: ${{ matrix.name }}')
    expect(step).toContain('PASSED: ${{ needs[matrix.id].outputs.passed }}')
    expect(report).not.toContain('.result')
  })

  describe.each([
    { name: 'macOS node tests', other: 'macOS browser tests' },
    { name: 'macOS browser tests', other: 'macOS node tests' },
  ])('report for $name', ({ name, other }) => {
    it.each([
      { scenario: 'passed tests', passed: 'true', runnerId: 1000013847, ghStatus: 0, status: 0, warning: false },
      { scenario: 'unassigned runner', passed: '', runnerId: 0, ghStatus: 0, status: 0, warning: true },
      { scenario: 'assigned runner without a pass', passed: '', runnerId: 1000013847, ghStatus: 0, status: 1, warning: false },
      { scenario: 'gh failure', passed: '', runnerId: 0, ghStatus: 1, status: 1, warning: false },
      { scenario: 'missing job', passed: '', runnerId: undefined, ghStatus: 0, status: 1, warning: false },
    ])('handles $scenario', ({ passed, runnerId, ghStatus, status, warning }) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'macos-daily-tests-'))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({
        jobs: [
          { name: other, runner_id: runnerId === 0 ? 1000013848 : 0 },
          ...runnerId === undefined ? [] : [{ name, runner_id: runnerId }],
        ],
      }))
      writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env node
        const fs = require('node:fs')
        const [command, endpoint, flag, filter] = process.argv.slice(2)
        fs.writeFileSync('gh-args', [command, endpoint, flag].join('\\n'))
        if (process.env.GH_STATUS !== '0') process.exit(Number(process.env.GH_STATUS))
        const [, variable, literal] = filter.match(/^\\.jobs\\[\\] \\| select\\(\\.name == (?:env\\.(\\w+)|"([^"]*)")\\) \\| \\.runner_id$/)
        const selected = variable ? process.env[variable] : literal
        for (const job of JSON.parse(fs.readFileSync('jobs.json', 'utf8')).jobs) {
          if (job.name === selected) console.log(job.runner_id)
        }
      `, { mode: 0o755 })

      const step = namedStep(report, 'Report macOS test result')
      const script = step.split('        run: |\n')[1].replace(/^ {10}/gm, '')
      const result = spawnSync('bash', ['-e', '-s'], {
        cwd: dir,
        input: `export PATH="$PWD:$PATH"\n${script}`,
        encoding: 'utf8',
        env: {
          ...process.env,
          JOB_NAME: name,
          PASSED: passed,
          GH_STATUS: String(ghStatus),
          GITHUB_REPOSITORY: 'owner/repo',
          GITHUB_RUN_ID: '123',
          GITHUB_RUN_ATTEMPT: '2',
        },
      })
      expect(result.status, result.error?.message ?? result.stderr).toBe(status)
      expect(result.stderr).toBe('')
      expect(result.stdout.includes(`::warning::${name}`)).toBe(warning)
      const argsPath = path.join(dir, 'gh-args')
      if (passed === 'true') {
        expect(existsSync(argsPath)).toBe(false)
      } else {
        expect(readFileSync(argsPath, 'utf8').split('\n')).toEqual([
          'api', 'repos/owner/repo/actions/runs/123/attempts/2/jobs', '--jq',
        ])
      }
    })
  })
})
