import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { claimNext, type ClaimParams, type Tx } from '../src/claim.js';

/** Fixture commit thật dùng chung cho test đồng thời và test giao thức. Chỉ chạy trên database *_conc. */

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc (trỏ tới database *_conc)');
export const sql = postgres(url, { max: 30, onnotice: () => undefined });

export const OMNI = { version: '3.8.54', configDigest: 'a'.repeat(64) };
export const uid = (): string => randomUUID();
export const h64 = (): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, 64);
export const hex40 = (): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, 40);
export const DAY = 86_400_000;

export async function reset(): Promise<void> {
  await sql.unsafe(`
    do $$ declare r record; begin
      for r in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations' loop
        execute format('truncate table %I restart identity cascade', r.tablename);
      end loop;
    end $$;`);
}

export interface Setup {
  epoch: string;
  workers: string[];
}

/** Thiết lập singleton, profile tương thích và các worker (commit). */
export async function setup(capacity: number, workerCount: number, workerConcurrency = 1): Promise<Setup> {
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
export async function project(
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

export function claimParams(workerId: string, epoch: string): ClaimParams {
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

export const claimOnce = (p: ClaimParams) => sql.begin((tx: Tx) => claimNext(tx, p));

export async function count(q: Promise<{ n: string }[]>): Promise<number> {
  const [r] = await q;
  return Number(r?.n ?? -1);
}

export async function assertConcDb(): Promise<void> {
  const rows = await sql<{ name: string }[]>`select current_database() as name`;
  const name = rows[0]?.name ?? '';
  if (!name.endsWith('_conc')) throw new Error(`từ chối chạy test trên database "${name}" (cần *_conc)`);
}
