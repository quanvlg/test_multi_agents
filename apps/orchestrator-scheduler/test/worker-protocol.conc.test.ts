import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expireLease, retryDue } from '../src/lifecycle.js';
import { advanceClock, MockWorker, type Clock } from './harness/mock-worker.js';
import { assertConcDb, count, project, reset, setup, sql, uid, type Setup } from './committed-fixtures.js';

/**
 * Kịch bản giao thức bằng mock Worker (bước 8), trên database commit thật *_conc.
 * Mỗi kịch bản mô phỏng một chuỗi sự kiện: claim, start, heartbeat, mất kết nối, hết hạn lease,
 * retry, worker quay lại, và kiểm tra fencing từ chối những gì phải từ chối.
 */

beforeAll(assertConcDb);
afterAll(async () => {
  await sql.end();
});

const RETRY_BACKOFF_S = 60;
const LEASE_TTL_S = 90;

interface Env {
  s: Setup;
  projectId: string;
  taskId: string;
  clock: Clock;
  w1: MockWorker;
  w2: MockWorker;
}

/** Một worker-pool gồm hai worker cùng quyền trên một project có một task. */
async function env(): Promise<Env> {
  const s = await setup(10, 2, 1);
  const p = await project(s.workers, 1);
  const clock: Clock = { now: new Date() };
  const w1 = new MockWorker(s.workers[0] ?? '', s.epoch, clock);
  const w2 = new MockWorker(s.workers[1] ?? '', s.epoch, clock);
  return { s, projectId: p.projectId, taskId: p.taskIds[0] ?? '', clock, w1, w2 };
}

async function taskStatus(e: Env): Promise<string> {
  const [r] = await sql<
    { status: string }[]
  >`select status from tasks where project_id = ${e.projectId} and id = ${e.taskId}`;
  return r?.status ?? 'missing';
}

async function openSlots(): Promise<number> {
  return count(sql<{ n: string }[]>`select count(*)::text as n from capacity_reservations where released_at is null`);
}

describe('giao thức: đường đi bình thường', () => {
  beforeEach(reset);
  it('claim → start → heartbeat đúng hạn → handoff: task handoff_pending, slot giải phóng', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');
    for (let i = 0; i < 3; i++) {
      e.clock.now = new Date(e.clock.now.getTime() + 15_000);
      expect((await e.w1.renew()).kind).toBe('ok');
    }
    expect((await e.w1.handoff()).kind).toBe('ok');
    expect(await taskStatus(e)).toBe('handoff_pending');
    expect(await openSlots()).toBe(0);
  });
});

describe('giao thức: worker bị mất kết nối (zombie)', () => {
  beforeEach(reset);
  it('lease hết hạn → retry; worker cũ quay lại, heartbeat và handoff đều bị từ chối vì generation đã đổi', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');

    // w1 mất kết nối: không heartbeat. Lease hết hạn sau 90 giây.
    e.clock.now = new Date(e.clock.now.getTime() + (LEASE_TTL_S + 30) * 1000);
    const exp = await sql.begin((tx) => expireLease(tx, e.projectId, e.taskId, e.clock.now));
    expect(exp).toEqual({ kind: 'expired', next: 'retry_wait', quarantined: false });
    expect(await taskStatus(e)).toBe('retry_wait');

    // Chưa đến hạn retry thì không chuyển được.
    expect((await sql.begin((tx) => retryDue(tx, e.projectId, e.taskId, e.clock.now))).kind).toBe('invalid_state');
    advanceClock(e.clock, RETRY_BACKOFF_S + 1);
    expect((await sql.begin((tx) => retryDue(tx, e.projectId, e.taskId, e.clock.now))).kind).toBe('ok');

    // w2 nhận task với generation mới.
    const c2 = await e.w2.claim();
    expect(c2.kind).toBe('claimed');
    if (c2.kind === 'claimed') expect(c2.generation).toBe(2);

    // w1 quay lại: heartbeat và handoff bị từ chối (stale: generation cũ).
    expect(await e.w1.renew()).toEqual({ kind: 'fence', reason: 'stale' });
    expect(await e.w1.handoff()).toEqual({ kind: 'fence', reason: 'stale' });
    const handoffs = await count(
      sql<{ n: string }[]>`select count(*)::text as n from handoffs where task_id = ${e.taskId}`,
    );
    expect(handoffs).toBe(0);
  });

  it('lease hết hạn khi process còn sống: worker bị quarantine, không nhận task mới', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');
    if (e.w1.fence) {
      await sql`update task_attempts set process_state = 'alive' where id = ${e.w1.fence.attemptId}`;
    }
    advanceClock(e.clock, LEASE_TTL_S + 30);
    const exp = await sql.begin((tx) => expireLease(tx, e.projectId, e.taskId, e.clock.now));
    expect(exp).toEqual({ kind: 'expired', next: 'retry_wait', quarantined: true });
    const [wk] = await sql<{ status: string }[]>`select status from workers where id = ${e.w1.workerId}`;
    expect(wk?.status).toBe('quarantined');
    // w1 bị quarantine nên không nhận task dù còn task sẵn sàng (task đã về retry_wait).
    advanceClock(e.clock, RETRY_BACKOFF_S + 1);
    await sql.begin((tx) => retryDue(tx, e.projectId, e.taskId, e.clock.now));
    expect((await e.w1.claim()).kind).toBe('none');
  });

  it('heartbeat sau khi lease đã hết hạn không hồi sinh được lease (expired)', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');
    advanceClock(e.clock, LEASE_TTL_S + 1);
    expect(await e.w1.renew()).toEqual({ kind: 'fence', reason: 'expired' });
  });
});

describe('giao thức: rotate epoch (restore backup)', () => {
  beforeEach(reset);
  it('sau khi đổi control_epoch, handoff của worker cũ bị từ chối (epoch, 410)', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');
    const newEpoch = uid();
    await sql`insert into control_epochs (id, reason, created_by) values (${newEpoch}, 'backup_restore', ${uid()})`;
    await sql`update system_state set current_epoch = ${newEpoch} where id = 1`;
    expect(await e.w1.handoff()).toEqual({ kind: 'fence', reason: 'epoch' });
  });
});

describe('giao thức: hủy khi mất kết nối và xác nhận bằng Proof-of-Stop', () => {
  beforeEach(reset);
  it('hủy trong lúc mất kết nối giữ slot; khi worker quay lại với Proof-of-Stop thì task cancelled và slot được giải phóng', async () => {
    const e = await env();
    expect((await e.w1.claim()).kind).toBe('claimed');
    expect((await e.w1.start()).kind).toBe('ok');
    expect((await e.w1.requestCancelViaFence()).kind).toBe('ok');
    expect(await taskStatus(e)).toBe('cancel_requested');

    // w1 mất kết nối; lease hết hạn lúc đang hủy.
    advanceClock(e.clock, LEASE_TTL_S + 30);
    const pending = await sql.begin((tx) => expireLease(tx, e.projectId, e.taskId, e.clock.now));
    expect(pending).toEqual({ kind: 'expired', next: 'cancel_pending', quarantined: false });
    expect(await taskStatus(e)).toBe('cancel_requested');
    expect(await openSlots()).toBe(1);

    // w1 quay lại và báo đã dừng.
    expect(await e.w1.stopAck('proof-' + uid())).toEqual({ kind: 'ok' });
    expect(await taskStatus(e)).toBe('cancelled');
    expect(await openSlots()).toBe(0);
  });
});
