/**
 * Test đồng thời (G1: T01, T02, T03, T06, T50) trên database RIÊNG có hậu tố `_conc`.
 * Dữ liệu được COMMIT thật, nhiều kết nối chạy song song. Mỗi test bắt đầu bằng TRUNCATE.
 * Chạy: npm run test:concurrency (DATABASE_URL trỏ tới platform_conc).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceAttempt, confirmCancel, expireLease, handoff, requestCancel, type Fence } from '../src/lifecycle.js';
import { claimNext, type Tx } from '../src/claim.js';
import { addDependency } from '../src/dag.js';
import {
  assertConcDb,
  claimOnce,
  claimParams,
  count,
  h64,
  hex40,
  project,
  reset,
  setup,
  sql,
} from './committed-fixtures.js';

beforeAll(assertConcDb);

afterAll(async () => {
  await sql.end();
});

describe('T01: 100 claim đồng thời cho một task', () => {
  beforeEach(reset);
  it('đúng một claim thành công, không có hai lease active', async () => {
    const s = await setup(100, 100);
    await project(s.workers, 1);
    const results = await Promise.all(s.workers.map((w) => claimOnce(claimParams(w, s.epoch))));
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(await count(sql<{ n: string }[]>`select count(*)::text as n from task_leases where state = 'active'`)).toBe(
      1,
    );
    expect(
      await count(
        sql<{ n: string }[]>`select count(*)::text as n from capacity_reservations where released_at is null`,
      ),
    ).toBe(1);
  });
});

describe('T02: tranh slot cuối giữa hai project', () => {
  beforeEach(reset);
  it('một slot toàn cục, hai project cùng có task: chỉ một claim thành công', async () => {
    const s = await setup(1, 2);
    await project(s.workers, 1);
    await project(s.workers, 1);
    const results = await Promise.all(s.workers.map((w) => claimOnce(claimParams(w, s.epoch))));
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(await count(sql<{ n: string }[]>`select active_count::text as n from global_capacity where id = 1`)).toBe(1);
  });
});

describe('T03: tranh slot của một worker', () => {
  beforeEach(reset);
  it('một worker concurrency 1, nhiều project có task: chỉ một claim thành công', async () => {
    const s = await setup(10, 1, 1);
    await project(s.workers, 1);
    await project(s.workers, 1);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => claimOnce(claimParams(s.workers[0] ?? '', s.epoch))),
    );
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(
      await count(sql<{ n: string }[]>`select active_count::text as n from workers where id = ${s.workers[0] ?? ''}`),
    ).toBe(1);
  });
});

describe('T06: thêm A→B và B→A đồng thời bị chặn chu trình', () => {
  beforeEach(reset);
  it('đúng một cạnh được thêm, cạnh còn lại bị từ chối với cycle', async () => {
    const s = await setup(1, 1);
    const p = await project(s.workers, 2);
    const [a, b] = p.taskIds;
    const projectId = p.projectId;
    const [r1, r2] = await Promise.all([
      sql.begin((tx: Tx) => addDependency(tx, projectId, a ?? '', b ?? '')),
      sql.begin((tx: Tx) => addDependency(tx, projectId, b ?? '', a ?? '')),
    ]);
    expect([r1, r2].sort()).toEqual(['cycle', 'ok']);
    expect(
      await count(
        sql<{ n: string }[]>`select count(*)::text as n from task_dependencies where project_id = ${projectId}`,
      ),
    ).toBe(1);
  });
});

describe('T50: 1000 vòng claim, handoff, expiry, cancel đồng thời', () => {
  beforeEach(reset);
  it('không có 40P01/40001, không lỗi không mong đợi, counter khớp reservation', async () => {
    const ROUNDS = 1000;
    const s = await setup(50, 20, 1);
    const pa = await project(s.workers, 100, 1000);
    const pb = await project(s.workers, 100, 1000);
    const allTasks = [
      ...pa.taskIds.map((t) => ({ p: pa.projectId, t })),
      ...pb.taskIds.map((t) => ({ p: pb.projectId, t })),
    ];

    const running: Fence[] = [];
    const deadlocks: string[] = [];
    const unexpected: string[] = [];
    const classify = (e: unknown): void => {
      const code = (e as { code?: string }).code;
      if (code === '40P01' || code === '40001') deadlocks.push(code);
      else unexpected.push(e instanceof Error ? e.message : 'lỗi không rõ');
    };
    const guard = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        classify(e);
        return undefined;
      }
    };

    const opClaim = async (): Promise<void> => {
      const w = s.workers[Math.floor(Math.random() * s.workers.length)] ?? '';
      const r = await guard(() =>
        sql.begin(async (tx: Tx) => {
          const c = await claimNext(tx, claimParams(w, s.epoch));
          if (c.kind !== 'claimed') return undefined;
          const f: Fence = {
            projectId: c.projectId,
            taskId: c.taskId,
            attemptId: c.attemptId,
            workerId: w,
            generation: c.generation,
            controlEpoch: s.epoch,
          };
          await advanceAttempt(tx, f, 'starting', new Date());
          await advanceAttempt(tx, f, 'running', new Date());
          return f;
        }),
      );
      if (r) running.push(r);
    };
    const opHandoff = async (): Promise<void> => {
      const f = running.shift();
      if (!f) return;
      await guard(() =>
        sql.begin((tx: Tx) =>
          handoff(
            tx,
            f,
            {
              headCommit: hex40(),
              baseCommit: hex40(),
              manifestKey: 'm',
              evidenceDigest: h64(),
              usedTokens: 1,
              usedCostMicros: 1,
            },
            new Date(),
          ),
        ),
      );
    };
    const opExpire = async (): Promise<void> => {
      const t = allTasks[Math.floor(Math.random() * allTasks.length)];
      if (!t) return;
      await guard(() => sql.begin((tx: Tx) => expireLease(tx, t.p, t.t, new Date(Date.now() + 200_000))));
    };
    const opCancel = async (): Promise<void> => {
      const f = running.pop();
      if (!f) return;
      await guard(() => sql.begin((tx: Tx) => requestCancel(tx, f, new Date())));
      await guard(() => sql.begin((tx: Tx) => confirmCancel(tx, f, 'proof-' + f.attemptId, new Date())));
    };

    for (let i = 0; i < ROUNDS; i++) {
      await Promise.all([opClaim(), opClaim(), opHandoff(), opExpire(), opCancel()]);
    }

    expect(deadlocks).toEqual([]);
    expect(unexpected).toEqual([]);

    // Bất biến: counter khớp reservation đang mở.
    const [gc] = await sql<{ active_count: number }[]>`select active_count from global_capacity where id = 1`;
    const [open] = await sql<
      { n: string }[]
    >`select count(*)::text as n from capacity_reservations where released_at is null`;
    expect(gc?.active_count).toBe(Number(open?.n));
    const badWorker = await sql<{ id: string }[]>`
      select w.id from workers w
      where w.active_count <> (select count(*) from capacity_reservations r where r.worker_id = w.id and r.released_at is null)`;
    expect(badWorker).toEqual([]);
    const badProject = await sql<{ id: string }[]>`
      select p.id from projects p
      where p.active_count <> (select count(*) from capacity_reservations r where r.project_id = p.id and r.released_at is null)`;
    expect(badProject).toEqual([]);
    const multiLease = await sql<{ task_id: string }[]>`
      select task_id from task_leases where state = 'active' group by task_id having count(*) > 1`;
    expect(multiLease).toEqual([]);
  }, 600_000);
});
