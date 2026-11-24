import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { registerArtifact } from '../src/artifact-store.js';
import { claimNext, type Tx } from '../src/claim.js';
import { advanceAttempt, handoff, type Fence } from '../src/lifecycle.js';
import { inTx, params, sql, uid, world, type World } from './fixtures.js';

afterAll(async () => {
  await sql.end();
});

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Claim, đưa attempt sang running và nộp handoff; trả handoff_id để gắn artifact. */
async function makeHandoff(tx: Tx, w: World): Promise<{ handoffId: string; actorId: string }> {
  const r = await claimNext(tx, params(w));
  if (r.kind !== 'claimed') throw new Error(`claim: ${r.kind}`);
  const f: Fence = {
    projectId: r.projectId,
    taskId: r.taskId,
    attemptId: r.attemptId,
    workerId: w.workerId,
    generation: r.generation,
    controlEpoch: w.epoch,
  };
  await advanceAttempt(tx, f, 'starting', w.now);
  await advanceAttempt(tx, f, 'running', w.now);
  const h = await handoff(
    tx,
    f,
    {
      headCommit: 'a'.repeat(40),
      baseCommit: 'b'.repeat(40),
      manifestKey: 'manifests/t18',
      evidenceDigest: 'c'.repeat(64),
      usedTokens: 1,
      usedCostMicros: 1,
    },
    w.now,
  );
  if (h.kind !== 'ok' || !h.handoffId) throw new Error(`handoff: ${h.kind}`);
  return { handoffId: h.handoffId, actorId: uid() };
}

const CONTENT = new TextEncoder().encode('bằng chứng test T18');

async function register(
  tx: Tx,
  w: World,
  handoffId: string,
  actorId: string,
  over: Partial<{ sha: string; size: number }>,
) {
  return registerArtifact(tx, {
    id: uid(),
    projectId: w.projectId,
    taskId: w.taskId,
    handoffId,
    storageKey: `artifacts/${uid()}`,
    objectVersion: 'v1',
    mediaType: 'application/json',
    declaredSha256: over.sha ?? sha(CONTENT),
    declaredSizeBytes: over.size ?? CONTENT.byteLength,
    content: CONTENT,
    actorId,
    correlationId: uid(),
  });
}

describe('Artifact Store (T18)', () => {
  it('đúng hash và size: finalized, có dòng audit artifact_finalized', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const { handoffId, actorId } = await makeHandoff(tx, w);
      const r = await register(tx, w, handoffId, actorId, {});
      expect(r.verdict).toEqual({ status: 'finalized' });
      const [row] = await tx<{ status: string }[]>`select status from artifacts where id = ${r.id}`;
      expect(row?.status).toBe('finalized');
      const [audit] = await tx<{ action: string }[]>`select action from audit_logs where resource_id = ${r.id}`;
      expect(audit?.action).toBe('artifact_finalized');
    });
  });

  it('sai hash: quarantined, audit ghi sha256_mismatch', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const { handoffId, actorId } = await makeHandoff(tx, w);
      const r = await register(tx, w, handoffId, actorId, { sha: '0'.repeat(64) });
      expect(r.verdict).toEqual({ status: 'quarantined', reasons: ['sha256_mismatch'] });
      const [row] = await tx<{ status: string }[]>`select status from artifacts where id = ${r.id}`;
      expect(row?.status).toBe('quarantined');
      const [audit] = await tx<
        { details: { reasons: string[] } }[]
      >`select details from audit_logs where resource_id = ${r.id}`;
      expect(audit?.details.reasons).toEqual(['sha256_mismatch']);
    });
  });

  it('sai size: quarantined với size_mismatch', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const { handoffId, actorId } = await makeHandoff(tx, w);
      const r = await register(tx, w, handoffId, actorId, { size: CONTENT.byteLength + 1 });
      expect(r.verdict).toEqual({ status: 'quarantined', reasons: ['size_mismatch'] });
    });
  });
});
