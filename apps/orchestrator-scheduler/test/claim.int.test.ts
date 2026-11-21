import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '@mac/platform';
import { claimNext, type ClaimParams, type ClaimResult, type Tx } from '../src/claim.js';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc cho test claim (xem .env.example)');

const sql = createDb(url);
afterAll(async () => {
  await sql.end();
});

class Rollback extends Error {}

/** Mỗi test chạy trong một transaction và ROLLBACK ở cuối, DB không giữ dữ liệu thử. */
async function inTx(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await fn(tx);
      throw new Rollback('rollback có chủ đích');
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

const uid = (): string => randomUUID();
const hex = (n: number): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, n);
const h64 = (): string => hex(64);
const sfx = (): string => randomUUID().slice(0, 8);
const DAY = 86_400_000;
const OMNI = { version: '3.8.54', configDigest: 'a'.repeat(64) };

interface World {
  now: Date;
  epoch: string;
  workerId: string;
  projectId: string;
  taskId: string;
  inputId: string;
  repoId: string;
}

interface Opts {
  workerTrust?: string;
  repoTrust?: string;
  risk?: string;
  priority?: number;
  readyAgoMs?: number;
  attemptCount?: number;
  compatProfile?: boolean;
  workerActive?: number;
  claimsEnabled?: boolean;
  budgetReserved?: number;
}

async function ensureSingletons(tx: Tx, epoch: string, o: Opts): Promise<void> {
  await tx`insert into control_epochs (id, reason, created_by) values (${epoch}, 'bootstrap', ${uid()})`;
  await tx`
    insert into system_state (id, current_epoch, claims_enabled)
    values (1, ${epoch}, ${o.claimsEnabled ?? true})`;
  await tx`insert into global_capacity (id, capacity_limit, active_count) values (1, 10, 0)`;
}

async function addWorker(tx: Tx, o: Opts): Promise<string> {
  const id = uid();
  await tx`
    insert into workers (id, name, os_type, status, trust_mode, cli_name, cli_version, adapter_version, concurrency_limit, active_count)
    values (${id}, ${'w-' + sfx()}, 'windows', 'active', ${o.workerTrust ?? 'trusted-host'}, 'claude-code', '2.1.326', '0.1.0', 1, ${o.workerActive ?? 0})`;
  if (o.compatProfile !== false) {
    await tx`
      insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
        omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
      values (${uid()}, ${h64()}, 'windows', 'claude-code', '2.1.326', '0.1.0', ${OMNI.version}, ${OMNI.configDigest},
        'profile-a', 20, 'eligible', ${new Date(Date.now() - 3600_000)}, ${new Date(Date.now() + 29 * DAY)}, ${uid()}, 'evidence://probe')`;
  }
  return id;
}

/** Thêm một project có grant cho worker, một repo, một task ready (và input, revision, budget). */
async function addProject(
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
    insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, priority, ready_at,
                       attempt_count, max_attempts)
    values (${taskId}, ${projectId}, ${repoId}, 'draft', 'low', 'profile-a', 0, null, 0, 3)`;
  await tx`
    insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
    values (${projectId}, ${taskId}, 1, 1, ${tx.json({ goal: 'g', scope_paths: [], protected_paths: [], acceptance_criteria: [] })}, ${h64()}, ${uid()})`;
  await tx`
    insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
    values (${inputId}, ${projectId}, ${taskId}, 1, ${repoId}, ${hex(40)}, ${tx.json([])}, ${h64()})`;
  await tx`
    update tasks set status = 'ready', ready_at = ${new Date(now.getTime() - (o.readyAgoMs ?? 0))},
                     priority = ${o.priority ?? 0}, risk_level = ${o.risk ?? 'low'},
                     current_revision = 1, current_input_id = ${inputId}, attempt_count = ${o.attemptCount ?? 0}
    where project_id = ${projectId} and id = ${taskId}`;
  return { projectId, taskId, inputId, repoId };
}

async function world(tx: Tx, o: Opts = {}): Promise<World> {
  const now = new Date();
  const epoch = uid();
  await ensureSingletons(tx, epoch, o);
  const workerId = await addWorker(tx, o);
  const p = await addProject(tx, workerId, o, now);
  return { now, epoch, workerId, ...p };
}

function params(w: World, over: Partial<ClaimParams> = {}): ClaimParams {
  return {
    workerId: w.workerId,
    workerEpoch: w.epoch,
    actorId: uid(),
    idempotencyKey: uid(),
    requestHash: h64(),
    omniroute: OMNI,
    maxTokensAttempt: 1000,
    maxCostMicrosAttempt: 250_000,
    now: w.now,
    ...over,
  };
}

async function taskStatus(tx: Tx, projectId: string, taskId: string): Promise<string> {
  const [r] = await tx<
    { status: string }[]
  >`select status from tasks where project_id = ${projectId} and id = ${taskId}`;
  return r?.status ?? 'missing';
}

describe('claim (§6.3) — điều kiện chặn', () => {
  it('claim thành công: task → executing, có attempt, lease, reservation, sự kiện, outbox', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const res = await claimNext(tx, params(w));
      expect(res.kind).toBe('claimed');
      if (res.kind !== 'claimed') return;
      expect(await taskStatus(tx, w.projectId, w.taskId)).toBe('executing');
      expect(res.generation).toBe(1);
      const [att] = await tx<
        { n: string }[]
      >`select count(*)::text as n from task_attempts where id = ${res.attemptId}`;
      expect(att?.n).toBe('1');
      const [lease] = await tx<{ state: string }[]>`select state from task_leases where attempt_id = ${res.attemptId}`;
      expect(lease?.state).toBe('active');
      const [cr] = await tx<
        { n: string }[]
      >`select count(*)::text as n from capacity_reservations where attempt_id = ${res.attemptId} and released_at is null`;
      expect(cr?.n).toBe('1');
      const [ev] = await tx<
        { n: string }[]
      >`select count(*)::text as n from outbox_events o join domain_events e on e.id = o.event_id where e.task_id = ${w.taskId}`;
      expect(ev?.n).toBe('1');
      const [wk] = await tx<{ active_count: number }[]>`select active_count from workers where id = ${w.workerId}`;
      expect(wk?.active_count).toBe(1);
    });
  });

  it('T48: epoch của worker không khớp current_epoch → epoch_mismatch (410), không tạo attempt', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const newEpoch = uid();
      await tx`insert into control_epochs (id, reason, created_by) values (${newEpoch}, 'backup_restore', ${uid()})`;
      await tx`update system_state set current_epoch = ${newEpoch} where id = 1`;
      const res = await claimNext(tx, params(w));
      expect(res.kind).toBe('epoch_mismatch');
      const [n] = await tx<{ n: string }[]>`select count(*)::text as n from task_attempts where task_id = ${w.taskId}`;
      expect(n?.n).toBe('0');
    });
  });

  it('claims_enabled = false → claims_disabled (503)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { claimsEnabled: false });
      expect((await claimNext(tx, params(w))).kind).toBe('claims_disabled');
    });
  });

  it('worker không có compatibility profile khớp → không claim (E rỗng)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { compatProfile: false });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('worker đã đủ slot → không claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { workerActive: 1 });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('INV13: task critical không bao giờ được claim', async () => {
    await inTx(async (tx) => {
      // Task critical không thể ở ready theo DB (CHECK). Kiểm claim không chọn task ở draft hoặc critical.
      const w = await world(tx, { risk: 'low' });
      await tx`update tasks set risk_level = 'critical', status = 'draft', ready_at = null, current_revision = null, current_input_id = null where id = ${w.taskId}`;
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('task có dependency chưa done không được claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const depId = uid();
      await tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id)
        values (${depId}, ${w.projectId}, ${w.repoId}, 'draft', 'low', 'profile-a')`;
      await tx`insert into task_dependencies (project_id, task_id, depends_on_task_id) values (${w.projectId}, ${w.taskId}, ${depId})`;
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('task đã hết max_attempts không được claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { attemptCount: 3 });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('ngân sách cửa sổ đã hết không được claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { budgetReserved: 99_001 }); // max 100000; 99001 + 1000 vượt trần
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });
});

describe('claim — rủi ro cao (INV06)', () => {
  it('task high không có execution_authorization → không claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('task high có execution_authorization của owner đúng digest → claim được', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const [inp] = await tx<
        { input_digest: string }[]
      >`select input_digest from execution_inputs where id = ${w.inputId}`;
      const digest = inp?.input_digest ?? '';
      expect(digest).not.toBe('');
      const reqId = uid();
      const decId = uid();
      await tx`
        insert into approval_requests (id, project_id, task_id, revision, purpose, subject_digest, required_role, requested_by, expires_at)
        values (${reqId}, ${w.projectId}, ${w.taskId}, 1, 'execution_authorization', ${digest}, 'owner', ${uid()}, ${new Date(Date.now() + DAY)})`;
      await tx`
        insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
        values (${decId}, ${w.projectId}, ${reqId}, ${uid()}, 'owner', 'approved', ${digest}, ${'n-' + sfx()}, 'probe')`;
      expect((await claimNext(tx, params(w))).kind).toBe('claimed');
    });
  });

  it('approval đã bị vô hiệu hóa → không claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const [inp] = await tx<
        { input_digest: string }[]
      >`select input_digest from execution_inputs where id = ${w.inputId}`;
      const digest = inp?.input_digest ?? '';
      expect(digest).not.toBe('');
      const reqId = uid();
      const decId = uid();
      await tx`
        insert into approval_requests (id, project_id, task_id, revision, purpose, subject_digest, required_role, requested_by, expires_at)
        values (${reqId}, ${w.projectId}, ${w.taskId}, 1, 'execution_authorization', ${digest}, 'owner', ${uid()}, ${new Date(Date.now() + DAY)})`;
      await tx`
        insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
        values (${decId}, ${w.projectId}, ${reqId}, ${uid()}, 'owner', 'approved', ${digest}, ${'n-' + sfx()}, 'probe')`;
      await tx`insert into approval_invalidations (id, project_id, approval_decision_id, reason) values (${uid()}, ${w.projectId}, ${decId}, 'manual')`;
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });
});

describe('claim — trust mode và công bằng giữa project', () => {
  it('T46: repo isolated-vm không được claim bởi worker trusted-host', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { repoTrust: 'isolated-vm', workerTrust: 'trusted-host' });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });

  it('T46 (đối chứng): worker isolated-vm claim được repo isolated-vm', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { repoTrust: 'isolated-vm', workerTrust: 'isolated-vm' });
      expect((await claimNext(tx, params(w))).kind).toBe('claimed');
    });
  });

  it('T44: project 1 không có task đạt, project 2 có → trả task của project 2, không 204', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      // project đầu (world) không có task sẵn sàng: chuyển task về draft.
      await tx`update tasks set status = 'draft', ready_at = null, current_revision = null, current_input_id = null where id = ${w.taskId}`;
      const second = await addProject(tx, w.workerId, {}, w.now);
      const res = await claimNext(tx, params(w));
      expect(res.kind).toBe('claimed');
      if (res.kind === 'claimed') expect(res.projectId).toBe(second.projectId);
    });
  });

  it('T47: task priority 0 chờ 3 giờ (+18) được claim trước task priority 10 mới vào', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { priority: 0, readyAgoMs: 3 * 3600_000 });
      await tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, priority, ready_at,
                           current_revision, current_input_id)
        select ${uid()}, project_id, repository_id, 'ready', 'low', 'profile-a', 10, ${w.now}, current_revision, current_input_id
        from tasks where id = ${w.taskId}`;
      const res = await claimNext(tx, params(w));
      expect(res.kind).toBe('claimed');
      if (res.kind === 'claimed') expect(res.taskId).toBe(w.taskId);
    });
  });
});

describe('claim — idempotency (§5.1 quy tắc chung 1)', () => {
  it('cùng key, cùng payload → trả lại kết quả cũ (replay), không tạo attempt thứ hai', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const p = params(w);
      const first = await claimNext(tx, p);
      expect(first.kind).toBe('claimed');
      const second = await claimNext(tx, p);
      expect(second.kind).toBe('replay');
      const [n] = await tx<{ n: string }[]>`select count(*)::text as n from task_attempts where task_id = ${w.taskId}`;
      expect(n?.n).toBe('1');
    });
  });

  it('cùng key, khác payload → idempotency_conflict (409)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const p = params(w);
      await claimNext(tx, p);
      const res: ClaimResult = await claimNext(tx, { ...p, requestHash: h64() });
      expect(res.kind).toBe('idempotency_conflict');
    });
  });
});
