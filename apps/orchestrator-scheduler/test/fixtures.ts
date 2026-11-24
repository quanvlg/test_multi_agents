import { randomUUID } from 'node:crypto';
import { createDb } from '@mac/platform';
import type { Tx } from '../src/claim.js';
import type { ClaimParams } from '../src/claim.js';

/** Fixture dùng chung cho test vòng đời. Mỗi test chạy trong transaction và ROLLBACK ở cuối. */

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc cho test (xem .env.example)');
export const sql = createDb(url);

class Rollback extends Error {}

export async function inTx(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await fn(tx);
      throw new Rollback('rollback có chủ đích');
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

export const uid = (): string => randomUUID();
export const hex = (n: number): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, n);
export const h64 = (): string => hex(64);
export const sfx = (): string => randomUUID().slice(0, 8);
export const DAY = 86_400_000;
export const OMNI = { version: '3.8.54', configDigest: 'a'.repeat(64) };

export interface World {
  now: Date;
  epoch: string;
  workerId: string;
  projectId: string;
  taskId: string;
  inputId: string;
  repoId: string;
}

export interface Opts {
  repoTrust?: string;
  workerTrust?: string;
  attemptCount?: number;
  budgetReserved?: number;
  risk?: string;
}

async function addWorker(tx: Tx, o: Opts): Promise<string> {
  const id = uid();
  await tx`
    insert into workers (id, name, os_type, status, trust_mode, cli_name, cli_version, adapter_version, concurrency_limit, active_count)
    values (${id}, ${'w-' + sfx()}, 'windows', 'active', ${o.workerTrust ?? 'trusted-host'}, 'claude-code', '2.1.326', '0.1.0', 1, 0)`;
  await tx`
    insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
      omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
    values (${uid()}, ${h64()}, 'windows', 'claude-code', '2.1.326', '0.1.0', ${OMNI.version}, ${OMNI.configDigest},
      'profile-a', 20, 'eligible', ${new Date(Date.now() - 3600_000)}, ${new Date(Date.now() + 29 * DAY)}, ${uid()}, 'evidence://probe')`;
  return id;
}

export async function addProject(
  tx: Tx,
  workerId: string,
  o: Opts,
  now: Date,
): Promise<{ projectId: string; taskId: string; inputId: string; repoId: string }> {
  const projectId = uid();
  const repoId = uid();
  const taskId = uid();
  const inputId = uid();
  await tx`insert into projects (id, slug, status, concurrency_limit, active_count) values (${projectId}, ${'p-' + sfx()}, 'active', 5, 0)`;
  await tx`insert into project_worker_grants (project_id, worker_id, enabled) values (${projectId}, ${workerId}, true)`;
  await tx`
    insert into repositories (id, project_id, remote_url_ref, default_branch, required_trust_mode)
    values (${repoId}, ${projectId}, ${'github:quanvlg/' + sfx()}, 'main', ${o.repoTrust ?? 'trusted-host'})`;
  await tx`insert into policy_versions (project_id, version, policy_doc, policy_digest, created_by)
           values (${projectId}, 1, ${tx.json({})}, ${h64()}, ${uid()})`;
  await tx`
    insert into project_budgets (project_id, window_start, window_end, max_tokens, max_cost_micros, reserved_tokens)
    values (${projectId}, ${new Date(now.getTime() - 3600_000)}, ${new Date(now.getTime() + DAY)}, 100000, 1000000, ${o.budgetReserved ?? 0})`;
  await tx`
    insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, priority, attempt_count, max_attempts)
    values (${taskId}, ${projectId}, ${repoId}, 'draft', ${o.risk ?? 'low'}, 'profile-a', 0, 0, 3)`;
  await tx`
    insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
    values (${projectId}, ${taskId}, 1, 1, ${tx.json({ goal: 'g', scope_paths: [], protected_paths: [], acceptance_criteria: [] })}, ${h64()}, ${uid()})`;
  await tx`
    insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
    values (${inputId}, ${projectId}, ${taskId}, 1, ${repoId}, ${hex(40)}, ${tx.json([])}, ${h64()})`;
  await tx`
    update tasks set status = 'ready', ready_at = ${now}, current_revision = 1, current_input_id = ${inputId},
                     attempt_count = ${o.attemptCount ?? 0}
    where project_id = ${projectId} and id = ${taskId}`;
  return { projectId, taskId, inputId, repoId };
}

/** Thế giới đầy đủ: epoch, system_state, capacity, một worker và một project có task sẵn sàng. */
export async function world(tx: Tx, o: Opts = {}): Promise<World> {
  const now = new Date();
  const epoch = uid();
  await tx`insert into control_epochs (id, reason, created_by) values (${epoch}, 'bootstrap', ${uid()})`;
  await tx`insert into system_state (id, current_epoch, claims_enabled) values (1, ${epoch}, true)`;
  await tx`insert into global_capacity (id, capacity_limit, active_count) values (1, 10, 0)`;
  const workerId = await addWorker(tx, o);
  const p = await addProject(tx, workerId, o, now);
  return { now, epoch, workerId, ...p };
}

export function params(w: World, over: Partial<ClaimParams> = {}): ClaimParams {
  return {
    workerId: w.workerId,
    workerEpoch: w.epoch,
    actorId: uid(),
    idempotencyKey: uid(),
    requestHash: h64(),
    omniroute: OMNI,
    maxCostMicrosAttempt: 250_000,
    now: w.now,
    ...over,
  };
}
