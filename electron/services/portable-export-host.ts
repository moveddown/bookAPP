import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import * as electron from 'electron'

import { admitWholeLedgerOfOpenProject } from '../database'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import { withKnowledgeSourceGate } from './knowledge-source-gate'
import {
  claimStop,
  rehydrateExportError,
  serializeExportError,
  type HostToWorker,
  type PortableExportJob,
  type PortableExportWorkerData,
  type WorkerToHost,
} from './portable-export-job'
import {
  ProjectArchiveServiceError,
  assertPortableExportPaths,
  type ExportPortableProjectInput,
  type ExportPortableProjectReceipt,
} from './project-archive-service'

const WORKER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'portable-export-worker.js')

export interface PortableExportWorkerOptions {
  workerScript: string
  electronExports: string[]
}

export type PortableExportInWorkerInput = PortableExportJob
  & Pick<ExportPortableProjectInput, 'assertCurrentContext' | 'onProgress'>
  & { signal?: AbortSignal }

interface RunningExport {
  sourceProjectRoot: string
  stop(error: Error): void
  cleaned: Promise<void>
}

const running = new Set<RunningExport>()
const projectKey = (root: string) => process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root)

export async function exportPortableProjectInWorker(
  input: PortableExportInWorkerInput,
  { workerScript = WORKER_SCRIPT, electronExports = Object.keys(electron) }: Partial<PortableExportWorkerOptions> = {},
): Promise<ExportPortableProjectReceipt> {
  const { assertCurrentContext, onProgress, signal, ...job } = input
  signal?.throwIfAborted()
  assertPortableExportPaths(job)
  const runRoot = fs.mkdtempSync(path.join(path.resolve(job.attemptParentPath), '.pe-'))
  const commit = new Int32Array(new SharedArrayBuffer(4))
  const runIdentity = fs.lstatSync(runRoot, { bigint: true })
  let markCleaned!: () => void
  const entry: RunningExport = { sourceProjectRoot: projectKey(job.sourceProjectRoot), stop: () => {}, cleaned: new Promise(resolve => { markCleaned = resolve }) }
  let releaseGate: (() => void) | undefined
  let finished = false
  let onAbort: (() => void) | undefined
  let worker: Worker | undefined
  try {
    return await new Promise<ExportPortableProjectReceipt>((resolve, reject) => {
      const thread = worker = new Worker(workerScript, { workerData: { ...job, attemptRoot: runRoot, electronExports, commit } satisfies PortableExportWorkerData })
      const reply = (message: HostToWorker) => { if (!finished) thread.postMessage(message) }
      const fail = (error: Error) => { reject(error); void thread.terminate() }
      entry.stop = error => { if (claimStop(commit)) fail(error) }
      running.add(entry)
      onAbort = () => entry.stop(signal!.reason instanceof Error ? signal!.reason : new Error('PORTABLE_EXPORT_ABORTED'))
      signal?.addEventListener('abort', onAbort, { once: true })
      thread.on('message', (message: WorkerToHost) => {
        switch (message.type) {
          case 'progress':
            ignoreFailureSync('Portable export progress callback failed', () => onProgress?.(message.phase, message.round))
            return
          case 'context':
            void Promise.resolve()
              .then(() => assertCurrentContext(message.context, message.sourceProjectRoot))
              .then(result => result !== false, () => false)
              .then(ok => reply({ id: message.id, ok }))
            return
          case 'gate-enter':
            void withKnowledgeSourceGate(message.projectStorageRoot, () => new Promise<void>(release => {
              if (finished) return release()
              releaseGate = release
              reply({ id: message.id, ok: true })
            }))
            return
          case 'admit':
            if (finished) return
            try {
              admitWholeLedgerOfOpenProject(job.sourceProjectRoot)
              reply({ id: message.id, ok: true })
            } catch (error) {
              reply({ id: message.id, ok: false, error: serializeExportError(error) })
            }
            return
          case 'gate-exit':
            releaseGate?.()
            releaseGate = undefined
            return
          case 'done':
            resolve(message.receipt)
            return
          case 'failed':
            reject(rehydrateExportError(message.error))
        }
      })
      thread.once('error', error => {
        console.error('[portable-export] worker 出错', (error as Error).name, (error as NodeJS.ErrnoException).code)
        fail(new ProjectArchiveServiceError('PORTABLE_EXPORT_INTERRUPTED'))
      })
      thread.once('exit', () => reject(new ProjectArchiveServiceError('PORTABLE_EXPORT_INTERRUPTED')))
    })
  } finally {
    finished = true
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    await worker?.terminate()
    releaseGate?.()
    await removeRunRoot(runRoot, runIdentity)
    running.delete(entry)
    markCleaned()
  }
}

async function removeRunRoot(root: string, identity: fs.BigIntStats): Promise<void> {
  try {
    const actual = await fs.promises.lstat(root, { bigint: true })
    if (!actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== identity.dev || actual.ino !== identity.ino) return
    await removeDirectoryWithWindowsRetry(root)
  } catch (error) {
    console.warn('[portable-export] 临时目录没删掉', (error as NodeJS.ErrnoException).code)
  }
}

export async function stopPortableExports(sourceProjectRoot?: string): Promise<void> {
  const key = sourceProjectRoot === undefined ? undefined : projectKey(sourceProjectRoot)
  const matching = () => [...running].filter(entry => key === undefined || entry.sourceProjectRoot === key)
  for (let entries = matching(); entries.length > 0; entries = matching()) {
    for (const entry of entries) entry.stop(new ProjectArchiveServiceError('PORTABLE_CONTEXT_INVALID'))
    await Promise.all(entries.map(entry => entry.cleaned))
  }
}

export function portableExportsRunning(): number {
  return running.size
}
