import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { REPO_ROOT, repoSourceFiles } from '../../../test/helpers/repo-source-files'

const SOURCE = /\.(ts|tsx)$/
const TEST = /(__tests__|\.test\.|\.browser\.)/

it('落库的后处理步骤名快照只经 postProcessStepName 读取，别处不能直接拿来显示', () => {
  const readers = [...repoSourceFiles('src'), ...repoSourceFiles('electron')]
    .filter(file => SOURCE.test(file) && !TEST.test(file))
    .filter(file => /\.storedLabel\b/.test(readFileSync(join(REPO_ROOT, file), 'utf8')))
  expect(readers).toEqual(['src/shared/run-step-names.ts'])
})
