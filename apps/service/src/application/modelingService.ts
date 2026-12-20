import { prepareArtwork } from './prepareArtwork.js';
import { modelingPoseValuesForRig } from '@standrig/core/modeling';
import { previewParameterValuesForRig } from '@standrig/core/parameters';
import {prepareRepairScorer} from './repairEvidence.js';
import { compareMeshes } from './observation.js';
import { comparisonSchema } from '@standrig/contracts';
import { loadRenderAssets } from '@standrig/core/serverRenderer';
import type { SourceArtwork } from '@standrig/core/artworkExtension';
import { qaSchema, transactionSchema } from '@standrig/contracts';
import { summarizeRig, validateRig } from '@standrig/core/inspect';
import { migrateRigDocument } from '@standrig/core/migration';
import { executeModelingOperation, type ModelingOperation } from '@standrig/core/modelingOps';
import { auditPhysicsSafety } from '@standrig/core/physicsSafety';
import { decodeTexturePng } from '@standrig/core/serverPng';
import type { RigDocument } from '@standrig/core/types';
import { createHash, randomUUID } from 'node:crypto';
import { publishArtwork } from './artworkPublication.js';
import { normalizeModelingTransactionResult } from '../modelingTransactionResult.js';
import type { ModelingContext } from './context.js';
import { fullRigRevision, loadArtMeshAlphaSamplers, modelingOperationGateIssues, readRigFile, writeRigFile } from './modelingSupport.js';
import { runServiceQa, type QaProgress } from '../qaRunner.js';
import { externalizeRigAssets } from '@standrig/core/assetManifest';
import { assetHash, pngBytes } from '../assetStorage.js';
import { readRigSnapshot } from './modelingSupport.js';
import { fileStamp } from '../fileStamp.js';
export class ApplicationError extends Error {
    constructor(public status: number, message: string, public details: Record<string, unknown> = {}) { super(message); }
}
/** Owns model persistence for the default API: validate -> QA -> CAS -> checkpoint -> atomic replace. */
export class ModelingService {
    private queue: Promise<unknown> = Promise.resolve();
    constructor(readonly context: ModelingContext, private onCommit: (rig: RigDocument) => void) { }
    async checkpoint(rig?: RigDocument) {
        const current = rig ?? await readRigFile(this.context.rigPath);
        return this.context.checkpoints.create(current,fullRigRevision(current),{owned:rig===undefined});
    }
    execute(input: unknown, options: { owned?: boolean; signal?: AbortSignal; progress?: (value: QaProgress) => void } = {}) {
        const result = this.queue.catch(() => { }).then(() => { options.signal?.throwIfAborted(); return this.apply(input, options); });
        this.queue = result;
        return result;
    }
    private async apply(raw: unknown, options: { owned?: boolean; signal?: AbortSignal; progress?: (value: QaProgress) => void }) {
        options.progress?.({stage:'validating'});
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            throw new ApplicationError(400, 'expected an object');
        const body = raw as Record<string, unknown>;
        const kind = body.kind ?? 'operations';
        if (!['operations', 'import', 'restore'].includes(String(kind)))
            throw new ApplicationError(400, 'invalid transaction kind');
        let operations: ModelingOperation[] = [];
        let qaRequest;
        let commit = false;
        let expectedRevision: string;
        if (kind === 'operations') {
            const { kind: _kind, ...envelope } = body;
            const parsed = transactionSchema.safeParse(envelope);
            if (!parsed.success)
                throw new ApplicationError(400, 'invalid transaction schema', { issues: parsed.error.issues });
            ({ operations, qa: qaRequest, commit, expectedRevision } = parsed.data);
        }
        else {
            const allowed = new Set(kind === 'import' ? ['kind', 'rig', 'expectedRevision', 'commit', 'qa'] : ['kind', 'checkpointId', 'expectedRevision', 'commit']);
            if (Object.keys(body).some(k => !allowed.has(k)) || typeof body.expectedRevision !== 'string' || !body.expectedRevision || (body.commit !== undefined && typeof body.commit !== 'boolean'))
                throw new ApplicationError(400, 'invalid replacement transaction schema');
            expectedRevision = body.expectedRevision;
            commit = body.commit === true;
            if (kind === 'import') {
                const parsed = qaSchema.safeParse(body.qa);
                if (!parsed.success)
                    throw new ApplicationError(400, 'import requires valid qa', { issues: parsed.error.issues });
                qaRequest = parsed.data;
                if (!body.rig || typeof body.rig !== 'object' || Array.isArray(body.rig))
                    throw new ApplicationError(400, 'import requires rig');
            }
        }
        const currentSnapshot = await readRigSnapshot(this.context.rigPath);
        const current = currentSnapshot.rig;
        const revisionBefore = fullRigRevision(current);
        if (expectedRevision !== revisionBefore)
            throw new ApplicationError(409, 'revision mismatch', { code:'STALE_REVISION', retryable:false, revisionBefore, summary: summarizeRig(current) });
        let candidate: RigDocument;
        const artwork = new Map<string,SourceArtwork>();
        const extensionHashes = new Map<string,string>();
        const operationResults = [];
        const operationGateIssues: ReturnType<typeof modelingOperationGateIssues> = [];
        let artMeshSampler;
        if (kind === 'import') {
            candidate = migrateRigDocument((options.owned ? body.rig : structuredClone(body.rig)) as RigDocument);
            if(options.owned)delete body.rig;
        }
        else if (kind === 'restore') {
            if (typeof body.checkpointId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.checkpointId))
                throw new ApplicationError(400, 'invalid checkpoint id');
            candidate = migrateRigDocument(await this.context.checkpoints.restore(body.checkpointId));
        }
        else {
            candidate = structuredClone(current);
            const samplerRig = operations.some(operation => operation.action.type === 'role-confirm') ? structuredClone(current) : current;
            for (const operation of operations)
                if (operation.action.type === 'role-confirm')
                    executeModelingOperation(samplerRig, operation, { dryRun: false });
            const extensions=operations.flatMap(o=>o.action.type==="artwork-extend"?[o.action]:[]);
            if(extensions.length){
                const assets=await loadRenderAssets(current,this.context.publicDir);
                for(const action of extensions){
                    const source=assets.get(action.sourceAssetId);
                    if(!source)throw new ApplicationError(400,"Missing extension source");
                    const pixelHash=assetHash(new Uint8Array(source.image.data.buffer,source.image.data.byteOffset,source.image.data.byteLength));
                    if(pixelHash!==action.pixelHash)throw new ApplicationError(409,"Artwork has changed");
                    if(source.externalDigest)extensionHashes.set(action.sourceAssetId,source.externalDigest);
                    artwork.set(action.sourceAssetId,{image:source.image,pixelHash});
                }
            }
            const loaded = await loadArtMeshAlphaSamplers(samplerRig, this.context.publicDir, operations);
            artMeshSampler = { requiredAssetIds: loaded.requiredAssetIds, loadedAssetIds: loaded.loadedAssetIds, skipped: loaded.skipped };
            if(new Set(operations.map(o=>o.id)).size!==operations.length)throw new ApplicationError(400,'Duplicate operation ID');
            const base=previewParameterValuesForRig(candidate);
            const poses=qaRequest?.poseSamples?.map(s=>({...base,...s.values}))??qaRequest?.poses?.map(id=>modelingPoseValuesForRig(candidate,id,base)??base);
            for (const operation of operations) {
                const a=operation.action;
                if((a.type==='artwork-diff'||a.type==='blend-constraint-inspect')&&commit)throw new ApplicationError(400,a.type+' is read only');
                if(a.type==='repair-local'&&(operations.length!==1||commit&&(!a.autoCommit||!body.expectedCandidateHash)))throw new ApplicationError(400,'Repair requires an isolated operation and explicit autoCommit with preview hash for saving');
                const images=(a.type==='artwork-diff'||a.type==='artwork-remap')?await prepareArtwork(candidate,a.source,this.context.publicDir,revisionBefore):undefined;
                try {
                    const repairScore=a.type==='repair-local'?await prepareRepairScorer(candidate,this.context.publicDir,a.referencePng):undefined;
                    operationResults.push(executeModelingOperation(candidate,operation,{dryRun:false,poses,images,repairScore,assetAlphaSamplers:loaded.samplers,artwork}));
                } catch(error){
                    const message=error instanceof Error?error.message:String(error);
                    const code=message.match(/^([A-Z]+_[A-Z_]+)/)?.[1];
                    if(!code)throw error;
                    throw new ApplicationError(code.startsWith('STALE_')?409:400,message,{code,operationId:operation.id,target:operation.target,retryable:false,
                        suggestion:code.startsWith('STALE_')?'Observe the new revision and topology before replanning':'Review affected references and the requested edit'});
                }
            }
            operationGateIssues.push(...modelingOperationGateIssues(operations, operationResults));
        }
        const validation = validateRig(candidate);
        const externalHashes = new Map<string, string>();
        if (validation.ok) {
            for (const [index, asset] of candidate.assets.entries()) {
                options.signal?.throwIfAborted();
                if (kind === "operations" && asset.src.startsWith("data:")) continue;
                try {
                    const bytes = await pngBytes(asset, this.context.publicDir);
                    if (kind !== "operations" || !asset.sha256) decodeTexturePng(bytes);
                    if (!asset.src.startsWith('data:')) externalHashes.set(asset.id, extensionHashes.get(asset.id) ?? assetHash(bytes));
                } catch (error) {
                    validation.issues.push({ severity:'error', code:'invalid-png-asset', path:`assets[${index}].src`, message:`Asset ${asset.id}: ${String(error)}` });
                    validation.errorCount++;
                    validation.issueCount++;
                    validation.ok = false;
                }
            }
        }
        const physicsSafety = auditPhysicsSafety(candidate);
        options.signal?.throwIfAborted();
        const qa = validation.ok && qaRequest ? await runServiceQa(candidate, this.context.publicDir, qaRequest, this.context.qaOptions, options.progress, options.signal) : undefined;
        const single=operations[0];
        const coverage=single?.action.type==='repair-local'?operationResults[0]?.details?.coverage:undefined;
        // Restoring a known checkpoint may intentionally return to an empty/unrigged model.
        const passed = validation.ok && (kind === 'restore' || physicsSafety.pass) && (qa?.ok ?? true) && !(artMeshSampler?.skipped.length) && !operationGateIssues.length;
        const comparison=body.compare && !commit && validation.ok ? await compareMeshes(current,candidate,this.context.publicDir,comparisonSchema.parse(body.compare)) : undefined;
        // Prepare deterministic external references for both dry-run and commit; no files yet.
        const hasNewAssets=artwork.size>0||operations.some(o=>o.action.type==='artwork-remap');
        const importedAssets = (kind==='import'||kind==='restore'||hasNewAssets) && passed
            ? await externalizeRigAssets(hasNewAssets ? {...candidate,assets:candidate.assets.slice(current.assets.length)} : candidate,'/assets',{owned:true})
            : undefined;
        const evidence = { coverage, comparison, revisionBefore, operationResults, operationGateIssues, validation, physicsSafety, qa, artMeshSampler, summary: summarizeRig(candidate) };
        if (commit && !passed)
            throw new ApplicationError(422, 'transaction gate failed', { ...evidence, committed: false });
        let rollbackCheckpoint;
        const revisionAfter = fullRigRevision(candidate);
        // The proof binds the trial to the reviewed QA conditions and ordered commands.
        // The separate authorization flag is allowed to change at commit.
        const reviewed=operations.map(op=>op.action.type==='repair-local'?{...op,action:{...op.action,autoCommit:undefined}}:op);
        const candidateHash=createHash('sha256').update(JSON.stringify([revisionBefore,revisionAfter,reviewed,qaRequest])).digest('hex');
        if(body.expectedCandidateHash!==undefined && body.expectedCandidateHash!==candidateHash)
            throw new ApplicationError(409,'STALE_CANDIDATE',{candidateHash});
        if (commit) {
            const assertRevision = async()=>{
                if(await fileStamp(this.context.rigPath)===currentSnapshot.stamp)return;
                const latest=await readRigSnapshot(this.context.rigPath),revision=fullRigRevision(latest.rig);
                if(revision!==revisionBefore)throw new ApplicationError(409,'revision changed during transaction',{revisionBefore,currentRevision:revision});
            };
            await assertRevision();
            options.signal?.throwIfAborted();
            options.progress?.({stage:'committing'});
            rollbackCheckpoint = await this.context.checkpoints.create(current,revisionBefore,{owned:true});
            await publishArtwork(this.context,importedAssets, async () => {
            // Check the exact external content after QA and checkpoint I/O, including ordinary edits.
            for (const asset of candidate.assets) {
                const checked = externalHashes.get(asset.id);
                if (!checked) continue;
                const digest = await pngBytes(asset, this.context.publicDir).then(assetHash, () => undefined);
                if (digest !== checked) throw new ApplicationError(409, 'Asset changed during validation: ' + asset.id);
            }
            options.signal?.throwIfAborted();
            await assertRevision();
            await writeRigFile(this.context.rigPath, candidate);
            });
            this.context.journal.push({ id: randomUUID(), appliedAt: new Date().toISOString(), revisionBefore, revisionAfter, operationIds: kind === 'operations' ? operations.map(o => o.id) : [String(kind)] });
            if (this.context.journal.length > 30)
                this.context.journal.shift();
            this.onCommit(candidate);
        }
        const transactionResult = normalizeModelingTransactionResult({ committed: commit && passed, dryRun: !commit, revisionBefore, revisionAfter, operationResults, operationGateIssues });
        return { ok: passed, candidateHash, kind, committed: commit && passed, dryRun: !commit, ...evidence, revisionAfter, transactionResult, noWrite: transactionResult.noWrite, rollbackCheckpoint, history: { scope: 'server-memory', persisted: false } };
    }
}
