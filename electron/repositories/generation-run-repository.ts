import { parsePlanningTargetUnits, DEFAULT_PLANNING_TARGET_UNITS } from '../../src/shared/plot-outline-contract';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ProviderReasoningDirective } from '../../src/shared/reasoning-types';
import type { VisibleCompositionReceipt, VisibleCompositionAlgorithm, DirectoryGenerationProgress, DirectoryGenerationCatalog, BlueprintRecoveryDiagnostic, PlanningContinuationReceipt, BlueprintAuthorEditReceipt, GenerationAuthorInput } from '../../src/shared/generation-owner-contract';
import { composeVisibleContinuation, VISIBLE_CONTINUATION_VERSION } from '../../src/shared/visible-continuation';
import { composeDraftVisibleContinuation, DRAFT_CONDENSE_PURPOSE, isDraftVisibleTextVersion, sanitizeDraftText } from '../../src/shared/draft-visible-text';
import { DRAFT_RECONCILE_PURPOSE } from '../../src/shared/draft-reconciliation';
import { DRAFT_SHORT_OUTLINE_PURPOSE } from '../../src/shared/draft-short-outline';
import { countDraftUnits, draftTargetUnitRange } from '../../src/shared/draft-units';
import { getProjectDb } from '../database';
import { GENERATION_LEDGER_UNREADABLE, UNSETTLED_ROOTS, isLedgerUnreadable, parseLedgerObject, readableLedgerJson } from './generation-ledger-admission';
import { clickOfOpenKey, clickOfRootKey, runIndexOf, type GenerationClick, type RunIndexEntry } from './generation-run-index';
const byOrder = (a: RunIndexEntry, b: RunIndexEntry) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0;
import type { PortableRuntimeFreezeTable } from '../services/portable-runtime-freeze';
import { assertReservation, assertAttemptTransition, rootActionIdempotencyKey, type RootAction, type RootBudget, type PhysicalAttempt, type VisibleArtifact, type ProviderUsagePolicy } from '../../src/shared/generation-contract';
import { isContentHash, sameProjectEpoch, type FrozenInputFingerprint, type SourceRef, type ProjectEpoch } from '../../src/shared/source-ref';
import { PLOT_OUTLINE_PROTOCOL, plotOutlinePolicy, plotOutlineExpected, plotOutlineConfirmedPrefix, plotOutlineSourceInvalid, derivePlotOutlineCursor, parsePlotOutlinePurpose, plotOutlinePurpose, validPlotOutlineEntry, joinPlotOutlineEntries, plotOutlineRequestContract, type PlotOutlineProgress, type PlotOutlineAuthorEditReceipt, type PlotOutlineRange } from '../../src/shared/plot-outline-contract';
export interface RunBinding extends ProjectEpoch {
    fingerprint: FrozenInputFingerprint;
    contextSnapshotId: string;
    sourceManifest: Readonly<Record<string, unknown>>;
    sourceRefs: readonly SourceRef[];
}
export interface OpenGenerationRunRequest extends RunBinding {
    operation: string;
    uiActionNonce: string;
    frozenInputHash: string;
    budget: RootBudget;
    parentRootActionId?: string;
}
export interface RunIdentity {
    runId: string;
    rootActionId: string;
    status: string;
    projectId: string | undefined;
    epoch: string | undefined;
    operation: string | undefined;
    batchId: string | null;
    batchRoot: boolean;
}
export interface DurableGenerationRun {
    runId: string;
    rootActionId: string;
    binding: RunBinding;
    status: string;
}
export interface CharacterRosterBudget {
    manifestArtifactId: string;
    characters: number;
    budget: RootBudget;
}
export interface GenerationBudgetReceipt {
    root: RootAction;
    policy: RootBudget;
    activeElapsedMs: number;
    attempts: PhysicalAttempt[];
    blockedCode: string | null;
}
export interface GenerationUsageReceipt {
    policy: ProviderUsagePolicy;
    inputTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    actualTokens?: number;
    trusted: boolean;
    agentResponse?: { version: 1; visibleText: string; toolCalls: { name: string; arguments: Record<string, unknown> }[] };
}
export interface GenerationExecutionReceipt {
    diagnostics?: import('../../src/shared/generation-contract').GenerationTransportDiagnostics;
    budgetDecision?: import('../../src/services/generation/task-budget-planner').TaskBudgetDecision;
    run: DurableGenerationRun;
    attempt: PhysicalAttempt;
    artifact: VisibleArtifact | null;
    budget: GenerationBudgetReceipt;
    result: {
        finishReason: string | null;
        usage: GenerationUsageReceipt | null;
    } | null;
    unsavedTail?: string;
    failureCode?: string;
}
type BlueprintRecoveryRead =
    | { kind: 'available'; progress: DirectoryGenerationProgress[]; authorEdit: BlueprintAuthorEditReceipt | null; predecessor: DirectoryGenerationProgress | null }
    | { kind: 'retired' | 'invalid'; diagnostic: BlueprintRecoveryDiagnostic };
interface DirectoryProgressRow { run_id: string; usage_receipt_json: string }
interface ReceiptRow {
    attempt_id: string; run_id: string; ordinal: number; attempt_json: string; usage_receipt_json: string;
    artifact_id: string | null; artifact_run_id: string | null; artifact_json: string | null; revision: number | null; artifact_status: string | null;
}
interface ReceiptUsage {
    purpose?: string;
    artifactIdentity?: Pick<VisibleArtifact, 'artifactId' | 'epoch' | 'fingerprint'>;
    result?: NonNullable<GenerationExecutionReceipt['result']> & Pick<GenerationExecutionReceipt, 'diagnostics' | 'failureCode'>;
    budgetDecision?: GenerationExecutionReceipt['budgetDecision'];
}
interface GenerationRead {
    run: DurableGenerationRun; budget: GenerationBudgetReceipt; rows: ReceiptRow[];
    artifacts: Map<string, ReceiptRow>;
    receipt: (attemptId: string) => { receipt: GenerationExecutionReceipt; usage: ReceiptUsage };
}
const receiptSelect = `SELECT t.attempt_id,t.run_id,t.rowid AS ordinal,t.attempt_json,
    json_object('purpose',json_extract(t.usage_receipt_json,'$.purpose'),
        'artifactIdentity',json_extract(t.usage_receipt_json,'$.artifactIdentity'),
        'result',json_extract(t.usage_receipt_json,'$.result'),
        'budgetDecision',json_extract(t.usage_receipt_json,'$.budgetDecision')) AS usage_receipt_json,
    a.artifact_id,a.run_id AS artifact_run_id,a.artifact_json,a.revision,a.status AS artifact_status
    FROM generation_attempts t LEFT JOIN generation_artifacts a ON a.attempt_id=t.attempt_id`;
export const textHash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
export const UNSEALED_ROOT = `blocked_code IS NOT '${GENERATION_LEDGER_UNREADABLE}'`;
const encode = (value: unknown): string => JSON.stringify(value);
const authorEffectPath = '$."$runEffects"';
function fail(code: string): never { throw new Error(code); }
const completeHandle = (handle: DirectoryGenerationProgress['sourceHandle']) => handle && typeof handle === 'object'
    && Object.keys(handle).length === 4 && ['projectId', 'epoch', 'rootActionId', 'runId'].every(key => typeof handle[key as keyof typeof handle] === 'string' && handle[key as keyof typeof handle].trim());
function binding(request: RunBinding): RunBinding {
    if (!request.sourceManifest || typeof request.sourceManifest !== 'object' || Array.isArray(request.sourceManifest) || !Object.keys(request.sourceManifest).length || !request.projectId || !request.epoch || !request.contextSnapshotId || Object.keys(request.fingerprint).length !== 9
        || ['chapterBriefHash', 'authorGuidanceHash', 'dependencyHash', 'contextSnapshotHash', 'templateHash', 'skillSnapshotHash', 'modelLeaseRevision', 'policyHash', 'outputContractHash'].some(key => !isContentHash(request.fingerprint[key as keyof FrozenInputFingerprint]))
        || request.sourceRefs.some(ref => !sameProjectEpoch(ref, request) || !ref.sourceId || !isContentHash(ref.contentHash) || !Number.isSafeInteger(ref.revision) || ref.revision < 0))
        fail('GENERATION_BINDING_INVALID');
    return JSON.parse(encode({ projectId: request.projectId, epoch: request.epoch, fingerprint: request.fingerprint, contextSnapshotId: request.contextSnapshotId, sourceManifest: request.sourceManifest, sourceRefs: request.sourceRefs }));
}
function splitStoredBinding(json: unknown): { frozen: RunBinding; records: Record<string, unknown> } {
    const entries = Object.entries(parseLedgerObject(json) ?? fail(GENERATION_LEDGER_UNREADABLE));
    return { frozen: Object.fromEntries(entries.filter(([key]) => !key.startsWith('$'))) as unknown as RunBinding,
        records: Object.fromEntries(entries.filter(([key]) => key.startsWith('$'))) };
}
export class GenerationRunRepository {
    private readonly database: Database.Database | null;
    constructor(getDb: () => Database.Database | null = getProjectDb, private readonly now: () => number = Date.now,
        private readonly isFrozen: (table: PortableRuntimeFreezeTable, recordId: string) => boolean = () => false) {
        this.database = getDb();
    }
    private db(): Database.Database {
        if (!this.database?.open) fail('GENERATION_DATABASE_NOT_READY');
        return this.database;
    }
    private transaction<T>(fn: () => T): T { return this.db().transaction(fn).immediate(); }
    get(runId: string): DurableGenerationRun {
        const row = this.db().prepare('SELECT * FROM generation_runs WHERE run_id=?').get(runId) as {
            run_id: string;
            root_action_id: string;
            binding_json: unknown;
            status: string;
        } | undefined;
        if (!row)
            fail('GENERATION_RUN_MISSING');
        this.assertUnsealed(row.root_action_id);
        return { runId: row.run_id, rootActionId: row.root_action_id, binding: splitStoredBinding(row.binding_json).frozen, status: row.status };
    }
    readableRun(runId: string): DurableGenerationRun | undefined {
        try { return this.get(runId); }
        catch (error) {
            if (isLedgerUnreadable(error)) return undefined;
            throw error;
        }
    }
    runIdentity(runId: string): RunIdentity | undefined {
        const row = this.db().prepare(`SELECT root_action_id AS rootActionId, status, ${readableLedgerJson('binding_json')} AS ok, json_extract(CASE WHEN ${readableLedgerJson('binding_json')} THEN binding_json END,
            '$.projectId','$.epoch','$.sourceManifest.operation','$.sourceManifest.batchId','$.sourceManifest.batchIntent') AS identity FROM generation_runs WHERE run_id=?`).get(runId) as
            { rootActionId: string; status: string; ok: number; identity: string | null } | undefined;
        if (!row?.ok || this.sealed(row.rootActionId)) return undefined;
        const [projectId, epoch, operation, batchId, batchIntent] = JSON.parse(row.identity ?? '[]') as unknown[];
        const text = (value: unknown) => typeof value === 'string' ? value : undefined;
        return { runId, rootActionId: row.rootActionId, status: row.status, projectId: text(projectId), epoch: text(epoch), operation: text(operation),
            batchId: text(batchId) ?? null, batchRoot: Boolean(batchIntent) };
    }
    recognizedRuns(matches: (click: GenerationClick) => boolean, recognize: (binding: RunBinding) => boolean,
        unreadable: (entry: RunIndexEntry) => DurableGenerationRun[] = () => []): DurableGenerationRun[] {
        const { hits, unidentified } = runIndexOf(this.db()).lookup(matches);
        return [...hits, ...unidentified].sort(byOrder).flatMap(entry => {
            const run = this.readableRun(entry.runId);
            if (!run) return unreadable(entry);
            return entry.click !== undefined || recognize(run.binding) ? [run] : [];
        });
    }
    runsOfOperation(operation: string, projectId?: string): string[] {
        const { hits, unidentified } = runIndexOf(this.db()).lookup(click => click.operation === operation && (projectId === undefined || click.projectId === projectId));
        const recognized = unidentified.filter(entry => {
            const binding = this.readableRun(entry.runId)?.binding;
            return binding?.sourceManifest?.operation === operation && (projectId === undefined || binding.projectId === projectId);
        });
        return [...hits.filter(entry => !entry.sealed), ...recognized].sort(byOrder).map(entry => entry.runId);
    }
    private bindingAt(runId: string, path: string): { type: string | null; value: unknown } | undefined {
        const row = this.db().prepare(`SELECT ${readableLedgerJson('binding_json')} AS ok, json_type(CASE WHEN ${readableLedgerJson('binding_json')} THEN binding_json END,?) AS type,
            json_extract(CASE WHEN ${readableLedgerJson('binding_json')} THEN binding_json END,?) AS value FROM generation_runs WHERE run_id=?`).get(path, path, runId) as { ok: number; type: string | null; value: unknown } | undefined;
        if (row && !row.ok) fail(GENERATION_LEDGER_UNREADABLE);
        return row;
    }
    private replaceFrozenBinding(runId: string, frozen: RunBinding): void {
        const { records } = splitStoredBinding(this.db().prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(runId) as string);
        this.db().prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?').run(encode({ ...frozen, ...records }), runId);
    }
    private authorEditedRoot(rootId: string): boolean {
        return this.anyInTree(rootId, authorEffectPath);
    }
    private sealed(rootId: string): boolean {
        return this.db().prepare('SELECT blocked_code FROM generation_roots WHERE root_action_id=?').pluck().get(rootId) === GENERATION_LEDGER_UNREADABLE;
    }
    private assertUnsealed(rootId: string): void {
        if (this.sealed(rootId)) fail(GENERATION_LEDGER_UNREADABLE);
    }
    hasSealedRoot(): boolean {
        return !!this.db().prepare(`SELECT 1 FROM generation_roots WHERE NOT (${UNSEALED_ROOT}) LIMIT 1`).get();
    }
    sealedClaims(claims: (click: GenerationClick, root: GenerationClick | undefined) => boolean): boolean {
        const rows = this.db().prepare(`SELECT g.root_action_id AS root_id,g.idempotency_key AS root_key,r.open_key FROM generation_roots g LEFT JOIN generation_runs r ON r.root_action_id=g.root_action_id
            WHERE NOT (g.${UNSEALED_ROOT})`).all() as { root_id: string | null; root_key: string; open_key: string | null }[];
        return rows.some(row => {
            const root = clickOfRootKey(row.root_key);
            const unclaimable = row.root_id === null && root === undefined;
            if (unclaimable) return false;
            return [root, ...(row.open_key === null ? [] : [clickOfOpenKey(row.open_key)])].some(click => click === undefined || claims(click, root));
        });
    }
    assertPlotOutlineWritable(runId: string): void {
        if (this.isPrivatePlanningHistory(runId)) fail('GENERATION_PLANNING_HISTORY_READ_ONLY');
        if (this.authorEditedRoot(this.get(runId).rootActionId)) fail('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED');
    }
    isPrivatePlanningHistory(runId: string): boolean {
        const rootId = this.db().prepare('SELECT root_action_id FROM generation_runs WHERE run_id=?').pluck().get(runId) as string | undefined;
        return rootId !== undefined && this.anyInTree(rootId, '$.sourceManifest.policy.planning.outlineProtocol', 'chapter-parts-v2');
    }
    private anyInTree(rootId: string, path: string, equals?: string): boolean {
        const found = this.db().prepare(`SELECT max(CASE WHEN NOT ${readableLedgerJson('binding_json')} THEN 2
            WHEN @equals IS NULL AND json_type(binding_json,@path) IS NOT NULL OR json_extract(binding_json,@path)=@equals THEN 1 ELSE 0 END)
            FROM generation_runs WHERE root_action_id=@root`).pluck().get({ path, equals: equals ?? null, root: rootId }) as number | null;
        if (found === 2) fail(GENERATION_LEDGER_UNREADABLE);
        return found === 1;
    }
    plotOutlineAuthorEditReceipt(runId: string, operationId: string, committedRange: PlotOutlineRange, synopsisHash: string): PlotOutlineAuthorEditReceipt {
        const run = this.get(runId), policy = plotOutlinePolicy(run.binding.sourceManifest);
        if (!policy || !committedRange || !/^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/u.test(operationId) || !isContentHash(synopsisHash)
            || committedRange.from !== policy.range.from || !Number.isSafeInteger(committedRange.to)
            || committedRange.to < committedRange.from || committedRange.to > policy.range.to) fail('GENERATION_PLOT_OUTLINE_AUTHOR_EDIT_INVALID');
        if (this.db().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_cycles'").get()
            && this.db().prepare('SELECT 1 FROM review_cycles WHERE root_action_id=? LIMIT 1').get(run.rootActionId))
            fail('GENERATION_PLOT_OUTLINE_AUTHOR_EDIT_INVALID');
        const sourceHandle = { projectId: run.binding.projectId, epoch: run.binding.epoch, rootActionId: run.rootActionId, runId };
        const expected = plotOutlineExpected(run.binding.sourceManifest.plotOutlineSource);
        return { kind: 'author-edit', operationId, sourceHandle, requestedRange: policy.range,
            committedRange: { from: committedRange.from, to: committedRange.to },
            remainingRange: committedRange.to < policy.range.to ? { from: committedRange.to + 1, to: policy.range.to } : null,
            synopsisHash, payloadHash: textHash(encode([sourceHandle, operationId, committedRange.from, committedRange.to, synopsisHash, expected])), idempotent: false };
    }
    readPlotOutlineAuthorEdit(runId: string): PlotOutlineAuthorEditReceipt | null {
        const stored = this.bindingAt(runId, authorEffectPath)?.value;
        if (stored === null || stored === undefined) return null;
        const value = JSON.parse(String(stored)) as { plotOutlineAuthorEdit?: PlotOutlineAuthorEditReceipt; planningContinuation?: PlanningContinuationReceipt };
        const receipt = value?.plotOutlineAuthorEdit;
        if (Object.keys(value).some(key => !['plotOutlineAuthorEdit', 'blueprintAuthorEdit', 'planningContinuation'].includes(key))) fail('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_INVALID');
        if (!receipt) return null;
        if (!receipt.committedRange
            || !isDeepStrictEqual(receipt, this.plotOutlineAuthorEditReceipt(runId, receipt.operationId, receipt.committedRange, receipt.synopsisHash)))
            fail('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_INVALID');
        return receipt;
    }
    recordPlotOutlineAuthorEdit(receipt: PlotOutlineAuthorEditReceipt): void {
        if (!this.db().inTransaction) fail('GENERATION_PLOT_OUTLINE_TRANSACTION_REQUIRED');
        const runId = receipt.sourceHandle.runId;
        this.assertPlotOutlineWritable(runId);
        if (!isDeepStrictEqual(receipt, this.plotOutlineAuthorEditReceipt(runId, receipt.operationId, receipt.committedRange, receipt.synopsisHash)))
            fail('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_INVALID');
        const original = this.db().prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(runId) as string;
        const result = this.db().prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=? AND binding_json=?')
            .run(encode({ ...JSON.parse(original), $runEffects: { plotOutlineAuthorEdit: receipt } }), runId, original);
        if (result.changes !== 1) fail('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_CONFLICT');
    }
    readPlanningContinuation(runId: string): PlanningContinuationReceipt | null {
        const stored = this.bindingAt(runId, `${authorEffectPath}.planningContinuation`)?.value;
        if (stored === null || stored === undefined) return null;
        const receipt = JSON.parse(String(stored)) as PlanningContinuationReceipt;
        const source = this.get(runId);
        if (!receipt || receipt.kind !== 'planning-continuation' || !completeHandle(receipt.sourceHandle) || !completeHandle(receipt.nextHandle)
            || !isContentHash(receipt.requestHash) || Object.keys(receipt).some(key => !['kind', 'sourceHandle', 'nextHandle', 'requestHash'].includes(key))
            || receipt.sourceHandle.runId !== runId || receipt.sourceHandle.rootActionId !== source.rootActionId
            || receipt.sourceHandle.projectId !== source.binding.projectId || receipt.nextHandle.projectId !== source.binding.projectId
            || receipt.nextHandle.rootActionId === source.rootActionId) fail('GENERATION_PLANNING_CONTINUATION_INVALID');
        if (this.sealed(receipt.nextHandle.rootActionId)) return receipt;
        const next = this.readableRun(receipt.nextHandle.runId);
        if (!next) return receipt;
        if (next.rootActionId !== receipt.nextHandle.rootActionId || next.binding.projectId !== source.binding.projectId)
            fail('GENERATION_PLANNING_CONTINUATION_INVALID');
        return { ...receipt, nextHandle: { ...receipt.nextHandle, epoch: next.binding.epoch } };
    }
    readBlueprintAuthorEdit(runId: string): BlueprintAuthorEditReceipt | null {
        const stored = this.bindingAt(runId, `${authorEffectPath}.blueprintAuthorEdit`)?.value;
        if (stored === null || stored === undefined) return null;
        const receipt = JSON.parse(String(stored)) as BlueprintAuthorEditReceipt;
        const run = this.get(runId);
        const input = (run.binding.sourceManifest.authorInputs as GenerationAuthorInput[] | undefined)?.find(item => item.id === 'directory:requested-range');
        const range = input ? JSON.parse(input.text) as { startChapter: number; endChapter: number } : null;
        if (!receipt || receipt.kind !== 'blueprint-author-edit' || !range || run.binding.sourceManifest.operation !== 'chapter-blueprint-directory'
            || !completeHandle(receipt.sourceHandle) || receipt.sourceHandle.runId !== runId || receipt.sourceHandle.rootActionId !== run.rootActionId
            || receipt.sourceHandle.projectId !== run.binding.projectId || !isContentHash(receipt.payloadHash)
            || !isDeepStrictEqual(receipt.requestedRange, { from: range.startChapter, to: range.endChapter })
            || !receipt.committedRange || !Number.isSafeInteger(receipt.committedRange.from) || !Number.isSafeInteger(receipt.committedRange.to)
            || receipt.committedRange.from < range.startChapter || receipt.committedRange.to < receipt.committedRange.from || receipt.committedRange.to > range.endChapter
            || !isDeepStrictEqual(receipt.remainingRange, receipt.committedRange.to < range.endChapter ? { from: receipt.committedRange.to + 1, to: range.endChapter } : null)
            || Object.keys(receipt).some(key => !['kind', 'operationId', 'sourceHandle', 'requestedRange', 'committedRange', 'remainingRange', 'payloadHash'].includes(key)))
            fail('GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID');
        const committed = this.db().prepare('SELECT payload_hash,start_chapter,end_chapter FROM blueprint_commit_operations WHERE operation_id=?').get(receipt.operationId) as { payload_hash: string; start_chapter: number; end_chapter: number } | undefined;
        if (!committed || committed.payload_hash !== receipt.payloadHash || committed.start_chapter !== receipt.committedRange.from || committed.end_chapter !== receipt.committedRange.to)
            fail('GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID');
        return receipt;
    }
    recordBlueprintAuthorEdit(receipt: BlueprintAuthorEditReceipt): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        this.assertBlueprintRecoveryWritable(receipt.sourceHandle.runId);
        this.assertPlotOutlineWritable(receipt.sourceHandle.runId);
        const original = this.db().prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(receipt.sourceHandle.runId) as string;
        const binding = JSON.parse(original);
        const result = this.db().prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=? AND binding_json=?')
            .run(encode({ ...binding, $runEffects: { ...binding.$runEffects, blueprintAuthorEdit: receipt } }), receipt.sourceHandle.runId, original);
        if (result.changes !== 1) fail('GENERATION_BLUEPRINT_AUTHOR_RECEIPT_CONFLICT');
        this.readBlueprintAuthorEdit(receipt.sourceHandle.runId);
    }
    recordPlanningContinuation(receipt: PlanningContinuationReceipt): void {
        if (!this.db().inTransaction) fail('GENERATION_PLOT_OUTLINE_TRANSACTION_REQUIRED');
        this.assertBlueprintRecoveryWritable(receipt.sourceHandle.runId);
        if (this.readPlanningContinuation(receipt.sourceHandle.runId)) fail('GENERATION_PLANNING_CONTINUATION_EXISTS');
        const original = this.db().prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(receipt.sourceHandle.runId) as string;
        const binding = JSON.parse(original);
        const result = this.db().prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=? AND binding_json=?')
            .run(encode({ ...binding, $runEffects: { ...binding.$runEffects, planningContinuation: receipt } }), receipt.sourceHandle.runId, original);
        if (result.changes !== 1) fail('GENERATION_PLANNING_CONTINUATION_CONFLICT');
        this.readPlanningContinuation(receipt.sourceHandle.runId);
    }
    frozenBudget(rootId: string): RootBudget {
        const budget = this.db().prepare('SELECT budget_json FROM generation_roots WHERE root_action_id=?').pluck().get(rootId) as string | undefined;
        return budget === undefined ? fail('GENERATION_ROOT_MISSING') : JSON.parse(budget);
    }
    characterRosters(rootId: string): (CharacterRosterBudget & { runId: string })[] {
        const rows = this.db().prepare(`SELECT run_id, json_extract(CASE WHEN ${readableLedgerJson('binding_json')} THEN binding_json END,'$."$characterRoster"') AS roster
            FROM generation_runs WHERE root_action_id=? ORDER BY rowid`).all(rootId) as { run_id: string; roster: string | null }[];
        return rows.flatMap(row => row.roster === null ? [] : [{ runId: row.run_id, ...JSON.parse(row.roster) as CharacterRosterBudget }]);
    }
    recordCharacterRoster(runId: string, roster: CharacterRosterBudget): void {
        this.transaction(() => {
            const binding = JSON.parse(this.db().prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(runId) as string);
            if (binding.$characterRoster) return;
            this.db().prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?').run(encode({ ...binding, $characterRoster: roster }), runId);
        });
    }
    budget(rootId: string): GenerationBudgetReceipt {
        const row = this.db().prepare('SELECT * FROM generation_roots WHERE root_action_id=?').get(rootId) as {
            action_json: string;
            budget_json: string;
            active_elapsed_ms: number;
            active_since_ms: number | null;
            blocked_code: string | null;
        } | undefined;
        if (!row)
            fail('GENERATION_ROOT_MISSING');
        if (row.blocked_code === GENERATION_LEDGER_UNREADABLE)
            fail(GENERATION_LEDGER_UNREADABLE);
        const attempts = this.db().prepare('SELECT attempt_json FROM generation_attempts WHERE root_action_id=? ORDER BY rowid').all(rootId) as {
            attempt_json: string;
        }[];
        const frozen = JSON.parse(row.budget_json) as RootBudget;
        const policy = this.characterRosters(rootId).reduce<RootBudget>((sum, { budget }) => ({ ...sum,
            maxPhysicalRequests: sum.maxPhysicalRequests + budget.maxPhysicalRequests - frozen.maxPhysicalRequests,
            maxTokenLiability: sum.maxTokenLiability + budget.maxTokenLiability - frozen.maxTokenLiability,
            maxActiveElapsedMs: sum.maxActiveElapsedMs + budget.maxActiveElapsedMs - frozen.maxActiveElapsedMs }), frozen);
        return { root: JSON.parse(row.action_json), policy, activeElapsedMs: row.active_elapsed_ms + (row.active_since_ms === null ? 0 : Math.max(0, this.now() - row.active_since_ms)), attempts: attempts.map(row => JSON.parse(row.attempt_json)), blockedCode: row.blocked_code };
    }
    attemptCount(runId: string): number {
        return this.db().prepare('SELECT COUNT(*) FROM generation_attempts WHERE run_id=?').pluck().get(runId) as number;
    }
    hasNonCancelledAttempt(runId: string): boolean {
        const rows = this.db().prepare('SELECT attempt_json FROM generation_attempts WHERE run_id=?').all(runId) as { attempt_json: string }[];
        return rows.some(row => (JSON.parse(row.attempt_json) as PhysicalAttempt).status !== 'cancelled-before-dispatch');
    }
    open(request: OpenGenerationRunRequest): DurableGenerationRun {
        const frozen = binding(request);
        if (frozen.sourceManifest.operation !== request.operation) fail('GENERATION_BINDING_INVALID');
        return this.transaction(() => {
            let action: RootAction = { projectId: request.projectId, epoch: request.epoch, operation: request.operation, uiActionNonce: request.uiActionNonce, frozenInputHash: request.frozenInputHash, rootActionId: randomUUID(), status: 'active' };
            const key = rootActionIdempotencyKey(action);
            const openKey = encode([key, request.parentRootActionId ?? null]);
            if (request.operation === 'chapter-blueprint-directory') {
                const priorRuns = this.db().prepare(`SELECT r.run_id FROM generation_runs r JOIN generation_roots root ON root.root_action_id=r.root_action_id
                    WHERE json_extract(root.action_json,'$.projectId')=? AND json_extract(root.action_json,'$.operation')=?
                    AND json_extract(root.action_json,'$.uiActionNonce')=? AND root.${UNSEALED_ROOT}`).all(request.projectId, request.operation, request.uiActionNonce) as { run_id: string }[];
                for (const prior of priorRuns) this.assertBlueprintRecoveryWritable(prior.run_id);
            }
            const existing = this.db().prepare('SELECT run_id FROM generation_runs WHERE open_key=?').get(openKey) as {
                run_id: string;
            } | undefined;
            if (existing) {
                this.assertBlueprintRecoveryWritable(existing.run_id);
                this.assertPlotOutlineWritable(existing.run_id);
                const prior = this.get(existing.run_id);
                if (!isDeepStrictEqual(prior.binding.sourceManifest, frozen.sourceManifest) || !isDeepStrictEqual(prior.binding.sourceRefs.map(ref => { const copy: Partial<SourceRef> = { ...ref }; delete copy.epoch; return copy; }), frozen.sourceRefs.map(ref => { const copy: Partial<SourceRef> = { ...ref }; delete copy.epoch; return copy; })) || encode(prior.binding.fingerprint) !== encode(frozen.fingerprint) || prior.binding.contextSnapshotId !== frozen.contextSnapshotId || encode(this.frozenBudget(prior.rootActionId)) !== encode(request.budget))
                    fail('GENERATION_NONCE_CONFLICT');
                return prior;
            }
            if (this.sealedClaims(click => click.projectId === request.projectId && click.operation === request.operation && click.uiActionNonce === request.uiActionNonce))
                fail(GENERATION_LEDGER_UNREADABLE);
            if (request.parentRootActionId) {
                if (this.authorEditedRoot(request.parentRootActionId)) fail('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED');
                const parent = this.budget(request.parentRootActionId);
                if (parent.root.projectId !== request.projectId || parent.root.epoch !== request.epoch || parent.root.status !== 'active' || parent.blockedCode)
                    fail('GENERATION_PARENT_INVALID');
                action = parent.root;
            }
            else {
                if (['maxPhysicalRequests', 'maxTokenLiability', 'maxOutputPerRequest', 'maxActiveElapsedMs'].some(key => { const value = request.budget[key as keyof RootBudget]; return !Number.isSafeInteger(value) || value <= 0; }))
                    fail('INVALID_BUDGET');
                this.db().prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)').run(action.rootActionId, key, encode(action), encode(request.budget));
            }
            const runId = randomUUID();
            this.db().prepare('INSERT INTO generation_runs VALUES(?,?,?,?,?,?)').run(runId, action.rootActionId, encode(frozen), 'running', this.now(), openKey);
            return this.get(runId);
        });
    }
    private assertClickOperation(runId: string, next: RunBinding): void {
        const click = clickOfOpenKey(this.db().prepare('SELECT open_key FROM generation_runs WHERE run_id=?').pluck().get(runId));
        if (click && click.operation !== next.sourceManifest.operation) fail('GENERATION_BINDING_INVALID');
    }
    replaceUnstartedBinding(runId: string, expected: RunBinding, next: RunBinding): DurableGenerationRun {
        const frozen = binding(next);
        return this.transaction(() => {
            const run = this.get(runId), budget = this.budget(run.rootActionId);
            this.assertClickOperation(runId, frozen);
            this.assertBlueprintRecoveryWritable(runId);
            this.assertPlotOutlineWritable(runId);
            if (!isDeepStrictEqual(run.binding, expected)) fail('GENERATION_BINDING_CONFLICT');
            if (run.status !== 'running' || budget.root.status !== 'active' || this.attemptCount(runId) > 0 || budget.blockedCode)
                fail('GENERATION_MATERIAL_DECISION_TOO_LATE');
            this.replaceFrozenBinding(runId, frozen);
            return this.get(runId);
        });
    }
    findInvocation(runId: string, nonce: string, requestHash: string): GenerationExecutionReceipt | null {
        const row = this.db().prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE run_id=? AND invocation_nonce=?').get(runId, nonce) as {
            attempt_id: string;
            usage_receipt_json: string;
        } | undefined;
        if (!row)
            return null;
        if (JSON.parse(row.usage_receipt_json).requestHash !== requestHash)
            fail('GENERATION_INVOCATION_CONFLICT');
        return this.receipt(row.attempt_id);
    }
    reserve(runId: string, nonce: string, requestHash: string, reservedTokens: number, requestedOutputTokens: number, usagePolicy?: ProviderUsagePolicy, purpose?: string, replayTask?: import('../../src/services/generation/generation-harness').GenerationTask, budgetDecision?: import('../../src/services/generation/task-budget-planner').TaskBudgetDecision, reconciliationInjected?: boolean, reasoning?: ProviderReasoningDirective | null): GenerationExecutionReceipt {
        return this.transaction(() => {
            this.assertBlueprintRecoveryWritable(runId);
            this.assertPlotOutlineWritable(runId);
            const prior = this.findInvocation(runId, nonce, requestHash);
            if (prior)
                return prior;
            if (!nonce || !isContentHash(requestHash))
                fail('GENERATION_INVOCATION_INVALID');
            const run = this.get(runId), budget = this.budget(run.rootActionId);
            if (budget.blockedCode)
                fail('GENERATION_DISPATCH_BLOCKED');
            if (run.status === 'cancelled')
                fail('GENERATION_ACTION_CANCELLED');
            if (run.status !== 'running')
                fail('GENERATION_DISPATCH_BLOCKED');
            if (!sameProjectEpoch(run.binding, budget.root))
                fail('GENERATION_EPOCH_STALE');
            this.assertPlotOutlineRequest(runId, purpose, replayTask);
            const attempt: PhysicalAttempt = { attemptId: randomUUID(), reservationId: randomUUID(), rootActionId: run.rootActionId, status: 'reserved', reservedTokens, requestedOutputTokens };
            assertReservation(budget.root, budget.policy, budget.attempts, attempt, budget.activeElapsedMs);
            this.db().prepare('INSERT INTO generation_attempts VALUES(?,?,?,?,?,?,?)').run(attempt.attemptId, attempt.reservationId, runId, run.rootActionId, encode(attempt), encode({ requestHash, usagePolicy: usagePolicy ?? null }), nonce);
            const artifact: VisibleArtifact = { artifactId: randomUUID(), attemptId: attempt.attemptId, rootActionId: run.rootActionId, projectId: run.binding.projectId, epoch: run.binding.epoch, fingerprint: run.binding.fingerprint, revision: 0, text: '', textHash: textHash('') };
            this.db().prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(encode({ requestHash, usagePolicy: usagePolicy ?? null, ...(purpose ? { purpose } : {}), ...(replayTask ? { replayTask } : {}), ...(budgetDecision ? { budgetDecision } : {}), ...(reconciliationInjected ? { reconciliationInjected: true } : {}), ...(reasoning !== undefined ? { reasoning } : {}), artifactIdentity: { artifactId: artifact.artifactId, epoch: artifact.epoch, fingerprint: artifact.fingerprint } }), attempt.attemptId);
            this.db().prepare('INSERT INTO generation_artifacts VALUES(?,?,?,?,?,?)').run(artifact.artifactId, attempt.attemptId, runId, encode(artifact), 0, 'partial');
            return this.receipt(attempt.attemptId);
        });
    }
    receipt(attemptId: string, budget?: GenerationBudgetReceipt): GenerationExecutionReceipt {
        const row = this.db().prepare(`${receiptSelect} WHERE t.attempt_id=?`).get(attemptId) as ReceiptRow | undefined;
        if (!row)
            fail('GENERATION_ATTEMPT_MISSING');
        const run = this.get(row.run_id), usage: ReceiptUsage = JSON.parse(row.usage_receipt_json);
        return this.hydrateReceipt(row, run, usage, budget?.root.rootActionId === run.rootActionId ? budget : this.budget(run.rootActionId));
    }
    private hydrateReceipt(row: ReceiptRow, run: DurableGenerationRun, usage: ReceiptUsage, budget: GenerationBudgetReceipt): GenerationExecutionReceipt {
        const visible: VisibleArtifact | null = row.artifact_json === null ? null : JSON.parse(row.artifact_json);
        const identity = usage.artifactIdentity;
        if (visible && (visible.attemptId !== row.attempt_id || visible.rootActionId !== run.rootActionId
            || !identity || visible.artifactId !== row.artifact_id || visible.artifactId !== identity.artifactId
            || visible.epoch !== identity.epoch || !isDeepStrictEqual(visible.fingerprint, identity.fingerprint)
            || !isDeepStrictEqual(visible.fingerprint, run.binding.fingerprint)
            || visible.projectId !== run.binding.projectId || visible.revision !== row.revision
            || textHash(visible.text) !== visible.textHash)) fail('ARTIFACT_INTEGRITY_FAILED');
        return { run, attempt: JSON.parse(row.attempt_json), artifact: visible,
            budget, result: usage.result ?? null,
            ...(usage.result?.diagnostics ? { diagnostics: usage.result.diagnostics } : {}),
            ...(usage.result?.failureCode ? { failureCode: usage.result.failureCode } : {}),
            ...(usage.budgetDecision ? { budgetDecision: usage.budgetDecision } : {}) };
    }
    private readState(run: DurableGenerationRun): GenerationRead {
        const budget = this.budget(run.rootActionId);
        const rows = this.db().prepare(`${receiptSelect} WHERE t.root_action_id=? ORDER BY t.rowid`).all(run.rootActionId) as ReceiptRow[];
        const attempts = new Map(rows.map(row => [row.attempt_id, row]));
        const runs = new Map([[run.runId, run]]);
        const receipts = new Map<string, ReturnType<GenerationRead['receipt']>>();
        return { run, budget, rows, artifacts: new Map(rows.flatMap(row => row.artifact_id === null ? [] : [[row.artifact_id, row] as const])),
            receipt: attemptId => {
                const prior = receipts.get(attemptId);
                if (prior) return prior;
                const row = attempts.get(attemptId);
                if (!row) fail('GENERATION_ATTEMPT_MISSING');
                let owner = runs.get(row.run_id);
                if (!owner) { owner = this.get(row.run_id); runs.set(owner.runId, owner); }
                const usage: ReceiptUsage = JSON.parse(row.usage_receipt_json);
                const value = { usage, receipt: this.hydrateReceipt(row, owner, usage, owner.rootActionId === budget.root.rootActionId ? budget : this.budget(owner.rootActionId)) };
                receipts.set(attemptId, value);
                return value;
            } };
    }
    readRunView(runId: string) {
        const read = this.readState(this.get(runId));
        const plotOutline = this.plotOutlineFrom(read);
        const candidates = new Set(read.rows.filter(row => row.artifact_run_id === runId && row.artifact_status !== 'discarded'
            && !this.isFrozen('generation_attempts', row.attempt_id)).map(row => row.artifact_id));
        const attempts = read.budget.attempts.map(attempt => {
            const value = read.receipt(attempt.attemptId);
            return { ...value, candidate: value.receipt.artifact !== null && candidates.has(value.receipt.artifact.artifactId) };
        });
        return { budget: read.budget, plotOutline, attempts };
    }
    markDispatched(attemptId: string): void {
        this.transaction(() => {
            const receipt = this.receipt(attemptId);
            this.assertBlueprintRecoveryWritable(receipt.run.runId);
            if (receipt.budget.activeElapsedMs >= receipt.budget.policy.maxActiveElapsedMs || receipt.budget.root.status !== 'active' || receipt.budget.blockedCode)
                fail('GENERATION_DISPATCH_BLOCKED');
            assertAttemptTransition(receipt.attempt.status, 'dispatch-marked');
            const stored = JSON.parse(this.db().prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(attemptId) as string);
            this.assertPlotOutlineRequest(receipt.run.runId, stored.purpose, stored.replayTask, attemptId);
            receipt.attempt.status = 'dispatch-marked';
            this.db().prepare('UPDATE generation_attempts SET attempt_json=? WHERE attempt_id=?').run(encode(receipt.attempt), attemptId);
            this.db().prepare('UPDATE generation_roots SET active_since_ms=COALESCE(active_since_ms,?) WHERE root_action_id=?').run(this.now(), receipt.run.rootActionId);
        });
    }
    readPlotOutline(runId: string, omitAttemptId?: string): PlotOutlineProgress | null {
        const run = this.get(runId);
        return plotOutlinePolicy(run.binding.sourceManifest) ? this.plotOutlineFrom(this.readState(run), omitAttemptId) : null;
    }
    private plotOutlineFrom(read: GenerationRead, omitAttemptId?: string, composition?: VisibleCompositionReceipt | null): PlotOutlineProgress | null {
        const { run } = read, policy = plotOutlinePolicy(run.binding.sourceManifest);
        if (!policy) return null;
        if (composition === undefined) composition = this.compositionFrom(read);
        const sourceExpected = plotOutlineExpected(run.binding.sourceManifest.plotOutlineSource);
        let confirmedPrefix: string | null = null;
        try { confirmedPrefix = plotOutlineConfirmedPrefix(sourceExpected, policy.range); } catch { /* source-invalid */ }
        const acceptedCount = composition?.chapters?.length ?? 0;
        const chapter = policy.range.from + acceptedCount;
        const rows = this.db().prepare("SELECT attempt_id,json_extract(usage_receipt_json,'$.purpose') AS purpose FROM generation_attempts WHERE run_id=? AND json_extract(usage_receipt_json,'$.purpose') IN (?,?) ORDER BY rowid")
            .all(run.runId, ...(['normal', 'compact'] as const).map(part => plotOutlinePurpose(chapter, part))) as { attempt_id: string; purpose: string }[];
        const attempts = rows.filter(row => row.attempt_id !== omitAttemptId).map(row => {
            const { receipt } = read.receipt(row.attempt_id);
            return { purpose: row.purpose, status: receipt.attempt.status,
                finishReason: receipt.result?.finishReason ?? null,
                artifact: receipt.artifact && read.artifacts.get(receipt.artifact.artifactId)?.artifact_status !== 'discarded'
                    && !this.isFrozen('generation_attempts', row.attempt_id) ? receipt.artifact : null };
        });
        return { protocol: PLOT_OUTLINE_PROTOCOL, ...policy, sourceExpected, confirmedPrefix, composition,
            targetUnits: parsePlanningTargetUnits(Number((run.binding.sourceManifest.authorInputs as { id: string; text: string }[]).find(input => input.id === 'planning:target-units')?.text ?? DEFAULT_PLANNING_TARGET_UNITS)),
            cursor: confirmedPrefix === null ? { kind: 'stopped', chapterNumber: chapter, reason: 'source-invalid' } : derivePlotOutlineCursor(policy.range, acceptedCount, attempts) };
    }
    assertPlotOutlineRequest(runId: string, purpose: string | undefined, task?: import('../../src/services/generation/generation-harness').GenerationTask, omitAttemptId?: string): void {
        this.assertPlotOutlineWritable(runId);
        const outline = this.readPlotOutline(runId, omitAttemptId);
        if (!outline) return;
        if (plotOutlineSourceInvalid(outline)) fail('GENERATION_PLOT_OUTLINE_PREFIX_INVALID');
        const cursor = outline.cursor;
        if (cursor.kind !== 'request' || purpose !== plotOutlinePurpose(cursor.chapterNumber, cursor.attempt)
            || !task?.messages.some(message => message.role === 'user' && message.content.endsWith(plotOutlineRequestContract(outline, cursor.chapterNumber, cursor.attempt))))
            fail('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR');
    }
    private visibleComposition(read: GenerationRead, artifactIds: string[], algorithm: VisibleCompositionAlgorithm = VISIBLE_CONTINUATION_VERSION): VisibleCompositionReceipt {
        const { run } = read, outline = plotOutlinePolicy(run.binding.sourceManifest);
        if (outline ? algorithm !== PLOT_OUTLINE_PROTOCOL : algorithm !== 'visible-append-v1' && !isDraftVisibleTextVersion(algorithm)) fail('GENERATION_COMPOSITION_ALGORITHM_INVALID');
        if (!Array.isArray(artifactIds) || !artifactIds.length || artifactIds.length > (outline ? (outline.range.to - outline.range.from + 1) : 32)
            || artifactIds.some(id => typeof id !== 'string' || !id) || new Set(artifactIds).size !== artifactIds.length)
            fail('GENERATION_COMPOSITION_INVALID');
        let text = '', previousOrdinal = -1;
        const sources: VisibleCompositionReceipt['sources'] = [];
        const chapters: NonNullable<VisibleCompositionReceipt['chapters']> = [];
        for (const [index, artifactId] of artifactIds.entries()) {
            const row = read.artifacts.get(artifactId);
            if (!row || row.artifact_run_id !== run.runId || row.artifact_status === 'discarded' || row.ordinal <= previousOrdinal)
                fail('GENERATION_COMPOSITION_SOURCE_INVALID');
            const { receipt, usage } = read.receipt(row.attempt_id), artifact = receipt.artifact!;
            if (usage.purpose === DRAFT_RECONCILE_PURPOSE || usage.purpose === DRAFT_SHORT_OUTLINE_PURPOSE) fail('GENERATION_COMPOSITION_SOURCE_INVALID');
            if (!['settled', 'unknown'].includes(receipt.attempt.status) || !artifact.text.trim())
                fail('GENERATION_COMPOSITION_SOURCE_NOT_TERMINAL');
            if (!['stop', 'length'].includes(receipt.result?.finishReason ?? ''))
                fail('GENERATION_COMPOSITION_SOURCE_UNTRUSTED');
            if (outline) {
                const purpose = parsePlotOutlinePurpose(String(usage.purpose));
                const chapter = outline.range.from + chapters.length;
                if (!purpose || purpose.chapterNumber !== chapter || chapter > outline.range.to || receipt.result?.finishReason !== 'stop') fail('GENERATION_PLOT_OUTLINE_ENTRY_INVALID');
                if (!validPlotOutlineEntry(artifact.text, chapter)) fail('GENERATION_PLOT_OUTLINE_ENTRY_INVALID');
                chapters.push({ chapterNumber: chapter, artifactIds: [artifactId], textHash: textHash(artifact.text) });
                text = joinPlotOutlineEntries(text, artifact.text);
                previousOrdinal = row.ordinal;
                sources.push({ artifactId, revision: artifact.revision, textHash: artifact.textHash });
                continue;
            }
            const draftAlgorithm = isDraftVisibleTextVersion(algorithm) ? algorithm : undefined;
            const condense = draftAlgorithm !== undefined && usage.purpose === DRAFT_CONDENSE_PURPOSE;
            if (condense && (!sources.length || index !== artifactIds.length - 1)) fail('GENERATION_COMPOSITION_SOURCE_INVALID');
            const next = condense ? sanitizeDraftText(artifact.text, draftAlgorithm) : draftAlgorithm
                ? sources.length ? composeDraftVisibleContinuation(text, artifact.text, draftAlgorithm) : sanitizeDraftText(artifact.text, draftAlgorithm)
                : sources.length ? composeVisibleContinuation(text, artifact.text) : artifact.text.trim();
            if (!next.trim()) fail('GENERATION_COMPOSITION_NO_PROGRESS');
            if (condense) {
                const target = Number((run.binding.sourceManifest.authorInputs as { id: string; text: string }[] | undefined)
                    ?.find(item => item.id === 'draft:target-units')?.text);
                if (!Number.isSafeInteger(target) || target < 1) fail('GENERATION_COMPOSITION_SOURCE_INVALID');
                if (receipt.result?.finishReason !== 'stop'
                    || countDraftUnits(text) <= draftTargetUnitRange(target).maximum) fail('GENERATION_COMPOSITION_NO_PROGRESS');
            } else {
                if (draftAlgorithm && sources.length && receipt.result?.finishReason === 'length'
                    && countDraftUnits(next) - countDraftUnits(text) < 300) fail('GENERATION_COMPOSITION_NO_PROGRESS');
                if (sources.length && (next.match(/[\p{L}\p{N}]/gu)?.length ?? 0) <= (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0))
                    fail('GENERATION_COMPOSITION_NO_PROGRESS');
            }
            text = next; previousOrdinal = row.ordinal;
            sources.push({ artifactId, revision: artifact.revision, textHash: artifact.textHash });
        }
        return { algorithm, text, textHash: textHash(text), artifactIds: [...artifactIds], sources, ...(outline ? { chapters } : {}) };
    }
    private readDirectoryProgressProof(row: DirectoryProgressRow): DirectoryGenerationProgress {
        const usage = JSON.parse(row.usage_receipt_json);
        const stored = usage.directoryProgress as DirectoryGenerationProgress;
        if (!stored || typeof stored !== 'object' || typeof stored.operationId !== 'string' || !isContentHash(stored.payloadHash))
            fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        if (!completeHandle(stored.sourceHandle) || stored.sourceHandle.runId !== row.run_id
            || stored.sourceHandle.epoch !== usage.artifactIdentity?.epoch || !stored.requestedRange || !stored.committedRange
            || ![stored.requestedRange.startChapter, stored.requestedRange.endChapter, stored.committedRange.startChapter, stored.committedRange.endChapter].every(value => Number.isSafeInteger(value) && value > 0)
            || stored.requestedRange.endChapter < stored.requestedRange.startChapter
            || stored.requestedRange.endChapter - stored.requestedRange.startChapter >= 10000
            || stored.committedRange.endChapter < stored.committedRange.startChapter) fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        const run = this.get(row.run_id);
        const selected = run.binding.sourceManifest.selectedBlueprintChapterNumbers as number[] | undefined;
        if (!Array.isArray(selected) || Array.from({ length: stored.requestedRange.endChapter - stored.requestedRange.startChapter + 1 }, (_, index) => stored.requestedRange.startChapter + index).some(chapter => !selected.includes(chapter)))
            fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        const committed = this.db().prepare('SELECT payload_hash,start_chapter,end_chapter FROM blueprint_commit_operations WHERE operation_id=?').get(stored.operationId) as { payload_hash: string; start_chapter: number; end_chapter: number } | undefined;
        if (!committed || committed.payload_hash !== stored.payloadHash || run.rootActionId !== stored.sourceHandle.rootActionId
            || run.binding.projectId !== stored.sourceHandle.projectId || committed.start_chapter !== stored.committedRange.startChapter
            || committed.end_chapter !== stored.committedRange.endChapter || stored.requestedRange.startChapter !== committed.start_chapter
            || stored.requestedRange.endChapter < committed.end_chapter
            || !isDeepStrictEqual(stored.remainingRange, committed.end_chapter < stored.requestedRange.endChapter
                ? { startChapter: committed.end_chapter + 1, endChapter: stored.requestedRange.endChapter } : null)) fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        if (stored.continuationHandle) {
            if (!completeHandle(stored.continuationHandle)
                || this.db().prepare('SELECT root_action_id FROM generation_runs WHERE run_id=?').pluck().get(stored.continuationHandle.runId) !== run.rootActionId)
                fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
            const child = this.get(stored.continuationHandle.runId);
            if (child.rootActionId !== run.rootActionId || child.binding.projectId !== run.binding.projectId
                || stored.continuationHandle.rootActionId !== child.rootActionId || stored.continuationHandle.projectId !== child.binding.projectId
                || child.runId === run.runId) fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
            stored.continuationHandle = { ...stored.continuationHandle, epoch: child.binding.epoch };
        }
        return stored;
    }
    readBlueprintRecovery(runId: string): BlueprintRecoveryRead {
        return this.blueprintRecovery(runId, new Set());
    }
    private blueprintRecovery(runId: string, visiting: Set<string>): BlueprintRecoveryRead {
        const invalid = (code: BlueprintRecoveryDiagnostic['code']): BlueprintRecoveryRead => ({ kind: 'invalid', diagnostic: { runId, kind: 'invalid', code } });
        if (visiting.has(runId)) return invalid('GENERATION_DIRECTORY_PROGRESS_INVALID');
        visiting.add(runId);
        try {
            const run = this.get(runId);
            const marker = this.bindingAt(runId, '$."$blueprintRetirement"')!;
            if (marker.type !== null) {
                if (run.binding.sourceManifest.operation !== 'chapter-blueprint-directory' || marker.value !== 'blueprints-cleared')
                    return invalid('GENERATION_DIRECTORY_PROGRESS_INVALID');
                return { kind: 'retired', diagnostic: { runId, kind: 'retired', code: 'GENERATION_BLUEPRINTS_CLEARED' } };
            }
            const rows = this.db().prepare("SELECT run_id,usage_receipt_json FROM generation_attempts WHERE run_id=? AND json_type(usage_receipt_json,'$.directoryProgress') IS NOT NULL ORDER BY rowid").all(runId) as DirectoryProgressRow[];
            const progress = rows.map(row => this.readDirectoryProgressProof(row));
            const authorEdit = this.readBlueprintAuthorEdit(runId);
            const parents = this.db().prepare(`SELECT DISTINCT t.run_id FROM generation_attempts t JOIN generation_runs r ON r.run_id=t.run_id
                WHERE r.root_action_id=? AND json_extract(t.usage_receipt_json,'$.directoryProgress.continuationHandle.runId')=?`).all(run.rootActionId, runId) as { run_id: string }[];
            if (parents.length > 1) return invalid('GENERATION_DIRECTORY_PROGRESS_INVALID');
            let predecessor: DirectoryGenerationProgress | null = null;
            for (const parent of parents) {
                const recovery = this.blueprintRecovery(parent.run_id, visiting);
                if (recovery.kind !== 'available') return { kind: recovery.kind, diagnostic: { ...recovery.diagnostic, runId } };
                const matching = recovery.progress.filter(item => item.continuationHandle?.runId === runId);
                if (matching.length !== 1 || matching[0].sourceHandle.rootActionId !== run.rootActionId)
                    return invalid('GENERATION_DIRECTORY_PROGRESS_INVALID');
                predecessor = matching[0];
            }
            return { kind: 'available', progress, authorEdit, predecessor };
        } catch (error) {
            if (error instanceof Error && error.message === 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID')
                return invalid(error.message);
            if (error instanceof SyntaxError || error instanceof Error && ['GENERATION_DIRECTORY_PROGRESS_INVALID', 'GENERATION_RUN_MISSING'].includes(error.message))
                return invalid('GENERATION_DIRECTORY_PROGRESS_INVALID');
            throw error;
        } finally { visiting.delete(runId); }
    }
    assertBlueprintRecoveryWritable(runId: string): Extract<BlueprintRecoveryRead, { kind: 'available' }> {
        const recovery = this.readBlueprintRecovery(runId);
        if (recovery.kind !== 'available') fail(recovery.diagnostic.code);
        return recovery;
    }
    readDirectoryProgress(operationId: string, forWrite = true): DirectoryGenerationProgress | null {
        const rows = this.db().prepare("SELECT run_id,usage_receipt_json FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.directoryProgress.operationId')=?").all(operationId) as DirectoryProgressRow[];
        if (!rows.length) return null;
        if (rows.length !== 1) fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        if (!forWrite) return this.readDirectoryProgressProof(rows[0]);
        const recovery = this.assertBlueprintRecoveryWritable(rows[0].run_id);
        return recovery.progress.find(item => item.operationId === operationId) ?? fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
    }
    private blueprintDirectoryCandidates(): string {
        return JSON.stringify(this.runsOfOperation('chapter-blueprint-directory'));
    }
    listDirectoryProgress(): DirectoryGenerationCatalog {
        const rows = this.db().prepare(`SELECT r.run_id FROM generation_runs r WHERE r.root_action_id IN (SELECT root_action_id FROM generation_roots WHERE ${UNSEALED_ROOT})
            AND (r.run_id IN (SELECT value FROM json_each(?))
            OR EXISTS (SELECT 1 FROM generation_attempts t WHERE t.run_id=r.run_id AND json_type(t.usage_receipt_json,'$.directoryProgress') IS NOT NULL))
            ORDER BY r.rowid`).all(this.blueprintDirectoryCandidates()) as { run_id: string }[];
        const catalog: DirectoryGenerationCatalog = { progress: [], diagnostics: [] };
        for (const row of rows) {
            const recovery = this.readableBlueprintRecovery(row.run_id);
            if (recovery?.kind === 'available') catalog.progress.push(...recovery.progress);
            else if (recovery) catalog.diagnostics.push(recovery.diagnostic);
        }
        return catalog;
    }
    private readableBlueprintRecovery(runId: string): BlueprintRecoveryRead | undefined {
        try { return this.readBlueprintRecovery(runId); }
        catch (error) {
            if (isLedgerUnreadable(error)) return undefined;
            throw error;
        }
    }
    createdAtMs(runId: string): number {
        return this.db().prepare('SELECT created_at_ms FROM generation_runs WHERE run_id=?').pluck().get(runId) as number;
    }
    recoveryAbandonment(runId: string): Readonly<Record<string, number>> | null {
        const shown = this.bindingAt(runId, '$."$recoveryAbandonment"')?.value as string | null | undefined;
        return shown == null ? null : JSON.parse(shown) as Record<string, number>;
    }
    recordRecoveryAbandonment(runId: string, shown: Readonly<Record<string, number>>): void {
        if (this.portableFrozenRoot(this.get(runId).rootActionId)) fail('GENERATION_PLANNING_HISTORY_READ_ONLY');
        this.db().prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$recoveryAbandonment"',json(?)) WHERE run_id=?`).run(JSON.stringify(shown), runId);
    }
    clearRecoveryAbandonment(runId: string): void {
        if (this.portableFrozenRoot(this.get(runId).rootActionId)) fail('GENERATION_PLANNING_HISTORY_READ_ONLY');
        this.db().prepare(`UPDATE generation_runs SET binding_json=json_remove(binding_json,'$."$recoveryAbandonment"') WHERE run_id=?`).run(runId);
    }
    editorInlineAwaitingDelivery(runId: string): boolean {
        return this.bindingAt(runId, '$."$editorInlineAwaitingDelivery"')?.type != null;
    }
    markEditorInlineAwaitingDelivery(runId: string): void {
        this.db().prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$editorInlineAwaitingDelivery"','awaiting') WHERE run_id=?`).run(runId);
    }
    recordEditorInlineDelivery(runId: string): void {
        this.db().prepare(`UPDATE generation_runs SET binding_json=json_remove(binding_json,'$."$editorInlineAwaitingDelivery"') WHERE run_id=?`).run(runId);
    }
    plotOutlineCommitted(runId: string): boolean {
        return this.bindingAt(runId, '$."$plotOutlineCommitted"')?.type != null;
    }
    recordPlotOutlineCommitWithinTransaction(runId: string): void {
        if (!this.db().inTransaction) fail('GENERATION_PLOT_OUTLINE_TRANSACTION_REQUIRED');
        this.db().prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$plotOutlineCommitted"','committed') WHERE run_id=?`).run(runId);
    }
    retireBlueprintRecoveryWithinTransaction(): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        const rows = this.db().prepare('SELECT run_id,root_action_id FROM generation_runs WHERE run_id IN (SELECT value FROM json_each(?))')
            .all(this.blueprintDirectoryCandidates()) as { run_id: string; root_action_id: string }[];
        const available = rows.filter(row => !this.portableFrozenRoot(row.root_action_id) && this.readableBlueprintRecovery(row.run_id)?.kind === 'available');
        const retire = this.db().prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$blueprintRetirement"','blueprints-cleared') WHERE run_id=?`);
        for (const row of available) retire.run(row.run_id);
    }
    retireImportBlueprintRunsWithinTransaction(isBatchCommitted: (slot: { runId: string; batchId: string }) => boolean): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        const runs = this.recognizedRuns(click => click.operation === 'import-blueprints', binding => binding.sourceManifest?.operation === 'import-blueprints');
        const retire = this.db().prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$importRetirement"','blueprints-cleared') WHERE run_id=?`);
        for (const run of runs) {
            const slot = run.binding.sourceManifest.importSlot as { runId?: unknown; batchId?: unknown } | undefined;
            if (typeof slot?.runId !== 'string' || typeof slot.batchId !== 'string' || this.portableFrozenRoot(run.rootActionId)) continue;
            if (!isBatchCommitted({ runId: slot.runId, batchId: slot.batchId })) retire.run(run.runId);
        }
    }
    importRetired(runId: string): boolean {
        return this.bindingAt(runId, '$."$importRetirement"')?.type != null;
    }
    recordDirectoryProgress(progress: DirectoryGenerationProgress): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        this.assertBlueprintRecoveryWritable(progress.sourceHandle.runId);
        this.assertPlotOutlineWritable(progress.sourceHandle.runId);
        const existing = this.readDirectoryProgress(progress.operationId);
        if (existing) {
            if (!isDeepStrictEqual(existing, progress)) fail('GENERATION_DIRECTORY_PROGRESS_CONFLICT');
            return;
        }
        const run = this.get(progress.sourceHandle.runId);
        if (run.binding.sourceManifest.outputContract !== 'structured-data') fail('GENERATION_DIRECTORY_OUTPUT_INVALID');
        const row = this.db().prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE run_id=? ORDER BY rowid DESC LIMIT 1').get(progress.sourceHandle.runId) as { attempt_id: string; usage_receipt_json: string } | undefined;
        if (!row || JSON.parse(row.usage_receipt_json).directoryProgress) fail('GENERATION_DIRECTORY_PROGRESS_CONFLICT');
        if (!['settled', 'unknown'].includes(this.receipt(row.attempt_id).attempt.status)) fail('GENERATION_DIRECTORY_ATTEMPT_NOT_TERMINAL');
        this.db().prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(encode({ ...JSON.parse(row.usage_receipt_json), directoryProgress: progress }), row.attempt_id);
        this.assertBlueprintRecoveryWritable(progress.sourceHandle.runId);
    }
    activateRootForCommittedStage(rootId: string, project: ProjectEpoch): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        if (this.authorEditedRoot(rootId)) fail('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED');
        const budget = this.budget(rootId);
        if (budget.root.projectId !== project.projectId || !['active', 'paused'].includes(budget.root.status) || budget.blockedCode
            || budget.attempts.some(attempt => ['reserved', 'dispatch-marked'].includes(attempt.status))) fail('GENERATION_DIRECTORY_CONTINUATION_BLOCKED');
        budget.root.epoch = project.epoch; budget.root.status = 'active';
        this.db().prepare('UPDATE generation_roots SET action_json=? WHERE root_action_id=?').run(encode(budget.root), rootId);
    }
    bindDirectoryContinuation(operationId: string, handle: DirectoryGenerationProgress['sourceHandle']): void {
        if (!this.db().inTransaction) fail('GENERATION_DIRECTORY_TRANSACTION_REQUIRED');
        this.assertBlueprintRecoveryWritable(handle.runId);
        this.assertPlotOutlineWritable(handle.runId);
        const progress = this.readDirectoryProgress(operationId);
        if (!progress) fail('GENERATION_DIRECTORY_PROGRESS_INVALID');
        if (progress.continuationHandle) fail('GENERATION_DIRECTORY_CONTINUATION_EXISTS');
        const row = this.db().prepare("SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.directoryProgress.operationId')=?").get(operationId) as { attempt_id: string; usage_receipt_json: string };
        const receipt = JSON.parse(row.usage_receipt_json);
        receipt.directoryProgress.continuationHandle = handle;
        this.db().prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(encode(receipt), row.attempt_id);
        this.assertBlueprintRecoveryWritable(handle.runId);
    }
    readVisibleComposition(runId: string): VisibleCompositionReceipt | null {
        return this.compositionFrom(this.readState(this.get(runId)));
    }
    private compositionFrom(read: GenerationRead): VisibleCompositionReceipt | null {
        const rows = this.db().prepare("SELECT json_quote(json_extract(usage_receipt_json,'$.visibleComposition')) AS composition_json FROM generation_attempts WHERE run_id=? ORDER BY rowid DESC").iterate(read.run.runId) as Iterable<{ composition_json: string }>;
        for (const row of rows) {
            const stored = JSON.parse(row.composition_json) as Omit<VisibleCompositionReceipt, 'text'> | undefined;
            if (!stored) continue;
            const current = this.visibleComposition(read, stored.artifactIds, stored.algorithm);
            if (stored.algorithm !== current.algorithm || stored.textHash !== current.textHash || !isDeepStrictEqual(stored.sources, current.sources)
                || !isDeepStrictEqual(stored.chapters, current.chapters))
                fail('GENERATION_COMPOSITION_INTEGRITY_FAILED');
            return current;
        }
        return null;
    }
    composeVisible(runId: string, artifactIds: string[], expectedTextHash: string | undefined, algorithm: VisibleCompositionAlgorithm = VISIBLE_CONTINUATION_VERSION): VisibleCompositionReceipt {
        return this.transaction(() => {
            this.assertPlotOutlineWritable(runId);
            const run = this.get(runId);
            if (run.binding.sourceManifest.outputContract !== 'visible-text') fail('GENERATION_COMPOSITION_OUTPUT_INVALID');
            const read = this.readState(run);
            const next = this.visibleComposition(read, artifactIds, algorithm), previous = this.compositionFrom(read);
            if (previous && previous.algorithm !== algorithm) fail('GENERATION_COMPOSITION_ALGORITHM_CHANGED');
            if (expectedTextHash !== undefined && next.textHash !== expectedTextHash) fail('GENERATION_COMPOSITION_HASH_MISMATCH');
            if (previous && previous.artifactIds.some((id, index) => next.artifactIds[index] !== id)) fail('GENERATION_COMPOSITION_REGRESSION');
            const outline = this.plotOutlineFrom(read, undefined, previous);
            if (outline && !isDeepStrictEqual(next.artifactIds, previous?.artifactIds)) {
                if (outline.cursor.kind !== 'accept'
                    || !isDeepStrictEqual(next.artifactIds.slice(previous?.artifactIds.length ?? 0), outline.cursor.artifactIds)) fail('GENERATION_PLOT_OUTLINE_ACCEPT_CONFLICT');
            }
            const row = this.db().prepare('SELECT t.attempt_id,t.usage_receipt_json FROM generation_attempts t JOIN generation_artifacts a ON a.attempt_id=t.attempt_id WHERE a.artifact_id=?').get(artifactIds.at(-1)) as { attempt_id: string; usage_receipt_json: string };
            const { text: visibleText, ...stored } = next;
            void visibleText;
            this.db().prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(encode({ ...JSON.parse(row.usage_receipt_json), visibleComposition: stored }), row.attempt_id);
            return next;
        });
    }
    settle(attemptId: string, usage: GenerationUsageReceipt | null, finishReason: string | null = null, failureCode?: string,
        diagnostics?: import('../../src/shared/generation-contract').GenerationTransportDiagnostics): GenerationExecutionReceipt {
        return this.transaction(() => {
            const receipt = this.receipt(attemptId);
            this.assertPlotOutlineWritable(receipt.run.runId);
            assertAttemptTransition(receipt.attempt.status, usage?.trusted ? 'settled' : 'unknown');
            receipt.attempt.status = usage?.trusted ? 'settled' : 'unknown';
            if (usage?.trusted)
                receipt.attempt.actualTokens = usage.actualTokens;
            const old = this.db().prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(attemptId) as string;
            this.db().prepare('UPDATE generation_attempts SET attempt_json=?,usage_receipt_json=? WHERE attempt_id=?').run(encode(receipt.attempt), encode({ ...JSON.parse(old), result: { usage, finishReason, ...(failureCode ? { failureCode } : {}), ...(diagnostics ? { diagnostics } : {}) } }), attemptId);
            this.stopClockIfIdle(receipt.run.rootActionId);
            return this.receipt(attemptId);
        });
    }
    private stopClockIfIdle(rootId: string): void {
        if (this.budget(rootId).attempts.some(a => a.status === 'dispatch-marked'))
            return;
        const elapsed = this.budget(rootId).activeElapsedMs;
        this.db().prepare('UPDATE generation_roots SET active_elapsed_ms=?,active_since_ms=NULL WHERE root_action_id=?').run(elapsed, rootId);
    }
    snapshot(attemptId: string, expectedRevision: number, text: string): VisibleArtifact {
        return this.transaction(() => {
            const current = this.receipt(attemptId), prior = current.artifact!;
            this.assertPlotOutlineWritable(current.run.runId);
            if (!sameProjectEpoch(prior, current.budget.root))
                fail('GENERATION_EPOCH_STALE');
            if (prior.revision === expectedRevision + 1 && prior.text === text)
                return prior;
            if (['settled', 'unknown', 'cancelled-before-dispatch'].includes(current.attempt.status))
                fail('ARTIFACT_ATTEMPT_TERMINAL');
            if (prior.revision !== expectedRevision || !text.startsWith(prior.text) || /<\/?think\b/iu.test(text))
                fail('ARTIFACT_SNAPSHOT_CONFLICT');
            const next = { ...prior, text, textHash: textHash(text), revision: expectedRevision + 1 };
            const result = this.db().prepare('UPDATE generation_artifacts SET artifact_json=?,revision=? WHERE attempt_id=? AND revision=?').run(encode(next), next.revision, attemptId, expectedRevision);
            if (result.changes !== 1)
                fail('ARTIFACT_SNAPSHOT_CONFLICT');
            return next;
        });
    }
    block(rootId: string, code: string): void {
        if (this.authorEditedRoot(rootId)) fail('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED');
        this.db().prepare(`UPDATE generation_roots SET blocked_code=? WHERE root_action_id=? AND ${UNSEALED_ROOT}`).run(code, rootId);
    }
    pause(rootId: string, cancel = false): void {
        this.transaction(() => {
            if (this.authorEditedRoot(rootId)) return;
            const budget = this.budget(rootId);
            if (['cancelled', 'sealed'].includes(budget.root.status))
                return;
            budget.root.status = cancel ? 'cancelled' : 'paused';
            this.db().prepare('UPDATE generation_roots SET action_json=?,active_elapsed_ms=?,active_since_ms=NULL WHERE root_action_id=?').run(encode(budget.root), budget.activeElapsedMs, rootId);
            this.db().prepare('UPDATE generation_runs SET status=? WHERE root_action_id=?').run(cancel ? 'cancelled' : 'paused', rootId);
            for (const attempt of budget.attempts)
                if (attempt.status === 'reserved') {
                    attempt.status = 'cancelled-before-dispatch';
                    this.db().prepare('UPDATE generation_attempts SET attempt_json=? WHERE attempt_id=?').run(encode(attempt), attempt.attemptId);
                }
        });
    }
    resume(runId: string, next: RunBinding): void {
        this.transaction(() => {
            this.assertBlueprintRecoveryWritable(runId);
            this.assertPlotOutlineWritable(runId);
            const run = this.get(runId), budget = this.budget(run.rootActionId);
            this.assertClickOperation(runId, binding(next));
            if (budget.attempts.some(a => a.status === 'dispatch-marked') || budget.root.status !== 'paused' || budget.blockedCode || next.projectId !== run.binding.projectId)
                fail('GENERATION_RESUME_REFUSED');
            budget.root.epoch = next.epoch;
            budget.root.status = 'active';
            this.db().prepare('UPDATE generation_roots SET action_json=? WHERE root_action_id=?').run(encode(budget.root), run.rootActionId);
            this.replaceFrozenBinding(runId, next);
            this.db().prepare('UPDATE generation_runs SET status=? WHERE run_id=?').run('running', runId);
        });
    }
    recoverInterrupted(): void {
        this.transaction(() => {
            const roots = this.db().prepare(UNSETTLED_ROOTS).pluck().all() as string[];
            for (const id of roots) {
                if (this.frozenRoot(id)) continue;
                for (const attempt of this.budget(id).attempts)
                    if (attempt.status === 'dispatch-marked') {
                        attempt.status = 'unknown';
                        this.db().prepare('UPDATE generation_attempts SET attempt_json=? WHERE attempt_id=?').run(encode(attempt), attempt.attemptId);
                    }
                this.pause(id);
            }
        });
    }
    private frozenRoot(rootId: string): boolean {
        return this.authorEditedRoot(rootId) || this.portableFrozenRoot(rootId);
    }
    private portableFrozenRoot(rootId: string): boolean {
        if (this.isFrozen('generation_roots', rootId)) return true;
        const runIds = this.db().prepare('SELECT run_id FROM generation_runs WHERE root_action_id=?').all(rootId) as { run_id: string }[];
        if (runIds.some(row => this.isFrozen('generation_runs', row.run_id))) return true;
        const attemptIds = this.db().prepare('SELECT attempt_id FROM generation_attempts WHERE root_action_id=?').all(rootId) as { attempt_id: string }[];
        return attemptIds.some(row => this.isFrozen('generation_attempts', row.attempt_id));
    }
    discardCandidate(artifactId: string): void {
        const runId = this.db().prepare('SELECT run_id FROM generation_artifacts WHERE artifact_id=?').pluck().get(artifactId) as string | undefined;
        if (runId) this.assertPlotOutlineWritable(runId);
        this.db().prepare("UPDATE generation_artifacts SET status='discarded' WHERE artifact_id=?").run(artifactId);
    }
}
