import type Database from 'better-sqlite3'
import { isDeepStrictEqual } from 'node:util'
import type { FinalizationGenerationEffect, FinalizationGenerationSlot } from '../../src/shared/finalization-generation'
import type { FinalizedCharacterArtifact } from '../../src/shared/finalized-character-generation'
import type { MainGenerationRunHandle } from '../../src/services/generation/generation-runtime'
import type { GenerationTask } from '../../src/services/generation/generation-harness'
import { GenerationRunRepository, textHash, type DurableGenerationRun } from '../repositories/generation-run-repository'
import { runIndexOf } from '../repositories/generation-run-index'
import { finalizationSlotClick, finalizationSlotKey, readFinalizationGenerationContext, finalizationNotesBaseline } from './finalization-generation-source'
import { SummaryRepository } from '../repositories/summary-repository'
import { BlueprintRepository } from '../repositories/blueprint-repository'
import { parseDependencies } from '../repositories/draft-repository'
import { reopenedFinal } from '../../src/shared/chapter-reopen'
import { buildFinalizedContinuityFacts } from '../../src/shared/finalized-continuity-facts'
import { proveFinalizedCharacterGeneration } from './finalized-character-generation-proof'
import type { CharacterProposalService } from './character-proposal-service'

function notesGeneratedAlongReopenChain(db: Database.Database, draftId: number, chapterNumber: number): string | undefined {
  const notesOf = db.prepare("SELECT chapter_notes FROM summary_snapshots WHERE draft_id=? AND trim(chapter_notes)<>''").pluck()
  const dependenciesOf = db.prepare('SELECT source_dependencies FROM drafts WHERE id=?').pluck()
  const seen = new Set<number>()
  for (let id: number | undefined = draftId; id !== undefined && !seen.has(id);) {
    seen.add(id)
    const notes = notesOf.get(id) as string | undefined
    if (notes !== undefined) return notes
    id = reopenedFinal({ chapterNumber, sourceDependencies: parseDependencies(dependenciesOf.get(id)).dependencies })?.draftId
  }
  return undefined
}
interface SavedEffect { version: 1; artifact: FinalizedCharacterArtifact; contextHash: string; receipt: FinalizationGenerationEffect; receiptHash: string }
export class FinalizationGeneration {
  constructor(private readonly db: Database.Database, private readonly runs: GenerationRunRepository, private readonly projectId: string, private readonly characters: CharacterProposalService,
    private readonly transferOrigin: () => string | undefined = () => undefined) {}
  find(slot: FinalizationGenerationSlot): DurableGenerationRun | undefined {
    const key = finalizationSlotKey(slot), nonce = `finalization:${key}`
    if (this.runs.sealedClaims(click => click.projectId === this.projectId && (click.uiActionNonce === nonce || click.uiActionNonce.startsWith(`${nonce}:retry:`)))) throw new Error('GENERATION_LEDGER_UNREADABLE')
    const slotClick = finalizationSlotClick(slot)
    const { hits, unidentified } = runIndexOf(this.db).lookup(click => click.projectId === this.projectId && slotClick(click))
    if (unidentified.some(entry => this.runs.get(entry.runId).binding.sourceManifest?.finalizationGenerationSlotKey === key))
      throw new Error('GENERATION_FINALIZATION_SLOT_CONFLICT')
    let previous: DurableGenerationRun | undefined
    for (const entry of hits) {
      const run = this.runs.get(entry.runId)
      if (!isDeepStrictEqual(readFinalizationGenerationContext(run).slot, slot)
        || previous && (this.effectInForce(previous) || entry.click!.uiActionNonce !== `finalization:${key}:retry:${previous.runId}`))
        throw new Error('GENERATION_FINALIZATION_SLOT_CONFLICT')
      previous = run
    }
    return previous
  }
  retryable(run: DurableGenerationRun): boolean {
    if (this.effectInForce(run)) return false
    const context = readFinalizationGenerationContext(run), budget = this.runs.budget(run.rootActionId)
    if (budget.attempts.some(attempt => ['reserved', 'dispatch-marked'].includes(attempt.status))) return false
    return budget.root.status === 'cancelled' || this.sealedEffect(run) !== undefined || context.slot.stepKey === 'chapter_notes'
      && !isDeepStrictEqual(finalizationNotesBaseline(this.db, context.slot), context.notesBaseline)
  }
  require(handle: MainGenerationRunHandle): DurableGenerationRun {
    if (!handle || Object.keys(handle).some(key => !['projectId', 'epoch', 'rootActionId', 'runId'].includes(key))) throw new Error('GENERATION_RUN_IDENTITY_MISMATCH')
    const run = this.runs.get(handle.runId), context = readFinalizationGenerationContext(run)
    if (handle.projectId !== this.projectId || run.binding.projectId !== this.projectId || handle.rootActionId !== run.rootActionId
      || handle.epoch !== run.binding.epoch && handle.epoch !== context.identity.epoch) throw new Error('GENERATION_RUN_IDENTITY_MISMATCH')
    return run
  }
  task(run: DurableGenerationRun): GenerationTask {
    readFinalizationGenerationContext(run)
    const task = run.binding.sourceManifest.finalizationGenerationTask as GenerationTask | undefined
    if (!task || textHash(JSON.stringify(task)) !== run.binding.sourceManifest.finalizationGenerationTaskHash) throw new Error('GENERATION_FINALIZATION_TASK_INVALID')
    return structuredClone(task)
  }
  artifact(run: DurableGenerationRun, ref: FinalizedCharacterArtifact) {
    if (!ref || Object.keys(ref).some(key => !['artifactId', 'revision', 'textHash'].includes(key))) throw new Error('GENERATION_FINALIZATION_ARTIFACT_INVALID')
    const row = this.db.prepare('SELECT run_id,attempt_id,status FROM generation_artifacts WHERE artifact_id=?').get(ref.artifactId) as { run_id: string; attempt_id: string; status: string } | undefined
    if (!row || row.run_id !== run.runId || row.status === 'discarded') throw new Error('GENERATION_FINALIZATION_ARTIFACT_INVALID')
    const receipt = this.runs.receipt(row.attempt_id), artifact = receipt.artifact
    if (!artifact || artifact.revision !== ref.revision || artifact.textHash !== ref.textHash || textHash(artifact.text) !== ref.textHash || !artifact.text.trim()
      || receipt.failureCode || !['settled', 'unknown'].includes(receipt.attempt.status) || receipt.result?.finishReason !== 'stop') throw new Error('GENERATION_FINALIZATION_ARTIFACT_INVALID')
    return { artifact, attemptId: row.attempt_id, receipt }
  }
  effectInForce(run: DurableGenerationRun): FinalizationGenerationEffect | undefined {
    const sealed = this.sealedEffect(run), context = readFinalizationGenerationContext(run)
    return sealed?.stepKey === 'chapter_notes'
      && SummaryRepository.currentNotesGeneration(context.slot.source.draftId, this.db) !== context.identity.projectionGeneration ? undefined : sealed
  }
  private sealedEffect(run: DurableGenerationRun): FinalizationGenerationEffect | undefined {
    const context = readFinalizationGenerationContext(run)
    const rows = this.db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE run_id=? ORDER BY rowid').all(run.runId) as { attempt_id: string; usage_receipt_json: string }[]
    const effects = rows.map(row => ({ attemptId: row.attempt_id, effect: JSON.parse(row.usage_receipt_json).finalizationEffect as SavedEffect | undefined })).filter(item => !!item.effect)
    if (effects.length > 1) throw new Error('GENERATION_FINALIZATION_EFFECT_INVALID')
    const saved = effects[0]?.effect
    if (!saved) return undefined
    if (this.artifact(run, saved.artifact).attemptId !== effects[0].attemptId) throw new Error('GENERATION_FINALIZATION_EFFECT_INVALID')
    if (saved.version !== 1 || saved.contextHash !== textHash(JSON.stringify(context)) || saved.receipt?.stepKey !== context.slot.stepKey || saved.receipt.success !== true
      || textHash(JSON.stringify(saved.receipt)) !== saved.receiptHash) throw new Error('GENERATION_FINALIZATION_EFFECT_INVALID')
    if (saved.receipt.stepKey === 'character_cards') {
      const proof = proveFinalizedCharacterGeneration(this.db, this.runs, this.projectId,
        { projectId: this.projectId, epoch: run.binding.epoch, rootActionId: run.rootActionId, runId: run.runId }, saved.artifact)
      if (saved.receipt.proposalBatchId) {
        const batch = this.characters.read(saved.receipt.proposalBatchId)
        if (!isDeepStrictEqual(batch.source, { kind: 'finalized-generation', handle: proof.sourceHandle, artifact: saved.artifact })) throw new Error('GENERATION_FINALIZATION_EFFECT_INVALID')
      }
    }
    return structuredClone(saved.receipt)
  }
  assertMutable(run: DurableGenerationRun): void {
    if (!run.binding.sourceManifest.finalizationGenerationContext) return
    if (this.sealedEffect(run)) throw new Error('GENERATION_FINALIZATION_EFFECT_SEALED')
    if (this.find(readFinalizationGenerationContext(run).slot)?.runId !== run.runId) throw new Error('GENERATION_FINALIZATION_SUPERSEDED')
  }
  commit(handle: MainGenerationRunHandle, reference: FinalizedCharacterArtifact, characters: CharacterProposalService, assertSources: (run: DurableGenerationRun) => void): FinalizationGenerationEffect {
    return this.db.transaction(() => {
      const run = this.require(handle), context = readFinalizationGenerationContext(run), proof = this.artifact(run, reference)
      const usage = JSON.parse(this.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(proof.attemptId) as string) as Record<string, unknown>
      const saved = this.sealedEffect(run)
      if (saved) {
        if (!isDeepStrictEqual((usage.finalizationEffect as SavedEffect | undefined)?.artifact, reference)) throw new Error('GENERATION_FINALIZATION_EFFECT_CONFLICT')
        return saved
      }
      this.assertMutable(run)
      assertSources(run)
      let receipt: FinalizationGenerationEffect
      if (context.slot.stepKey === 'chapter_notes') {
        if (!isDeepStrictEqual(finalizationNotesBaseline(this.db, context.slot), context.notesBaseline)) throw new Error('GENERATION_FINALIZATION_NOTES_CHANGED')
        const chapterNotes = proof.artifact.text.trim(), { source } = context.slot
        const facts = buildFinalizedContinuityFacts(source.chapterNumber, chapterNotes, context.identity.content, context.chapterEntities, context.identity)
        const notesLastGenerated = notesGeneratedAlongReopenChain(this.db, source.draftId, source.chapterNumber)
        const blueprintNotes = context.notesBaseline.blueprint.notes
        const authorEditedBlueprintNotes = notesLastGenerated !== undefined && blueprintNotes.trim() !== '' && blueprintNotes !== notesLastGenerated
        SummaryRepository.saveFinalizedContinuity({ draftId: source.draftId, chapterNumber: source.chapterNumber, source, chapterNotes, facts, projectionGeneration: context.identity.projectionGeneration }, this.db)
        const blueprintUpdated = !authorEditedBlueprintNotes && BlueprintRepository.updateNotes(source.chapterNumber, chapterNotes, this.db)
        receipt = { success: true, stepKey: 'chapter_notes', chapterNotes, factCount: facts.length, blueprintUpdated }
      } else {
        const characterProof = proveFinalizedCharacterGeneration(this.db, this.runs, this.projectId, handle, reference)
        const applied = SummaryRepository.commitFinalizedCharacterStates(characterProof.context, characterProof.response, this.db, this.transferOrigin())
        const batch = characterProof.response.unresolved.some(item => item.displayName.trim())
          ? characters.stage({ kind: 'finalized-generation', handle: characterProof.currentHandle, artifact: reference }) : undefined
        receipt = { success: true, stepKey: 'character_cards', ...applied, unresolved: structuredClone(characterProof.response.unresolved), ...(batch ? { proposalBatchId: batch.proposalBatchId } : {}) }
      }
      const effect: SavedEffect = { version: 1, artifact: structuredClone(reference), contextHash: textHash(JSON.stringify(context)), receipt, receiptHash: textHash(JSON.stringify(receipt)) }
      this.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify({ ...usage, finalizationEffect: effect }), proof.attemptId)
      return structuredClone(receipt)
    }).immediate()
  }
}
