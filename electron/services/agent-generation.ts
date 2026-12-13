import { isDeepStrictEqual } from 'node:util'
import type Database from 'better-sqlite3'
import type { AgentGenerationRound, AgentToolAction, AgentWorkflowRegistration, AgentAuthorBlueprintProposal, AgentDomainToolReceipt } from '../../src/shared/agent-generation'
import type { MainGenerationRunHandle } from '../../src/services/generation/generation-runtime'
import { GenerationRunRepository, textHash, type DurableGenerationRun, type RunBinding } from '../repositories/generation-run-repository'
import { GENERATION_LEDGER_UNREADABLE } from '../repositories/generation-ledger-admission'
import { inNonceChain, type GenerationClick } from '../repositories/generation-run-index'
import { normalizeAgentPlanningArguments } from '../../src/shared/agent-generation'

interface AgentHost {
  current(run: DurableGenerationRun, expected?: RunBinding): boolean
  capture(run: DurableGenerationRun): RunBinding
}
type ActionState = Pick<AgentToolAction, 'status' | 'observation' | 'workflow'> & { domainEffect?: AgentDomainToolReceipt; planningArguments?: Record<string, unknown> }
type StoredUsage = { agentActions?: Record<string, ActionState>; agentAuthorSelections?: Record<string, AgentAuthorBlueprintProposal[]>;
  agentSourceTransition?: { actionId: string; beforeHash: string; afterHash: string; binding: RunBinding } }

const agentRound = (click: GenerationClick) => click.operation === 'agent-round'

export class AgentGeneration {
  constructor(private readonly db: Database.Database, private readonly runs: GenerationRunRepository,
    private readonly projectId: string, private readonly host: AgentHost) {}

  private handle(run: DurableGenerationRun): MainGenerationRunHandle {
    return { projectId: run.binding.projectId, epoch: run.binding.epoch, rootActionId: run.rootActionId, runId: run.runId }
  }
  private navigation(run: DurableGenerationRun): { key: string; roundIndex: number } {
    const value = run.binding.sourceManifest?.agentSession as { key: string; roundIndex: number } | undefined
    if (!value || !/^[a-f0-9]{64}$/u.test(value.key) || !Number.isSafeInteger(value.roundIndex) || value.roundIndex < 0 || value.roundIndex >= 8)
      throw new Error('GENERATION_AGENT_NAVIGATION_INVALID')
    return value
  }
  private sessionRuns(key: string): DurableGenerationRun[] {
    return this.runs.recognizedRuns(inNonceChain(`agent:${key}`), binding => (binding.sourceManifest?.agentSession as { key?: unknown } | undefined)?.key === key,
      entry => entry.click ? [this.runs.get(entry.runId)] : [])
      .filter(run => run.binding.projectId === this.projectId && (run.binding.sourceManifest?.agentSession as { key?: unknown } | undefined)?.key === key)
      .sort((a, b) => this.navigation(a).roundIndex - this.navigation(b).roundIndex)
  }
  private actionId(attemptId: string, index: number): string { return `agent-tool:${attemptId}:${index}` }
  private sourcesCurrent(run: DurableGenerationRun): boolean {
    const rows = this.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=? ORDER BY rowid DESC').all(run.runId) as { usage_receipt_json: string | null }[]
    const transition = rows.map(row => (JSON.parse(row.usage_receipt_json ?? '{}') as StoredUsage).agentSourceTransition).find(Boolean)
    if (transition && textHash(JSON.stringify(transition.binding)) !== transition.afterHash) throw new Error('GENERATION_AGENT_EFFECT_BINDING_INVALID')
    return this.host.current(run, transition?.binding)
  }
  private round(run: DurableGenerationRun): AgentGenerationRound {
    const index = this.navigation(run).roundIndex
    const rows = this.db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE run_id=? ORDER BY rowid').all(run.runId) as { attempt_id: string; usage_receipt_json: string | null }[]
    if (rows.length > 1) throw new Error('GENERATION_AGENT_ROUND_AMBIGUOUS')
    const row = rows[0]
    if (!row) return { index, handle: this.handle(run), status: 'not-started', visibleText: '', protocolText: '', actions: [] }
    const receipt = this.runs.receipt(row.attempt_id)
    const usage = JSON.parse(row.usage_receipt_json ?? '{}') as StoredUsage
    const response = receipt.result?.usage?.agentResponse
    const complete = !!response && response.version === 1 && receipt.result?.finishReason === 'stop'
      && ['settled', 'unknown'].includes(receipt.attempt.status) && receipt.artifact?.text === response.visibleText
    if (!complete) return { index, handle: this.handle(run), attemptId: row.attempt_id,
      status: receipt.attempt.status === 'unknown' || receipt.attempt.status === 'dispatch-marked' || receipt.attempt.status === 'reserved' ? 'unknown' : 'incomplete',
      visibleText: receipt.artifact?.text ?? '', protocolText: '', actions: [] }
    let normalized = false
    const actions = response.toolCalls.map((call, callIndex): AgentToolAction => {
      const toolCallId = this.actionId(row.attempt_id, callIndex)
      let state = usage.agentActions?.[toolCallId]
      if (call.name === 'start_workflow' && ['generate_architecture', 'generate_blueprint'].includes(String(call.arguments.workflow)) && !state?.planningArguments && !state?.workflow && (!state || state.status === 'pending')) {
        const totalChapters = this.db.prepare("SELECT total_chapters FROM project_core WHERE id='main'").pluck().get() as number
        try {
          state = { ...state, status: state?.status ?? 'pending', planningArguments: normalizeAgentPlanningArguments(call.arguments, totalChapters) }
        } catch (error) {
          if (!(error instanceof Error) || !['GENERATION_PLANNING_RANGE_INVALID', 'GENERATION_PLANNING_TARGET_INVALID'].includes(error.message)) throw error
          state = { status: 'failed', observation: error.message }
        }
        usage.agentActions = { ...usage.agentActions, [toolCallId]: state }
        normalized = true
      }
      return { ref: { handle: this.handle(run), attemptId: row.attempt_id, toolCallId }, name: call.name, arguments: structuredClone(state?.planningArguments ?? call.arguments),
        status: state?.status ?? 'pending', ...(state?.observation !== undefined ? { observation: state.observation } : {}), ...(state?.workflow ? { workflow: state.workflow } : {}) }
    })
    if (normalized) this.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(usage), row.attempt_id)
    for (let index = 0; index < actions.length; index++) {
      const parent = actions[index]!
      if (parent.name !== 'propose_novel_config' || parent.status !== 'completed' || usage.agentActions?.[parent.ref.toolCallId]?.domainEffect?.kind !== 'config') continue
      const selected = usage.agentAuthorSelections?.[parent.ref.toolCallId] ?? []
      const followups = selected.map((proposal, selectionIndex): AgentToolAction => {
        const toolCallId = `${parent.ref.toolCallId}:author:${selectionIndex}`, state = usage.agentActions?.[toolCallId]
        return { ref: { ...parent.ref, toolCallId }, name: proposal.name, arguments: structuredClone(proposal.arguments), status: state?.status ?? 'pending',
          ...(state?.observation !== undefined ? { observation: state.observation } : {}) }
      })
      actions.splice(index + 1, 0, ...followups)
      index += followups.length
    }
    return { index, handle: this.handle(run), attemptId: row.attempt_id, status: 'completed', visibleText: response.visibleText,
      protocolText: [response.visibleText, ...response.toolCalls.map(call => `<tool_call>${JSON.stringify(call)}</tool_call>`)].filter(Boolean).join('\n'), actions }
  }
  private workflowRegistration(id: string): { action: AgentToolAction; run: DurableGenerationRun; registration: AgentWorkflowRegistration } {
    if (typeof id !== 'string' || !/^agent-workflow:[a-f0-9]{64}$/u.test(id)) throw new Error('GENERATION_AGENT_REGISTRATION_INVALID')
    const found = this.runs.recognizedRuns(agentRound, binding => binding.sourceManifest?.operation === 'agent-round').flatMap(run => {
      if (run.binding.projectId !== this.projectId) return []
      return this.round(run).actions.filter(action => action.workflow?.registrationId === id).map(action => ({ action, run, registration: action.workflow! }))
    })
    if (!found.length && this.runs.sealedClaims(click => click.projectId === this.projectId && click.operation === 'agent-round'))
      throw new Error(GENERATION_LEDGER_UNREADABLE)
    if (found.length !== 1) throw new Error('GENERATION_AGENT_REGISTRATION_MISSING')
    return found[0]!
  }
  withChildEffect<T>(handle: MainGenerationRunHandle, effect: () => T): T {
    if (!this.db.inTransaction) throw new Error('GENERATION_AGENT_TRANSACTION_REQUIRED')
    const child = this.runs.get(handle.runId)
    if (!isDeepStrictEqual(this.handle(child), handle)) throw new Error('GENERATION_AGENT_CHILD_NOT_AUTHORIZED')
    const id = child.binding.sourceManifest.agentWorkflowRegistrationId
    if (!id) return effect()
    const { action, run, registration } = this.workflowRegistration(String(id))
    if (!registration.childHandles.some(item => item.runId === child.runId) || child.rootActionId !== run.rootActionId
      || !this.sourcesCurrent(run)) throw new Error('GENERATION_AGENT_SOURCE_CHANGED')
    const projections = this.sessionRuns(this.navigation(run).key).map(target => {
      if (!this.sourcesCurrent(target)) throw new Error('GENERATION_AGENT_SOURCE_CHANGED')
      const attemptId = this.db.prepare('SELECT attempt_id FROM generation_attempts WHERE run_id=?').pluck().get(target.runId) as string | undefined
      if (!attemptId) throw new Error('GENERATION_AGENT_CHILD_EFFECT_ROUND_REQUIRED')
      return { target, attemptId, before: this.host.capture(target) }
    })
    const result = effect()
    for (const { target, attemptId, before } of projections) {
      const binding = this.host.capture(target)
      const row = this.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').get(attemptId) as { usage_receipt_json: string }
      const usage = JSON.parse(row.usage_receipt_json) as StoredUsage
      usage.agentSourceTransition = { actionId: `${action.ref.toolCallId}:${child.runId}`, beforeHash: textHash(JSON.stringify(before)), afterHash: textHash(JSON.stringify(binding)), binding }
      this.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(usage), attemptId)
    }
    return result
  }
}
