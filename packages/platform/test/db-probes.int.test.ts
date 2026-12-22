import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { createDb } from '@mac/platform';

/**
 * Probe kiểm chứng DDL lõi (spec v2.10 §6.4, §6.5, §11.1 INV03/INV06/INV07/INV10/INV12/INV13).
 * Mỗi probe chạy trong transaction và ROLLBACK ở cuối, nên DB không giữ dữ liệu thử.
 * Probe âm: thao tác bị chặn đúng mã lỗi. Probe dương: dữ liệu hợp lệ được chấp nhận.
 */

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc cho probe DB (xem .env.example)');

const sql = createDb(url);
afterAll(async () => {
  await sql.end();
});

type Tx = postgres.TransactionSql<Record<string, never>>;

class Rollback extends Error {}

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

/** Trả mã lỗi PostgreSQL của một câu lệnh, hoặc undefined nếu thành công. */
async function codeOf(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

const uid = (): string => randomUUID();
const hex = (n: number): string => (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, n);
const h64 = (): string => hex(64);
const sfx = (): string => randomUUID().slice(0, 8);
const inDays = (d: number, from = new Date()): Date => new Date(from.getTime() + d * 86_400_000);

interface Chain {
  pid: string;
  repoId: string;
  taskId: string;
  inputId: string;
  workerId: string;
  epochId: string;
  attemptId: string;
}

async function newEpoch(tx: Tx): Promise<string> {
  const id = uid();
  await tx`insert into control_epochs (id, reason, created_by) values (${id}, 'bootstrap', ${uid()})`;
  return id;
}

async function newWorker(tx: Tx, os: string = 'windows'): Promise<string> {
  const id = uid();
  await tx`
    insert into workers (id, name, os_type, status, trust_mode, cli_name, cli_version, adapter_version, concurrency_limit)
    values (${id}, ${'w-' + sfx()}, ${os}, 'active', 'trusted-host', 'claude-code', '2.1.326', '0.1.0', 1)`;
  return id;
}

/** Một chuỗi đầy đủ: project → repo → policy → task → revision → execution input → worker → attempt. */
async function chain(tx: Tx, epochId: string, workerId?: string): Promise<Chain> {
  const pid = uid();
  const repoId = uid();
  const taskId = uid();
  const inputId = uid();
  const wid = workerId ?? (await newWorker(tx));
  const attemptId = uid();
  await tx`insert into projects (id, slug, status, concurrency_limit) values (${pid}, ${'p-' + sfx()}, 'active', 5)`;
  await tx`
    insert into repositories (id, project_id, remote_url_ref, default_branch, required_trust_mode)
    values (${repoId}, ${pid}, ${'github:quanvlg/' + sfx()}, 'main', 'trusted-host')`;
  await tx`
    insert into policy_versions (project_id, version, policy_doc, policy_digest, created_by)
    values (${pid}, 1, ${tx.json({})}, ${h64()}, ${uid()})`;
  await tx`
    insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id)
    values (${taskId}, ${pid}, ${repoId}, 'draft', 'low', 'profile-a')`;
  await tx`
    insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
    values (${pid}, ${taskId}, 1, 1,
      ${tx.json({ goal: 'g', scope_paths: [], protected_paths: [], acceptance_criteria: [], profiles: {} })},
      ${h64()}, ${uid()})`;
  await tx`
    insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
    values (${inputId}, ${pid}, ${taskId}, 1, ${repoId}, ${hex(40)}, ${tx.json([])}, ${h64()})`;
  const epochId2 = epochId;
  await tx`
    insert into task_attempts (id, project_id, task_id, revision, execution_input_id, worker_id, generation, control_epoch, state, process_state)
    values (${attemptId}, ${pid}, ${taskId}, 1, ${inputId}, ${wid}, 1, ${epochId2}, 'claimed', 'not_started')`;
  return { pid, repoId, taskId, inputId, workerId: wid, epochId, attemptId };
}

async function handoffFor(tx: Tx, c: Chain): Promise<string> {
  const id = uid();
  await tx`
    insert into handoffs (id, project_id, task_id, revision, attempt_id, head_commit, base_commit,
                          manifest_object_key, evidence_digest, validation_state)
    values (${id}, ${c.pid}, ${c.taskId}, 1, ${c.attemptId}, ${hex(40)}, ${hex(40)},
            ${'manifests/' + sfx()}, ${h64()}, 'pending')`;
  return id;
}

async function approvalFor(
  tx: Tx,
  c: Chain,
  purpose: string,
  role: string,
  digest: string,
): Promise<{ reqId: string; decId: string }> {
  const reqId = uid();
  const decId = uid();
  await tx`
    insert into approval_requests (id, project_id, task_id, revision, purpose, subject_digest, required_role, requested_by, expires_at)
    values (${reqId}, ${c.pid}, ${c.taskId}, 1, ${purpose}, ${digest}, ${role}, ${uid()}, ${inDays(1)})`;
  await tx`
    insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
    values (${decId}, ${c.pid}, ${reqId}, ${uid()}, ${role}, 'approved', ${digest}, ${'n-' + randomUUID()}, 'probe')`;
  return { reqId, decId };
}

async function budgetFor(tx: Tx, pid: string): Promise<Date> {
  const start = new Date(Math.floor(Date.now() / 1000) * 1000);
  await tx`
    insert into project_budgets (project_id, window_start, window_end, max_tokens, max_cost_micros)
    values (${pid}, ${start}, ${inDays(1)}, 100000, 1000000)`;
  return start;
}

async function leaseFor(tx: Tx, c: Chain, attemptId: string, gen: number): Promise<void> {
  await tx`
    insert into task_leases (id, project_id, task_id, attempt_id, worker_id, generation, control_epoch, state, issued_at, expires_at)
    values (${uid()}, ${c.pid}, ${c.taskId}, ${attemptId}, ${c.workerId}, ${gen}, ${c.epochId}, 'active', now(), ${inDays(1)})`;
}

async function secondAttempt(tx: Tx, c: Chain, gen: number): Promise<string> {
  const id = uid();
  await tx`
    insert into task_attempts (id, project_id, task_id, revision, execution_input_id, worker_id, generation, control_epoch, state, process_state)
    values (${id}, ${c.pid}, ${c.taskId}, 1, ${c.inputId}, ${c.workerId}, ${gen}, ${c.epochId}, 'claimed', 'not_started')`;
  return id;
}

describe('T05, T41: ràng buộc chéo project (ADR-08, INV03)', () => {
  it('artifact trỏ handoff của project khác bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const b = await chain(tx, ep);
      const hA = await handoffFor(tx, a);
      const code = await codeOf(tx`
        insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status)
        values (${uid()}, ${b.pid}, ${b.taskId}, ${hA}, ${'k-' + sfx()}, 'v1', ${h64()}, 10, 'text/plain', 'finalized')`);
      expect(code).toBe('23503');
    });
  });

  it('budget reservation trỏ attempt của project khác bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const b = await chain(tx, ep);
      const start = await budgetFor(tx, b.pid);
      const code = await codeOf(tx`
        insert into budget_reservations (attempt_id, project_id, task_id, budget_window_start, max_tokens, max_cost_micros, status)
        values (${a.attemptId}, ${b.pid}, ${b.taskId}, ${start}, 1000, 1000, 'reserved')`);
      expect(code).toBe('23503');
    });
  });

  it('model invocation trỏ attempt của project khác bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const b = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into model_invocations (id, project_id, task_id, attempt_id, request_id, provider, model_name, usage_known)
        values (${uid()}, ${b.pid}, ${b.taskId}, ${a.attemptId}, ${'r-' + sfx()}, 'p', 'm', true)`);
      expect(code).toBe('23503');
    });
  });

  it('approval invalidation trỏ decision của project khác bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const b = await chain(tx, ep);
      const digest = h64();
      const { decId } = await approvalFor(tx, a, 'result_acceptance', 'boss', digest);
      const code = await codeOf(tx`
        insert into approval_invalidations (id, project_id, approval_decision_id, reason)
        values (${uid()}, ${b.pid}, ${decId}, 'manual')`);
      expect(code).toBe('23503');
    });
  });

  it('task dùng repository của project khác bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const b = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id)
        values (${uid()}, ${b.pid}, ${a.repoId}, 'draft', 'low', 'profile-a')`);
      expect(code).toBe('23503');
    });
  });

  it('dương: artifact cùng project với handoff được chấp nhận', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      await expect(
        tx`
        insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status)
        values (${uid()}, ${a.pid}, ${a.taskId}, ${h}, ${'k-' + sfx()}, 'v1', ${h64()}, 10, 'text/plain', 'finalized')`.then(
          () => true,
        ),
      ).resolves.toBe(true);
    });
  });
});

describe('T42: approval (INV06, INV10)', () => {
  it('decision ký digest khác với request bị chặn (23503)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const { reqId } = await approvalFor(tx, a, 'result_acceptance', 'boss', h64());
      const code = await codeOf(tx`
        insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
        values (${uid()}, ${a.pid}, ${reqId}, ${uid()}, 'boss', 'approved', ${h64()}, ${'n-' + sfx()}, 'probe')`);
      expect(code).toBe('23503');
    });
  });

  it('Boss không được có quyền approve_risk (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by)
        values (${a.pid}, ${uid()}, 'boss', 'approve_risk', ${uid()})`);
      expect(code).toBe('23514');
    });
  });

  it('Boss quyết định approval execution_authorization bị chặn (23514) — spec §6.5 ghi là DB chặn', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const digest = h64();
      const { reqId } = await approvalFor(tx, a, 'execution_authorization', 'owner', digest);
      const code = await codeOf(tx`
        insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
        values (${uid()}, ${a.pid}, ${reqId}, ${uid()}, 'boss', 'approved', ${digest}, ${'n-' + sfx()}, 'probe')`);
      expect(code).toBe('23514');
    });
  });

  it('dương: owner có approve_risk được chấp nhận', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      await expect(
        tx`
        insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by)
        values (${a.pid}, ${uid()}, 'owner', 'approve_risk', ${uid()})`.then(() => true),
      ).resolves.toBe(true);
    });
  });
});

describe('T43: append-only (INV07), UPDATE/DELETE bị chặn (42501)', () => {
  it('approval_decisions không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const { decId } = await approvalFor(tx, a, 'result_acceptance', 'boss', h64());
      expect(await codeOf(tx`update approval_decisions set reason = 'x' where id = ${decId}`)).toBe('42501');
    });
  });

  it('approval_invalidations không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const { decId } = await approvalFor(tx, a, 'result_acceptance', 'boss', h64());
      const invId = uid();
      await tx`insert into approval_invalidations (id, project_id, approval_decision_id, reason) values (${invId}, ${a.pid}, ${decId}, 'manual')`;
      expect(await codeOf(tx`update approval_invalidations set reason = 'expired' where id = ${invId}`)).toBe('42501');
    });
  });

  it('task_revisions không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      expect(await codeOf(tx`update task_revisions set plan_digest = ${h64()} where project_id = ${a.pid}`)).toBe(
        '42501',
      );
    });
  });

  it('execution_inputs không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      expect(await codeOf(tx`update execution_inputs set base_commit = ${hex(40)} where id = ${a.inputId}`)).toBe(
        '42501',
      );
    });
  });

  it('domain_events không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const evId = uid();
      await tx`insert into domain_events (id, project_id, task_id, sequence, type, payload) values (${evId}, ${a.pid}, ${a.taskId}, 1, 'probe', ${tx.json({})})`;
      expect(await codeOf(tx`update domain_events set type = 'x' where id = ${evId}`)).toBe('42501');
    });
  });

  it('audit_logs không sửa được', async () => {
    await inTx(async (tx) => {
      const id = uid();
      await tx`insert into audit_logs (id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
               values (${id}, ${uid()}, 'owner', 'probe', 'task', 'x', 'c', ${tx.json({})})`;
      expect(await codeOf(tx`update audit_logs set action = 'x' where id = ${id}`)).toBe('42501');
    });
  });

  it('policy_versions không sửa được', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      expect(await codeOf(tx`update policy_versions set policy_digest = ${h64()} where project_id = ${a.pid}`)).toBe(
        '42501',
      );
    });
  });
});

describe('T43: handoff đã seal (INV07)', () => {
  it('sửa head_commit của handoff bị chặn (42501)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      expect(await codeOf(tx`update handoffs set head_commit = ${hex(40)} where id = ${h}`)).toBe('42501');
    });
  });

  it('xóa handoff bị chặn (42501)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      expect(await codeOf(tx`delete from handoffs where id = ${h}`)).toBe('42501');
    });
  });

  it('dương: chuyển validation_state từ pending sang valid được phép', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      await expect(tx`update handoffs set validation_state = 'valid' where id = ${h}`.then(() => true)).resolves.toBe(
        true,
      );
    });
  });
});

describe('T45: trạng thái task (INV13)', () => {
  it('task critical không vào ready (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, ready_at, current_revision, current_input_id)
        values (${uid()}, ${a.pid}, ${a.repoId}, 'ready', 'critical', 'profile-a', now(), 1, ${a.inputId})`);
      expect(code).toBe('23514');
    });
  });

  it('retry_wait thiếu next_retry_at bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id)
        values (${uid()}, ${a.pid}, ${a.repoId}, 'retry_wait', 'low', 'profile-a')`);
      expect(code).toBe('23514');
    });
  });

  it('attempt_count vượt max_attempts bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const code = await codeOf(tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, attempt_count, max_attempts)
        values (${uid()}, ${a.pid}, ${a.repoId}, 'draft', 'low', 'profile-a', 4, 3)`);
      expect(code).toBe('23514');
    });
  });

  it('dương: task critical ở draft được chấp nhận', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      await expect(
        tx`
        insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id)
        values (${uid()}, ${a.pid}, ${a.repoId}, 'draft', 'critical', 'profile-a')`.then(() => true),
      ).resolves.toBe(true);
    });
  });
});

describe('attempt và Proof-of-Stop (§7.3)', () => {
  it('process_state = stopped khi chưa có stop_proof_ref bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const code = await codeOf(tx`update task_attempts set process_state = 'stopped' where id = ${a.attemptId}`);
      expect(code).toBe('23514');
    });
  });

  it('dương: stopped kèm stop_proof_ref được chấp nhận', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      await expect(
        tx`update task_attempts set process_state = 'stopped', stop_proof_ref = 'proof-1' where id = ${a.attemptId}`.then(
          () => true,
        ),
      ).resolves.toBe(true);
    });
  });
});

describe('integration và merge (INV12)', () => {
  it('merged thiếu provenance bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      const code = await codeOf(tx`
        insert into integration_runs (id, project_id, task_id, handoff_id, result_digest, external_intent_key, head_commit, target_branch, state)
        values (${uid()}, ${a.pid}, ${a.taskId}, ${h}, ${h64()}, ${'i-' + sfx()}, ${hex(40)}, 'main', 'merged')`);
      expect(code).toBe('23514');
    });
  });

  it('hai integration đang mở cho cùng task bị chặn (23505)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const h = await handoffFor(tx, a);
      const ins = (key: string) => tx`
        insert into integration_runs (id, project_id, task_id, handoff_id, result_digest, external_intent_key, head_commit, target_branch, state)
        values (${uid()}, ${a.pid}, ${a.taskId}, ${h}, ${h64()}, ${key}, ${hex(40)}, 'main', 'queued')`;
      await ins('i-1-' + sfx());
      expect(await codeOf(ins('i-2-' + sfx()))).toBe('23505');
    });
  });
});

describe('tương thích (INV10, §8.1)', () => {
  const profile = (over: { cases?: number; days?: number }) => ({
    digest: h64(),
    cases: over.cases ?? 20,
    days: over.days ?? 30,
  });

  it('eligible với 19/20 case bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const p = profile({ cases: 19 });
      const now = new Date();
      const code = await codeOf(tx`
        insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
          omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
        values (${uid()}, ${p.digest}, 'windows', 'claude-code', '2.1.326', '0.1.0', '3.8.54', ${h64()}, 'profile-a', 19,
          'eligible', ${now}, ${inDays(p.days, now)}, ${uid()}, 'evidence://x')`);
      expect(code).toBe('23514');
    });
  });

  it('hiệu lực trên 30 ngày bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const p = profile({ days: 31 });
      const now = new Date();
      const code = await codeOf(tx`
        insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
          omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
        values (${uid()}, ${p.digest}, 'windows', 'claude-code', '2.1.326', '0.1.0', '3.8.54', ${h64()}, 'profile-a', 20,
          'eligible', ${now}, ${inDays(p.days, now)}, ${uid()}, 'evidence://x')`);
      expect(code).toBe('23514');
    });
  });

  it('dương: eligible đủ 20 case, 30 ngày được chấp nhận', async () => {
    await inTx(async (tx) => {
      const p = profile({});
      const now = new Date();
      await expect(
        tx`
        insert into compatibility_profiles (id, tuple_digest, os_type, cli_name, cli_version, adapter_version, omniroute_version,
          omniroute_config_digest, model_profile_id, cases_passed, status, valid_from, valid_until, verified_by, evidence_uri)
        values (${uid()}, ${p.digest}, 'windows', 'claude-code', '2.1.326', '0.1.0', '3.8.54', ${h64()}, 'profile-a', 20,
          'eligible', ${now}, ${inDays(p.days, now)}, ${uid()}, 'evidence://x')`.then(() => true),
      ).resolves.toBe(true);
    });
  });
});

describe('ngân sách (§6.5)', () => {
  it('reserved_tokens vượt max_tokens của cửa sổ bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const start = new Date(Math.floor(Date.now() / 1000) * 1000);
      const code = await codeOf(tx`
        insert into project_budgets (project_id, window_start, window_end, max_tokens, max_cost_micros, reserved_tokens)
        values (${a.pid}, ${start}, ${inDays(1)}, 1000, 1000, 2000)`);
      expect(code).toBe('23514');
    });
  });
});

describe('worker và OS (WRK-03, D21)', () => {
  it('os_type ngoài windows/macos/linux bị chặn (23514)', async () => {
    await inTx(async (tx) => {
      const code = await codeOf(newWorker(tx, 'freebsd'));
      expect(code).toBe('23514');
    });
  });

  it('dương: worker macos được chấp nhận', async () => {
    await inTx(async (tx) => {
      await expect(newWorker(tx, 'macos').then(() => true)).resolves.toBe(true);
    });
  });
});

describe('khóa duy nhất (INV01, INV02)', () => {
  it('hai lease active cho cùng task bị chặn (23505)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const second = await secondAttempt(tx, a, 2);
      await leaseFor(tx, a, a.attemptId, 1);
      expect(
        await codeOf(tx`
        insert into task_leases (id, project_id, task_id, attempt_id, worker_id, generation, control_epoch, state, issued_at, expires_at)
        values (${uid()}, ${a.pid}, ${a.taskId}, ${second}, ${a.workerId}, 2, ${a.epochId}, 'active', now(), ${inDays(1)})`),
      ).toBe('23505');
    });
  });

  it('hai slot mở cho cùng worker bị chặn (23505)', async () => {
    await inTx(async (tx) => {
      const ep = await newEpoch(tx);
      const a = await chain(tx, ep);
      const second = await secondAttempt(tx, a, 2);
      const reserve = (att: string, gen: number) => tx`
        insert into capacity_reservations (attempt_id, project_id, task_id, worker_id, generation, control_epoch)
        values (${att}, ${a.pid}, ${a.taskId}, ${a.workerId}, ${gen}, ${a.epochId})`;
      await reserve(a.attemptId, 1);
      expect(await codeOf(reserve(second, 2))).toBe('23505');
    });
  });
});
