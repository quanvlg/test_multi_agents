import { afterAll, describe, expect, it } from 'vitest';
import { claimNext, type Tx } from '../src/claim.js';
import { authorize } from '../src/authz.js';
import { purgeArtifacts } from '../src/retention.js';
import { advanceAttempt, type Fence } from '../src/lifecycle.js';
import { handoffIdempotent } from '../src/operations.js';
import { addProject, h64, hex, inTx, params, sql, uid, world, type World } from './fixtures.js';

afterAll(async () => {
  await sql.end();
});

const HANDOFF = {
  headCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
  manifestKey: 'manifests/probe',
  evidenceDigest: 'c'.repeat(64),
  usedTokens: 300,
  usedCostMicros: 50_000,
};

async function claimedAndRunning(tx: Tx, w: World): Promise<Fence> {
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
  for (const to of ['starting', 'running'] as const) {
    const a = await advanceAttempt(tx, f, to, w.now);
    if (a.kind !== 'ok') throw new Error(`advance: ${a.kind}`);
  }
  return f;
}

describe('T08: idempotency cho mutation', () => {
  it('cùng key và cùng payload: trả lại kết quả cũ, không tạo handoff thứ hai', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedAndRunning(tx, w);
      const key = { actorId: uid(), idempotencyKey: uid(), requestHash: h64() };
      const first = await handoffIdempotent(tx, key, f, HANDOFF, w.now);
      expect(first.kind).toBe('executed');
      const second = await handoffIdempotent(tx, key, f, HANDOFF, w.now);
      expect(second.kind).toBe('replay');
      if (first.kind === 'executed' && second.kind === 'replay') expect(second.body).toEqual(first.body);
      const [n] = await tx<{ n: string }[]>`select count(*)::text as n from handoffs where attempt_id = ${f.attemptId}`;
      expect(n?.n).toBe('1');
    });
  });

  it('cùng key nhưng khác payload: conflict (409)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedAndRunning(tx, w);
      const key = { actorId: uid(), idempotencyKey: uid(), requestHash: h64() };
      await handoffIdempotent(tx, key, f, HANDOFF, w.now);
      const r = await handoffIdempotent(tx, { ...key, requestHash: h64() }, f, HANDOFF, w.now);
      expect(r.kind).toBe('conflict');
    });
  });
});

describe('T09: retry do timeout không tạo attempt hay handoff mới', () => {
  it('gửi lại với key mới nhưng cùng fence sau handoff: bị từ chối (410), không có handoff thứ hai', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedAndRunning(tx, w);
      const first = await handoffIdempotent(
        tx,
        { actorId: uid(), idempotencyKey: uid(), requestHash: h64() },
        f,
        HANDOFF,
        w.now,
      );
      expect(first.kind).toBe('executed');
      const retry = await handoffIdempotent(
        tx,
        { actorId: uid(), idempotencyKey: uid(), requestHash: h64() },
        f,
        HANDOFF,
        w.now,
      );
      expect(retry.kind).toBe('rejected');
      if (retry.kind === 'rejected') expect(retry.status).toBe(410);
      const [n] = await tx<{ n: string }[]>`select count(*)::text as n from handoffs where attempt_id = ${f.attemptId}`;
      expect(n?.n).toBe('1');
      const [att] = await tx<
        { n: string }[]
      >`select count(*)::text as n from task_attempts where task_id = ${w.taskId}`;
      expect(att?.n).toBe('1');
    });
  });

  it('lỗi nghiệp vụ không được lưu: key bị gỡ, lần thử sau với cùng key vẫn xử lý được', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedAndRunning(tx, w);
      const key = { actorId: uid(), idempotencyKey: uid(), requestHash: h64() };
      const stale = await handoffIdempotent(tx, key, { ...f, generation: f.generation + 5 }, HANDOFF, w.now);
      expect(stale.kind).toBe('rejected');
      const ok = await handoffIdempotent(tx, key, f, HANDOFF, w.now);
      expect(ok.kind).toBe('executed');
    });
  });
});

describe('T35: ma trận AuthZ cross-project', () => {
  it('quyền đúng project được phép; khác project trả 404; thiếu quyền trả 403; membership bị tắt coi như không có', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const p2 = await addProject(tx, w.workerId, {}, w.now);
      const boss = uid();
      const owner = uid();
      const disabled = uid();
      const outsider = uid();
      await tx`insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by) values
        (${w.projectId}, ${boss}, 'boss', 'review', ${uid()}),
        (${w.projectId}, ${boss}, 'boss', 'read', ${uid()}),
        (${w.projectId}, ${owner}, 'owner', 'approve_risk', ${uid()}),
        (${w.projectId}, ${owner}, 'owner', 'read', ${uid()})`;
      await tx`insert into project_memberships (project_id, actor_id, actor_type, permission, enabled, granted_by)
               values (${p2.projectId}, ${disabled}, 'boss', 'review', false, ${uid()})`;

      expect(await authorize(tx, boss, w.projectId, 'review')).toEqual({ kind: 'allowed' });
      expect(await authorize(tx, boss, w.projectId, 'read')).toEqual({ kind: 'allowed' });
      expect(await authorize(tx, boss, w.projectId, 'approve_risk')).toEqual({ kind: 'forbidden' });
      expect(await authorize(tx, boss, p2.projectId, 'review')).toEqual({ kind: 'not_found' });
      expect(await authorize(tx, owner, w.projectId, 'approve_risk')).toEqual({ kind: 'allowed' });
      expect(await authorize(tx, disabled, p2.projectId, 'review')).toEqual({ kind: 'not_found' });
      expect(await authorize(tx, outsider, w.projectId, 'read')).toEqual({ kind: 'not_found' });
    });
  });
});

describe('T37: thu hồi grant giữa các lần claim', () => {
  it('grant bị tắt thì project không được claim; bật lại thì claim được', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`update project_worker_grants set enabled = false where project_id = ${w.projectId} and worker_id = ${w.workerId}`;
      expect((await claimNext(tx, params(w))).kind).toBe('none');
      await tx`update project_worker_grants set enabled = true where project_id = ${w.projectId} and worker_id = ${w.workerId}`;
      expect((await claimNext(tx, params(w))).kind).toBe('claimed');
    });
  });
});

describe('T36: giữ chỗ pháp lý chặn dọn dẹp', () => {
  it('artifact có legal_hold không bị xóa; artifact quá hạn không hold bị xóa; artifact mới giữ lại', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedAndRunning(tx, w);
      const hr = await handoffIdempotent(
        tx,
        { actorId: uid(), idempotencyKey: uid(), requestHash: h64() },
        f,
        HANDOFF,
        w.now,
      );
      if (hr.kind !== 'executed' || hr.status !== 200) throw new Error('handoff thất bại');
      const handoffId = hr.body.handoffId;
      if (!handoffId) throw new Error('thiếu handoffId');
      const old = new Date('2020-01-01T00:00:00Z');
      const insertArt = (legal: boolean, created: Date) => tx`
        insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status, legal_hold, created_at)
        values (${uid()}, ${w.projectId}, ${w.taskId}, ${handoffId}, ${'k-' + hex(12)}, 'v1', ${h64()}, 10, 'text/plain', 'finalized', ${legal}, ${created})`;
      await insertArt(true, old);
      await insertArt(false, old);
      await insertArt(false, new Date());

      const cutoff = new Date(Date.now() - 90 * 86_400_000);
      expect(await purgeArtifacts(tx, cutoff)).toBe(1);
      const [left] = await tx<
        { n: string }[]
      >`select count(*)::text as n from artifacts where handoff_id = ${handoffId}`;
      expect(left?.n).toBe('2');
      const [held] = await tx<
        { n: string }[]
      >`select count(*)::text as n from artifacts where handoff_id = ${handoffId} and legal_hold`;
      expect(held?.n).toBe('1');
    });
  });
});
