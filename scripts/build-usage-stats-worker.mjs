import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function buildUsageStatsWorker(outfile) {
  return build({
    absWorkingDir: repositoryRoot,
    entryPoints: ['workers/usage-stats/index.ts'],
    bundle: true,
    format: 'esm',
    metafile: true,
    outfile,
    platform: 'neutral',
    target: ['es2022'],
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildUsageStatsWorker(path.join(repositoryRoot, 'workers', 'usage-stats', 'dist', 'worker.js'))
}
