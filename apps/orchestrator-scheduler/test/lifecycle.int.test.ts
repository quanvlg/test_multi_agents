import { afterAll, describe, expect, it } from 'vitest';
import { claimNext, type Tx } from '../src/claim.js';
import {
  advanceAttempt,
  confirmCancel,
  expireLease,
  handoff,
  requestCancel,
  revokeAttempt,
  type Fence,
} from '../src/lifecycle.js';
import { inTx, params, sql, uid, world, type World } from './fixtures.js';

afterAll(async () => {
  await sql.end();
});

const MS = 1000;

/** Claim một attempt và trả fence của nó. */
async function claimed(tx: Tx, w: World): Promise<Fence> {
  const r = await claimNext(tx, params(w));
  if (r.kind !== 'claimed') throw new Error(`claim không thành công: ${r.kind}`);
  return {
    projectId: r.projectId,
    taskId: r.taskId,
    attemptId: r.attemptId,
    workerId: w.workerId,
    generation: r.generation,
    controlEpoch: w.epoch,
  };
}

/** Đưa attempt từ claimed sang running (qua starting). */
async function running(tx: Tx, f: Fence, now: Date): Promise<void> {
  expectOk(await advanceAttempt(tx, f, 'starting', now));
  expectOk(await advanceAttempt(tx, f, 'running', now));
}

function expectOk(r: { kind: string }): void {
  if (r.kind !== 'ok') throw new Error(`mong đợi ok, nhận ${r.kind}: ${JSON.stringify(r)}`);
}

const HANDOFF_INPUT = {
  headCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
  manifestKey: 'manifests/probe',
  evidenceDigest: 'c'.repeat(64),
  usedTokens: 500,
  usedCostMicros: 100_000,
};

async function taskStatus(tx: Tx, projectId: string, taskId: string): Promise<string> {
  const [r] = await tx<
    { status: string }[]
  >`select status from tasks where project_id = ${projectId} and id = ${taskId}`;
  return r?.status ?? 'missing';
}

async function activeCount(tx: Tx, workerId: string): Promise<{ global: number; worker: number }> {
  const [g] = await tx<{ active_count: number }[]>`select active_count from global_capacity where id = 1`;
  const [w] = await tx<{ active_count: number }[]>`select active_count from workers where id = ${workerId}`;
  return { global: g?.active_count ?? -1, worker: w?.active_count ?? -1 };
}

describe('handoff (§5.1, §6.2)', () => {
  it('handoff hợp lệ: task → handoff_pending, lease completed, attempt succeeded, slot và budget được giải phóng', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      const r = await handoff(tx, f, HANDOFF_INPUT, w.now);
      expect(r.kind).toBe('ok');
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('handoff_pending');
      const [lease] = await tx<{ state: string }[]>`select state from task_leases where attempt_id = ${f.attemptId}`;
      expect(lease?.state).toBe('completed');
      const [att] = await tx<{ state: string }[]>`select state from task_attempts where id = ${f.attemptId}`;
      expect(att?.state).toBe('succeeded');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
      const [b] = await tx<
        { status: string; settled_tokens: string }[]
      >`select status, settled_tokens from budget_reservations where attempt_id = ${f.attemptId}`;
      expect(b?.status).toBe('settled');
      expect(Number(b?.settled_tokens)).toBe(500);
    });
  });

  it('T07: fence với generation cũ bị từ chối (stale), không đổi trạng thái', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      const r = await handoff(tx, { ...f, generation: f.generation - 1 }, HANDOFF_INPUT, w.now);
      expect(r).toEqual({ kind: 'fence', reason: 'stale' });
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('executing');
    });
  });

  it('T07: fence với epoch cũ bị từ chối (epoch, 410), sau khi đổi current_epoch', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      const newEpoch = uid();
      await tx`insert into control_epochs (id, reason, created_by) values (${newEpoch}, 'backup_restore', ${uid()})`;
      await tx`update system_state set current_epoch = ${newEpoch} where id = 1`;
      const r = await handoff(tx, f, HANDOFF_INPUT, w.now);
      expect(r).toEqual({ kind: 'fence', reason: 'epoch' });
    });
  });

  it('handoff khi attempt chưa running (còn claimed) bị từ chối', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      const r = await handoff(tx, f, HANDOFF_INPUT, w.now);
      expect(r.kind).toBe('invalid_state');
    });
  });

  it('sau thu hồi, handoff trễ bị từ chối (expired, 410)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      expectOk(await revokeAttempt(tx, f, w.now));
      expect(await handoff(tx, f, HANDOFF_INPUT, w.now)).toEqual({ kind: 'fence', reason: 'expired' });
    });
  });

  it('lease đã hết hạn: handoff bị từ chối (expired)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      const late = new Date(w.now.getTime() + 120 * MS);
      expect(await handoff(tx, f, HANDOFF_INPUT, late)).toEqual({ kind: 'fence', reason: 'expired' });
    });
  });
});

describe('T04: rollback giữa claim không để lại orphan', () => {
  it('claim trong savepoint rồi lỗi: không còn attempt, lease, reservation, counter', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      try {
        await tx.savepoint(async (sp) => {
          await claimNext(sp, params(w));
          throw new Error('lỗi giả lập giữa claim');
        });
      } catch (e) {
        expect((e as Error).message).toContain('lỗi giả lập');
      }
      const [n] = await tx<{ n: string }[]>`select count(*)::text as n from task_attempts where task_id = ${w.taskId}`;
      expect(n?.n).toBe('0');
      const [l] = await tx<{ n: string }[]>`select count(*)::text as n from task_leases where task_id = ${w.taskId}`;
      expect(l?.n).toBe('0');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
      expect(await taskStatus(tx, w.projectId, w.taskId)).toBe('ready');
    });
  });
});

describe('T10: drain giữ task đang chạy', () => {
  it('worker draining: attempt đang chạy vẫn handoff được, nhưng không claim thêm', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      await tx`update workers set status = 'draining' where id = ${w.workerId}`;
      expect((await handoff(tx, f, HANDOFF_INPUT, w.now)).kind).toBe('ok');
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });
});

describe('T11: hủy offline giữ cancel_requested tới khi có Proof-of-Stop', () => {
  it('cancel_requested giữ slot; không có proof thì không xác nhận; có proof thì cancelled và giải phóng', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      expectOk(await requestCancel(tx, f, w.now));
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('cancel_requested');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 1, worker: 1 });

      expect((await confirmCancel(tx, f, null, w.now)).kind).toBe('invalid_state');
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('cancel_requested');

      expectOk(await confirmCancel(tx, f, 'proof-1', w.now));
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('cancelled');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
      const [b] = await tx<
        { status: string }[]
      >`select status from budget_reservations where attempt_id = ${f.attemptId}`;
      expect(b?.status).toBe('released');
    });
  });
});

describe('T12: lease hết hạn trong mất kết nối', () => {
  it('lease hết hạn với process còn sống: slot giải phóng, task retry_wait, worker quarantined', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await tx`update task_attempts set process_state = 'alive' where id = ${f.attemptId}`;
      const r = await expireLease(tx, f.projectId, f.taskId, new Date(w.now.getTime() + 120 * MS));
      expect(r).toEqual({ kind: 'expired', next: 'retry_wait', quarantined: true });
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('retry_wait');
      const [t] = await tx<{ next_retry_at: Date | null }[]>`select next_retry_at from tasks where id = ${f.taskId}`;
      expect(t?.next_retry_at).not.toBeNull();
      const [wk] = await tx<{ status: string }[]>`select status from workers where id = ${w.workerId}`;
      expect(wk?.status).toBe('quarantined');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
    });
  });

  it('lease hết hạn khi process không chạy: không quarantine', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await claimed(tx, w);
      const r = await expireLease(tx, w.projectId, w.taskId, new Date(w.now.getTime() + 120 * MS));
      expect(r).toEqual({ kind: 'expired', next: 'retry_wait', quarantined: false });
      const [wk] = await tx<{ status: string }[]>`select status from workers where id = ${w.workerId}`;
      expect(wk?.status).toBe('active');
    });
  });

  it('hết ngân sách retry (attempt_count = max_attempts): chuyển blocked, không retry_wait', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { attemptCount: 2 }); // claim sẽ đưa lên 3 = max
      await claimed(tx, w);
      const r = await expireLease(tx, w.projectId, w.taskId, new Date(w.now.getTime() + 120 * MS));
      expect(r).toEqual({ kind: 'expired', next: 'blocked', quarantined: false });
      expect(await taskStatus(tx, w.projectId, w.taskId)).toBe('blocked');
    });
  });

  it('không giải phóng hai lần: sau khi lease đã expired, gọi lại trả none và counter không âm', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await claimed(tx, w);
      const late = new Date(w.now.getTime() + 120 * MS);
      expect((await expireLease(tx, w.projectId, w.taskId, late)).kind).toBe('expired');
      expect((await expireLease(tx, w.projectId, w.taskId, late)).kind).toBe('none');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
    });
  });
});

describe('thu hồi cứng', () => {
  it('revoke attempt đang chạy: attempt và lease revoked, task blocked, slot giải phóng', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimed(tx, w);
      await running(tx, f, w.now);
      expectOk(await revokeAttempt(tx, f, w.now));
      expect(await taskStatus(tx, f.projectId, f.taskId)).toBe('blocked');
      const [att] = await tx<{ state: string }[]>`select state from task_attempts where id = ${f.attemptId}`;
      expect(att?.state).toBe('revoked');
      expect(await activeCount(tx, w.workerId)).toEqual({ global: 0, worker: 0 });
    });
  });
});
