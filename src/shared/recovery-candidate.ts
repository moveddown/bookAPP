import { filledBlueprintBridge, type BlueprintBridge } from './blueprint-bridge-fields'

export type RecoveryCandidateStatus = 'pending' | 'continued' | 'discarded'

export interface RecoveryChapterSource extends BlueprintBridge {
  chapterNumber: number
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string[]
  suspenseHook?: string
  userGuidance?: string
}

export function recoveryChapterSource(source: RecoveryChapterSource): RecoveryChapterSource {
  return {
    chapterNumber: source.chapterNumber,
    title: source.title,
    role: source.role,
    purpose: source.purpose,
    keyEvents: source.keyEvents,
    characters: [...source.characters],
    suspenseHook: source.suspenseHook ?? '',
    userGuidance: source.userGuidance ?? '',
    ...filledBlueprintBridge(source),
  }
}

export interface RecoveryDraftSource {
  id: number
  version: number
}

export interface RecoveryCandidateRecordRequest {
  runId: string
  stepId: string
  projectId: string
  chapterNumber: number
  chapterTitle: string
  source: RecoveryChapterSource
  sourceDraft: RecoveryDraftSource | null
  visibleText: string
  failureCode: string
  failureReason: string
  replacesCandidateId?: string
}

export type RecoveryCandidateRecordInput = Omit<RecoveryCandidateRecordRequest, 'projectId'>

export interface RecoveryCandidate {
  candidateId: string
  runId: string
  stepId: string
  projectId: string
  chapterNumber: number
  chapterTitle: string
  sourceHash: string
  visibleText: string
  contentHash: string
  failureCode: string
  failureReason: string
  status: RecoveryCandidateStatus
  replacesCandidateId: string | null
  sourceCurrent: boolean
  createdAt: string
  resolvedAt: string | null
}
