import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'

const driver = fileURLToPath(new URL('../f05-u06-editor-journey.mjs', import.meta.url))
const probe = fileURLToPath(new URL('../f05-u06-editor-probe.mjs', import.meta.url))

test('U06 receipt driver identity covers the browser probe as well as the journey', () => {
  const root = mkdtempSync(join(tmpdir(), 'u06-driver-'))
  const sourceRoot = join(root, 'source')
  const packageDir = join(sourceRoot, 'release', '1.1.0', 'win-unpacked')
  mkdirSync(packageDir, { recursive: true })
  let receiptPath = ''
  try {
    const run = spawnSync(process.execPath, [driver, '--historical-classic', '--source-root', sourceRoot,
      '--package-dir', packageDir, '--source-sha', '0', '--exe-sha256', '0', '--asar-sha256', '0', '--driver-sha256', '0'],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, LOCALAPPDATA: root } })
    receiptPath = run.stdout.trim().split('\n')[0]
    assert.ok(receiptPath, run.stderr)
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
    const expected = createHash('sha256').update(readFileSync(driver)).update('\0').update(readFileSync(probe)).digest('hex')
    assert.equal(receipt.driver.sha256, expected)
  } finally {
    rmSync(root, { recursive: true, force: true })
    if (receiptPath) rmSync(dirname(receiptPath), { recursive: true, force: true })
  }
})
