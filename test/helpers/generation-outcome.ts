import { createHash } from 'node:crypto'
import type { GenerationAttemptReceipt, GenerationOutcome } from '../../src/services/generation/generation-harness'

export function fixtureArtifact(attempt: number, content: string): GenerationAttemptReceipt['visibleArtifact'] {
  return {
    artifactId: `fixture-artifact:${attempt}`, attemptId: `fixture-attempt:${attempt}`,
    revision: content.length ? 1 : 0, textHash: createHash('sha256').update(content).digest('hex'),
  }
}

export function fixtureGenerationOutcome(content: string, details: Omit<GenerationAttemptReceipt, 'visibleArtifact'>): GenerationOutcome {
  const { finishReason } = details
  const receipt = { ...details, visibleArtifact: fixtureArtifact(details.budget.attempt, content) }
  return finishReason === 'stop'
    ? { status: 'completed', content, finishReason, receipt }
    : { status: 'incomplete', content, finishReason, receipt }
}
