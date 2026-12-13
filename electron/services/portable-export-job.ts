import { createRequire } from 'node:module'
import path from 'node:path'
import type { MessagePort } from 'node:worker_threads'

import type { DamagedReviewCycle } from '../../src/shared/damaged-review-cycle'
import type { PortableExportPhase, ProjectSessionContext } from '../../src/shared/ipc-channels'
import { CANONICAL_PROJECT_DATABASE, CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { SchemaMigrationError } from '../migrations/registry'
import { ledgerNeedsAdmission } from '../repositories/generation-ledger-admission'
import { PortableProjectArchiveError, type PortableProjectArchiveErrorCode } from './portable-project-archive'
import { createPortableProjectAssetProvider } from './portable-project-assets'
import {
  ProjectArchiveServiceError,
  exportPortableProject,
  type ExportPortableProjectReceipt,
  type ProjectArchiveServiceErrorCode,
} from './project-archive-service'

export interface PortableExportJob {
  sourceProjectRoot: string
  projectSession: ProjectSessionContext
  targetArchivePath: string
  attemptParentPath: string
  snapshotGeneration?: string
  now?: string
}

export interface PortableExportWorkerData extends PortableExportJob {
  attemptRoot: string
  electronExports: string[]
  commit: Int32Array
}

const OPEN = 0
const PUBLISHING = 1
const STOPPED = 2

export function claimPublish(commit: Int32Array): boolean {
  return Atomics.compareExchange(commit, 0, OPEN, PUBLISHING) !== STOPPED
}

export function claimStop(commit: Int32Array): boolean {
  return Atomics.compareExchange(commit, 0, OPEN, STOPPED) !== PUBLISHING
}

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

function sourceLedgerNeedsAdmission(sourceProjectRoot: string): boolean {
  try {
    const db = new Database(path.join(sourceProjectRoot, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE), { readonly: true, fileMustExist: true })
    try { return ledgerNeedsAdmission(db, 'whole') } finally { db.close() }
  } catch { return true }
}

export type SerializedExportError =
  | { kind: 'archive-service'; code: ProjectArchiveServiceErrorCode }
  | { kind: 'archive'; code: PortableProjectArchiveErrorCode }
  | { kind: 'schema'; code: string; damagedReviewCycle?: DamagedReviewCycle }
  | { kind: 'error'; message: string; code?: string; path?: string }

export type WorkerToHost =
  | { type: 'progress'; phase: PortableExportPhase; round: number }
  | { type: 'context'; id: number; context: ProjectSessionContext; sourceProjectRoot: string }
  | { type: 'gate-enter'; id: number; projectStorageRoot: string }
  | { type: 'gate-exit' }
  | { type: 'admit'; id: number }
  | { type: 'done'; receipt: ExportPortableProjectReceipt }
  | { type: 'failed'; error: SerializedExportError }

export interface HostToWorker { id: number; ok: boolean; error?: SerializedExportError }

type HostQuestion<T = Extract<WorkerToHost, { id: number }>> = T extends unknown ? Omit<T, 'id'> : never

export function serializeExportError(error: unknown): SerializedExportError {
  if (error instanceof ProjectArchiveServiceError) return { kind: 'archive-service', code: error.code }
  if (error instanceof PortableProjectArchiveError) return { kind: 'archive', code: error.code }
  if (error instanceof SchemaMigrationError) return { kind: 'schema', code: error.code, damagedReviewCycle: error.damagedReviewCycle }
  const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown }
  return {
    kind: 'error',
    message: error instanceof Error ? error.message : String(error),
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof path === 'string' ? { path } : {}),
  }
}

export function rehydrateExportError(error: SerializedExportError): Error {
  switch (error.kind) {
    case 'archive-service': return new ProjectArchiveServiceError(error.code)
    case 'archive': return new PortableProjectArchiveError(error.code)
    case 'schema': return new SchemaMigrationError(error.code, error.damagedReviewCycle)
    case 'error': return Object.assign(new Error(error.message), { code: error.code, path: error.path })
  }
}

export async function runPortableExportJob(port: MessagePort, job: PortableExportJob & { attemptRoot: string }, commit: Int32Array): Promise<void> {
  const post = (message: WorkerToHost) => port.postMessage(message)
  const waiting = new Map<number, (reply: HostToWorker) => void>()
  let nextId = 0
  const onReply = (reply: HostToWorker) => { waiting.get(reply.id)?.(reply); waiting.delete(reply.id) }
  port.on('message', onReply)
  const ask = (message: HostQuestion) => new Promise<HostToWorker>(resolve => {
    const id = ++nextId
    waiting.set(id, resolve)
    post({ ...message, id } as WorkerToHost)
  })
  try {
    const receipt = await exportPortableProject({
      sourceProjectRoot: job.sourceProjectRoot,
      projectSession: job.projectSession,
      targetArchivePath: job.targetArchivePath,
      attemptParentPath: job.attemptParentPath,
      attemptRoot: job.attemptRoot,
      snapshotGeneration: job.snapshotGeneration,
      now: job.now === undefined ? undefined : () => new Date(job.now!),
      assets: createPortableProjectAssetProvider(),
      assertCurrentContext: async (context, sourceProjectRoot) => (await ask({ type: 'context', context: { ...context }, sourceProjectRoot })).ok,
      async withSourceGate(projectStorageRoot, operation) {
        await ask({ type: 'gate-enter', projectStorageRoot })
        try { return await operation() } finally { post({ type: 'gate-exit' }) }
      },
      async admitSourceLedger(sourceProjectRoot) {
        if (!sourceLedgerNeedsAdmission(sourceProjectRoot)) return
        const { error } = await ask({ type: 'admit' })
        if (error) throw rehydrateExportError(error)
      },
      onProgress: (phase, round) => post({ type: 'progress', phase, round }),
      beforePublish() {
        if (!claimPublish(commit)) throw new ProjectArchiveServiceError('PORTABLE_CONTEXT_INVALID')
      },
    })
    post({ type: 'done', receipt })
  } catch (error) {
    post({ type: 'failed', error: serializeExportError(error) })
  } finally {
    port.off('message', onReply)
  }
}
