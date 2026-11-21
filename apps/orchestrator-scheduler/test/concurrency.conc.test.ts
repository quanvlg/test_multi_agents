import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceAttempt, confirmCancel, expireLease, handoff, requestCancel, type Fence } from '../src/lifecycle.js';
import { claimNext, type ClaimParams, type Tx } from '../src/claim.js';
import { addDependency } from '../src/dag.js';

/**
 * Test đồng thời (G1: T01, T02, T03, T06, T50) trên database RIÊNG có hậu tố `_conc`.
 * Dữ liệu được COMMIT thật, nhiều kết nối chạy song song. Mỗi test bắt đầu bằng TRUNCATE.
 * Chạy: npm run test:concurrency (DATABASE_URL trỏ tới platform_conc).
 */

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc (trỏ tới database *_conc)');
const sql = postgres(url, { max: 30, onnotice: () => undefined });

const OMNI = { version: '3.8.54', configDigest: 'a'.repeat(64) };
const uid = (): string => randomUUID();
const h64 = (): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, 64);
const hex40 = (): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, 40);
const DAY = 86_400_000;

beforeAll(async () => {
  const rows = await sql<{ name: string }[]>`select current_database() as name`;
  const name = rows[0]?.name ?? '';
  if (!name.endsWith('_conc')) throw new Error(`từ chối chạy test đồng thời trên database "${name}" (cần *_conc)`);
});

afterAll(async () => {
  await sql.end();
});

async function reset(): Promise<void> {
  await sql.unsafe(`
    do $$ declare r record; begin
      for r in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations' loop
        execute format('truncate table %I restart identity cascade', r.tablename);
      end loop;
    end $$;`);
}

interface Setup {
  epoch: string;
  workers: string[];
}

/** Thiết lập singleton, profile tương thích và các worker (commit). */
async function setup(capacity: number, workerCount: number, workerConcurrency = 1): Promise<Setup> {
  const epoch = uid();
  const workers: string[] = [];
  await sql.begin(async (tx) => {
    await tx`insert into control_epochs (id, reason, created_by) values (${epoch}, 'bootstrap', ${uid()})`;
    await tx`insert into system_state (id, current_epoch, claims_enabled) values (1, ${epoch}, true)`;
    await tx`insert into global_capacity (id, capacity_limit, active_count) values (1, ${capacity}, 0)`;
    await tx`
      insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
        omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
      values (${uid()}, ${h64()}, 'windows', 'claude-code', '2.1.326', '0.1.0', ${OMNI.version}, ${OMNI.configDigest},
        'profile-a', 20, 'eligible', ${new Date(Date.now() - 3600_000)}, ${new Date(Date.now() + 29 * DAY)}, ${uid()}, 'evidence://conc')`;
    for (let i = 0; i < workerCount; i++) {
      const id = uid();
      workers.push(id);
      await tx`
        insert into workers (id, name, os_type, status, trust_mode, cli_name, cli_version, adapter_version, concurrency_limit, active_count)
        values (${id}, ${'w-' + id.slice(0, 8)}, 'windows', 'active', 'trusted-host', 'claude-code', '2.1.326', '0.1.0', ${workerConcurrency}, 0)`;
    }
  });
  return { epoch, workers };
}

/** Project với n task ready, cấp quyền cho các worker. Trả id project và id task. */
async function project(
  workers: string[],
  n: number,
  concurrencyLimit = 100,
): Promise<{ projectId: string; taskIds: string[] }> {
  const projectId = uid();
  const repoId = uid();
  const taskIds: string[] = [];
  await sql.begin(async (tx) => {
    const now = new Date();
    await tx`insert into projects (id, slug, status, concurrency_limit, active_count) values (${projectId}, ${'p-' + projectId.slice(0, 8)}, 'active', ${concurrencyLimit}, 0)`;
    for (const w of workers) {
      await tx`insert into project_worker_grants (project_id, worker_id, enabled) values (${projectId}, ${w}, true)`;
    }
    await tx`insert into repositories (id, project_id, remote_url_ref, default_branch, required_trust_mode)
             values (${repoId}, ${projectId}, 'github:quanvlg/conc', 'main', 'trusted-host')`;
    await tx`insert into policy_versions (project_id, version, policy_doc, policy_digest, created_by)
             values (${projectId}, 1, ${tx.json({})}, ${h64()}, ${uid()})`;
    await tx`insert into project_budgets (project_id, window_start, window_end, max_tokens, max_cost_micros)
             values (${projectId}, ${new Date(now.getTime() - 3600_000)}, ${new Date(now.getTime() + DAY)}, 1000000000, 1000000000000)`;
    for (let i = 0; i < n; i++) {
      const taskId = uid();
      const inputId = uid();
      taskIds.push(taskId);
      await tx`insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, priority, ready_at,
                                  current_revision, current_input_id)
               values (${taskId}, ${projectId}, ${repoId}, 'draft', 'low', 'profile-a', 0, ${now}, null, null)`;
      await tx`insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
               values (${projectId}, ${taskId}, 1, 1, ${tx.json({ goal: 'g', scope_paths: [], protected_paths: [], acceptance_criteria: [] })}, ${h64()}, ${uid()})`;
      await tx`insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
               values (${inputId}, ${projectId}, ${taskId}, 1, ${repoId}, ${hex40()}, ${tx.json([])}, ${h64()})`;
      await tx`update tasks set status = 'ready', ready_at = ${now}, current_revision = 1, current_input_id = ${inputId}
               where project_id = ${projectId} and id = ${taskId}`;
    }
  });
  return { projectId, taskIds };
}

function claimParams(workerId: string, epoch: string): ClaimParams {
  return {
    workerId,
    workerEpoch: epoch,
    actorId: uid(),
    idempotencyKey: uid(),
    requestHash: h64(),
    omniroute: OMNI,
    maxTokensAttempt: 1000,
    maxCostMicrosAttempt: 250_000,
    now: new Date(),
  };
}

const claimOnce = (p: ClaimParams) => sql.begin((tx: Tx) => claimNext(tx, p));

async function count(q: Promise<{ n: string }[]>): Promise<number> {
  const [r] = await q;
  return Number(r?.n ?? -1);
}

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
