import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Tx } from '../src/claim.js';
import { PR_REQUESTED, consumeOnce, queueIntegration, SimulatedCrash, type GitPort } from '../src/integration.js';
import { recordMergeProvenance } from '../src/merge-provenance.js';
import { ackDelivered, leaseDue, OUTBOX_MAX_ATTEMPTS, purgeDeliveredOutbox } from '../src/outbox.js';
import { MockWorker, type Clock } from './harness/mock-worker.js';
import { assertConcDb, count, project, reset, setup, sql, uid } from './committed-fixtures.js';

/**
 * Outbox và Git Integration (T26, T28, T29) trên database commit thật *_conc.
 * Git là FakeGit trong tiến trình; chưa có Git provider thật. Crash và timeout được mô phỏng.
 */

beforeAll(assertConcDb);
beforeEach(reset);
afterAll(async () => {
  await sql.end();
});

const VIS_MS = 60_000;

class FakeGit implements GitPort {
  readonly prs = new Map<string, { number: string; head: string }>(); // marker → PR
  readonly branches = new Map<string, string>();
  creates = 0;
  private seq = 100;
  /** Lỗi kế tiếp của createPr: PR đã được tạo nhưng phía gọi nhận timeout. */
  failNextCreateAfterCreating = false;

  ensureBranch(name: string, sha: string): Promise<void> {
    this.branches.set(name, sha);
    return Promise.resolve();
  }

  findPr(input: { head: string; marker: string }): Promise<{ number: string } | null> {
    const pr = this.prs.get(input.marker);
    return Promise.resolve(pr && pr.head === input.head ? { number: pr.number } : null);
  }

  createPr(input: { title: string; head: string; base: string; body: string }): Promise<{ number: string }> {
    this.creates++;
    const n = String(this.seq++);
    this.prs.set(input.body, { number: n, head: input.head });
    if (this.failNextCreateAfterCreating) {
      this.failNextCreateAfterCreating = false;
      const e = new Error('timeout sau khi tạo PR');
      e.name = 'GitTimeout';
      return Promise.reject(e);
    }
    return Promise.resolve({ number: n });
  }
}

interface Env {
  clock: Clock;
  projectId: string;
  taskId: string;
  handoffId: string;
  resultDigest: string;
  headCommit: string;
}

/** Một task đã nộp handoff (đi qua giao thức mock Worker), sẵn sàng để xếp hàng tích hợp. */
async function env(): Promise<Env> {
  const s = await setup(10, 1);
  const p = await project(s.workers, 1);
  const clock: Clock = { now: new Date() };
  const w = new MockWorker(s.workers[0] ?? '', s.epoch, clock);
  expect((await w.claim()).kind).toBe('claimed');
  expect((await w.start()).kind).toBe('ok');
  const h = await w.handoff();
  expect(h.kind).toBe('ok');
  const handoffId = h.handoffId ?? '';
  const [row] = await sql<{ head_commit: string; evidence_digest: string }[]>`
    select head_commit, evidence_digest from handoffs where id = ${handoffId}`;
  return {
    clock,
    projectId: p.projectId,
    taskId: p.taskIds[0] ?? '',
    handoffId,
    resultDigest: row?.evidence_digest ?? '',
    headCommit: row?.head_commit ?? '',
  };
}

async function queue(e: Env): Promise<{ runId: string; created: boolean }> {
  return sql.begin((tx: Tx) =>
    queueIntegration(tx, {
      projectId: e.projectId,
      taskId: e.taskId,
      handoffId: e.handoffId,
      resultDigest: e.resultDigest,
      headCommit: e.headCommit,
      targetBranch: 'main',
      now: e.clock.now,
    }),
  );
}

async function runState(e: Env): Promise<{ state: string; pr_number: string | null }> {
  const [r] = await sql<{ state: string; pr_number: string | null }[]>`
    select state, pr_number from integration_runs where task_id = ${e.taskId}`;
  return r ?? { state: 'missing', pr_number: null };
}

async function outboxRow(type: string): Promise<{ delivery_state: string; attempts: number }[]> {
  return sql<{ delivery_state: string; attempts: number }[]>`
    select o.delivery_state, o.attempts from outbox_events o join domain_events d on d.id = o.event_id
    where d.type = ${type}`;
}

describe('Git Integration: dedupe và đối soát (T26, T28)', () => {
  it('đường đi bình thường: xếp hàng → consumer tạo PR → run pr_opened, sự kiện delivered', async () => {
    const e = await env();
    const git = new FakeGit();
    expect((await queue(e)).created).toBe(true);
    const r = await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS });
    expect(r).toEqual({ delivered: 1, failed: 0 });
    expect(git.creates).toBe(1);
    expect(await runState(e)).toEqual({ state: 'pr_opened', pr_number: '100' });
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'delivered', attempts: 1 }]);
  });

  it('T28: crash sau khi tạo PR, trước ACK → lease hết hạn, lần sau đối soát bằng marker, không tạo PR thứ hai', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    await expect(
      consumeOnce(sql, git, {
        now: e.clock.now,
        visibilityMs: VIS_MS,
        beforeAck: () => {
          throw new SimulatedCrash('crash trước ack');
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect(git.creates).toBe(1);
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'inflight', attempts: 1 }]);
    expect((await runState(e)).state).toBe('queued');

    // Lease cũ hết hạn sau visibility; consumer mới thuê lại (attempt 2).
    const later = new Date(e.clock.now.getTime() + VIS_MS + 1000);
    const r = await consumeOnce(sql, git, { now: later, visibilityMs: VIS_MS });
    expect(r).toEqual({ delivered: 1, failed: 0 });
    expect(git.creates).toBe(1);
    expect(git.prs.size).toBe(1);
    expect(await runState(e)).toEqual({ state: 'pr_opened', pr_number: '100' });
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'delivered', attempts: 2 }]);
  });

  it('T26: Git timeout sau khi PR đã được tạo → nack và thử lại; đối soát bằng marker, không tạo trùng', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    git.failNextCreateAfterCreating = true;
    expect(await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS })).toEqual({
      delivered: 0,
      failed: 1,
    });
    expect(git.prs.size).toBe(1); // PR đã tồn tại dù phía gọi thấy lỗi
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'pending', attempts: 1 }]);

    // Backoff đầu tiên là 30 giây.
    const later = new Date(e.clock.now.getTime() + 31_000);
    expect(await consumeOnce(sql, git, { now: later, visibilityMs: VIS_MS })).toEqual({ delivered: 1, failed: 0 });
    expect(git.creates).toBe(1);
    expect(await runState(e)).toEqual({ state: 'pr_opened', pr_number: '100' });
  });

  it('dedupe: cùng khóa ý định xếp hàng hai lần chỉ tạo một run và một sự kiện', async () => {
    const e = await env();
    expect((await queue(e)).created).toBe(true);
    expect((await queue(e)).created).toBe(false);
    expect(await count(sql`select count(*)::int as n from integration_runs where task_id = ${e.taskId}`)).toBe(1);
    expect(await count(sql`select count(*)::int as n from domain_events where type = ${PR_REQUESTED}`)).toBe(1);
  });

  it('fencing ack: lease cũ không ack được sau khi lease mới đã được cấp', async () => {
    const e = await env();
    await queue(e);
    const first = await sql.begin((tx: Tx) =>
      leaseDue(tx, { now: e.clock.now, visibilityMs: VIS_MS, types: [PR_REQUESTED], limit: 10 }),
    );
    expect(first.length).toBe(1);
    const ev = first[0];
    if (!ev) throw new Error('thiếu sự kiện');
    const later = new Date(e.clock.now.getTime() + VIS_MS + 1000);
    const second = await sql.begin((tx: Tx) =>
      leaseDue(tx, { now: later, visibilityMs: VIS_MS, types: [PR_REQUESTED], limit: 10 }),
    );
    expect(second[0]?.attempt).toBe(2);
    expect(await sql.begin((tx: Tx) => ackDelivered(tx, ev.eventId, ev.attempt, later))).toBe(false);
    expect(await sql.begin((tx: Tx) => ackDelivered(tx, ev.eventId, 2, later))).toBe(true);
  });

  it('nhiều lần thất bại liên tiếp: sau OUTBOX_MAX_ATTEMPTS lần thì dead_letter', async () => {
    const e = await env();
    await queue(e);
    const alwaysFail: GitPort = {
      ensureBranch: () => Promise.resolve(),
      findPr: () => Promise.resolve(null),
      createPr: () => Promise.reject(new Error('provider down')),
    };
    let now = e.clock.now;
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS; i++) {
      await consumeOnce(sql, alwaysFail, { now, visibilityMs: VIS_MS });
      now = new Date(now.getTime() + 2 * 3_600_000); // vượt backoff tối đa
    }
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'dead_letter', attempts: OUTBOX_MAX_ATTEMPTS }]);
    // Dead letter không bị consumer thuê lại.
    expect(await consumeOnce(sql, alwaysFail, { now, visibilityMs: VIS_MS })).toEqual({ delivered: 0, failed: 0 });
  });
});

describe('retention outbox (T29)', () => {
  it('sự kiện pending không bị xóa dù cũ hơn retention; chỉ delivered quá hạn bị xóa', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    const future = new Date(e.clock.now.getTime() + 365 * 86_400_000);
    // Chưa giao: không được xóa.
    expect(await sql.begin((tx: Tx) => purgeDeliveredOutbox(tx, future))).toBe(0);
    expect(await outboxRow(PR_REQUESTED)).toEqual([{ delivery_state: 'pending', attempts: 0 }]);

    await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS });
    expect(await sql.begin((tx: Tx) => purgeDeliveredOutbox(tx, future))).toBe(1);
    expect(await outboxRow(PR_REQUESTED)).toEqual([]);
    // Sự kiện miền vẫn còn (audit).
    expect(await count(sql`select count(*)::int as n from domain_events where type = ${PR_REQUESTED}`)).toBe(1);
  });
});

describe('provenance khi merge (T25, INV12)', () => {
  it('ghi merge_method, resulting_commit; trạng thái giữ pr_opened cho tới khi có E2', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS });
    const run = await runState(e);
    expect(run.state).toBe('pr_opened');
    const [row] = await sql<
      { id: string; head_commit: string }[]
    >`select id, head_commit from integration_runs where task_id = ${e.taskId}`;
    const runId = row?.id ?? '';
    const res = await sql.begin((tx: Tx) =>
      recordMergeProvenance(tx, {
        projectId: e.projectId,
        runId,
        prNumber: '100',
        mergeMethod: 'squash',
        originalPrHead: row?.head_commit ?? '',
        resultingCommit: 'c'.repeat(40),
        now: e.clock.now,
        actorId: uid(),
        correlationId: uid(),
      }),
    );
    expect(res).toBe('recorded');
    const [after] = await sql<{ state: string; merge_method: string; resulting_commit: string }[]>`
      select state, merge_method, resulting_commit from integration_runs where id = ${runId}`;
    expect(after).toEqual({ state: 'pr_opened', merge_method: 'squash', resulting_commit: 'c'.repeat(40) });
  });

  it('PR head gốc không khớp run: không ghi provenance', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS });
    const [row] = await sql<{ id: string }[]>`select id from integration_runs where task_id = ${e.taskId}`;
    const res = await sql.begin((tx: Tx) =>
      recordMergeProvenance(tx, {
        projectId: e.projectId,
        runId: row?.id ?? '',
        prNumber: '100',
        mergeMethod: 'squash',
        originalPrHead: 'd'.repeat(40),
        resultingCommit: 'c'.repeat(40),
        now: e.clock.now,
        actorId: uid(),
        correlationId: uid(),
      }),
    );
    expect(res).toBe('head_mismatch');
    const [after] = await sql<
      { merge_method: string | null }[]
    >`select merge_method from integration_runs where id = ${row?.id ?? ''}`;
    expect(after?.merge_method).toBeNull();
  });

  it('DB chặn state merged thiếu e2_check_run_ref (23514), kể cả khi đã có provenance', async () => {
    const e = await env();
    const git = new FakeGit();
    await queue(e);
    await consumeOnce(sql, git, { now: e.clock.now, visibilityMs: VIS_MS });
    const [row] = await sql<
      { id: string; head_commit: string }[]
    >`select id, head_commit from integration_runs where task_id = ${e.taskId}`;
    await sql.begin((tx: Tx) =>
      recordMergeProvenance(tx, {
        projectId: e.projectId,
        runId: row?.id ?? '',
        prNumber: '100',
        mergeMethod: 'squash',
        originalPrHead: row?.head_commit ?? '',
        resultingCommit: 'c'.repeat(40),
        now: e.clock.now,
        actorId: uid(),
        correlationId: uid(),
      }),
    );
    await expect(sql`update integration_runs set state = 'merged' where id = ${row?.id ?? ''}`).rejects.toMatchObject({
      code: '23514',
    });
  });
});
