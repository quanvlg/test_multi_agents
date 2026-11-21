import type postgres from 'postgres';
import { attemptTokenCap, type AgentRole } from '@mac/domain';

/**
 * Atomic claim theo spec v2.10 §6.3 (13 bước) và lock order §6.1.
 * Chạy trong transaction do bên gọi mở (để test rollback được). Không gọi mạng trong transaction.
 * Bước 1 (idempotency) được làm ở đây; các bước khóa theo thứ tự:
 *   system_state (FOR SHARE) → global_capacity → workers → projects (SKIP LOCKED)
 *   → project_budgets → tasks (SKIP LOCKED) → attempt/lease/reservation.
 */

export type Tx = postgres.TransactionSql<Record<string, never>>;

export interface ClaimParams {
  workerId: string;
  /** Epoch lấy từ credential của worker (worker_credentials.control_epoch). */
  workerEpoch: string;
  actorId: string;
  idempotencyKey: string;
  requestHash: string;
  /** Cấu hình OmniRoute đang chạy: khớp với compatibility_profiles (§8.1). */
  omniroute: { version: string; configDigest: string };
  /** Trần của một attempt (D16). */
  /** Ghi đè tùy chọn. Mặc định lấy theo vai trò agent của task (bảng trần theo vai trò). */
  maxTokensAttempt?: number;
  maxCostMicrosAttempt: number;
  now: Date;
  leaseTtlSeconds?: number;
}

export type ClaimResult =
  | { kind: 'claimed'; taskId: string; attemptId: string; projectId: string; generation: number; stateVersion: number }
  | { kind: 'none' } // 204
  | { kind: 'claims_disabled' } // 503
  | { kind: 'epoch_mismatch' } // 410
  | { kind: 'idempotency_conflict' } // 409
  | { kind: 'in_progress' }
  | { kind: 'replay'; status: number; body: unknown };

const PROJECTS_PER_CLAIM = 5;
const CANDIDATES_PER_PROJECT = 10;
const DEFAULT_LEASE_TTL_SECONDS = 90;
const IDEMPOTENCY_TTL_MS = 24 * 3600 * 1000;

export async function claimNext(tx: Tx, p: ClaimParams): Promise<ClaimResult> {
  // Bước 1: giữ chỗ idempotency key (§5.1 quy tắc chung 1).
  const reserved = await tx<{ key: string }[]>`
    insert into idempotency_keys (actor_id, operation, key, request_hash, response_status, expires_at)
    values (${p.actorId}, 'claim', ${p.idempotencyKey}, ${p.requestHash}, 102, ${new Date(p.now.getTime() + IDEMPOTENCY_TTL_MS)})
    on conflict do nothing
    returning key`;
  if (reserved.length === 0) {
    const [prev] = await tx<{ request_hash: string; response_status: number; response_body: unknown }[]>`
      select request_hash, response_status, response_body from idempotency_keys
      where actor_id = ${p.actorId} and operation = 'claim' and key = ${p.idempotencyKey}`;
    if (!prev) return { kind: 'in_progress' };
    if (prev.request_hash !== p.requestHash) return { kind: 'idempotency_conflict' };
    if (prev.response_body === null) return { kind: 'in_progress' };
    return { kind: 'replay', status: prev.response_status, body: prev.response_body };
  }

  const result = await claimBody(tx, p);
  const status = result.kind === 'claimed' ? 200 : result.kind === 'none' ? 204 : 0;
  if (status !== 0) {
    await tx`
      update idempotency_keys set response_status = ${status}, response_body = ${tx.json(result as unknown as postgres.JSONValue)}
      where actor_id = ${p.actorId} and operation = 'claim' and key = ${p.idempotencyKey}`;
  } else {
    // 503 hoặc 410: không tạo attempt, gỡ giữ chỗ để client thử lại được với cùng key.
    await tx`
      delete from idempotency_keys
      where actor_id = ${p.actorId} and operation = 'claim' and key = ${p.idempotencyKey}`;
  }
  return result;
}

async function claimBody(tx: Tx, p: ClaimParams): Promise<ClaimResult> {
  // Bước 2: epoch hiện hành và cờ claim.
  const [sys] = await tx<{ current_epoch: string; claims_enabled: boolean }[]>`
    select current_epoch, claims_enabled from system_state where id = 1 for share`;
  if (!sys || !sys.claims_enabled) return { kind: 'claims_disabled' };
  if (sys.current_epoch !== p.workerEpoch) return { kind: 'epoch_mismatch' };

  // Bước 3: capacity toàn cục.
  const [cap] = await tx<{ capacity_limit: number; active_count: number }[]>`
    select capacity_limit, active_count from global_capacity where id = 1 for update`;
  if (!cap || cap.active_count >= cap.capacity_limit) return { kind: 'none' };

  // Bước 4: worker active, còn slot, và tập model profile hợp lệ E.
  const [w] = await tx<
    {
      status: string;
      trust_mode: string;
      os_type: string;
      cli_name: string | null;
      cli_version: string | null;
      adapter_version: string | null;
      concurrency_limit: number;
      active_count: number;
    }[]
  >`
    select status, trust_mode, os_type, cli_name, cli_version, adapter_version, concurrency_limit, active_count
    from workers where id = ${p.workerId} for update`;
  if (!w || w.status !== 'active' || w.active_count >= w.concurrency_limit) return { kind: 'none' };

  const profileRows = await tx<{ model_profile_id: string }[]>`
    select distinct model_profile_id from compatibility_profiles
    where os_type = ${w.os_type}
      and cli_name = ${w.cli_name ?? ''}
      and cli_version = ${w.cli_version ?? ''}
      and adapter_version = ${w.adapter_version ?? ''}
      and status = 'eligible'
      and valid_from <= ${p.now} and ${p.now} < valid_until
      and omniroute_version = ${p.omniroute.version}
      and omniroute_config_digest = ${p.omniroute.configDigest}`;
  const E = profileRows.map((r) => r.model_profile_id);
  if (E.length === 0) return { kind: 'none' };

  // Bước 5: các project worker được phép, còn slot, duyệt theo last_claimed_at (công bằng).
  const projects = await tx<{ id: string }[]>`
    select p.id from projects p
    join project_worker_grants g on g.project_id = p.id and g.worker_id = ${p.workerId} and g.enabled
    where p.status = 'active' and p.active_count < p.concurrency_limit
    order by p.last_claimed_at asc nulls first, p.id
    limit ${PROJECTS_PER_CLAIM}
    for update of p skip locked`;

  for (const proj of projects) {
    const picked = await claimFromProject(tx, p, proj.id, w.trust_mode, E);
    if (picked) return picked;
  }
  return { kind: 'none' };
}

async function claimFromProject(
  tx: Tx,
  p: ClaimParams,
  projectId: string,
  workerTrust: string,
  E: string[],
): Promise<ClaimResult | null> {
  // Bước 6: ứng viên của project, aging +1 mỗi 10 phút chờ, trần +50 (D20).
  const candidates = await tx<
    {
      id: string;
      revision: number;
      input_id: string;
      input_digest: string;
      agent_role: string;
      risk_level: string;
      attempt_count: number;
      max_attempts: number;
    }[]
  >`
    select t.id, t.current_revision as revision, t.current_input_id as input_id, ei.input_digest, t.agent_role,
           t.risk_level, t.agent_role, t.attempt_count, t.max_attempts
    from tasks t
    join repositories r on r.id = t.repository_id
    join execution_inputs ei on ei.id = t.current_input_id and ei.project_id = t.project_id
    where t.project_id = ${projectId}
      and t.status = 'ready'
      and t.risk_level <> 'critical'
      and t.model_profile_id = any(${tx.array(E)})
      and (r.required_trust_mode = 'trusted-host' or ${workerTrust} = 'isolated-vm')
      and not exists (
        select 1 from task_dependencies d
        join tasks dt on dt.project_id = d.project_id and dt.id = d.depends_on_task_id
        where d.project_id = t.project_id and d.task_id = t.id and dt.status <> 'done')
    order by (t.priority + least(50, floor(extract(epoch from (${p.now}::timestamptz - t.ready_at)) / 600))) desc,
             t.ready_at asc, t.id asc
    limit ${CANDIDATES_PER_PROJECT}
    for update of t skip locked`;

  for (const c of candidates) {
    if (c.attempt_count >= c.max_attempts) continue; // Bất biến max_attempts (DB cũng chặn)

    // Bước 7a: quyền cho rủi ro cao: execution_authorization của owner, đúng digest, chưa hết hạn, chưa bị vô hiệu.
    if (c.risk_level === 'high') {
      const [auth] = await tx<{ ok: boolean }[]>`
        select exists (
          select 1 from approval_requests ar
          join approval_decisions ad on ad.project_id = ar.project_id and ad.approval_request_id = ar.id
          where ar.project_id = ${projectId} and ar.task_id = ${c.id}
            and ar.purpose = 'execution_authorization' and ar.subject_digest = ${c.input_digest}
            and ad.decision = 'approved' and ad.actor_role = 'owner' and ad.subject_digest = ${c.input_digest}
            and ar.expires_at > ${p.now}
            and not exists (select 1 from approval_invalidations ai where ai.approval_decision_id = ad.id)
        ) as ok`;
      if (!auth?.ok) continue;
    }

    // Bước 7b: ngân sách cửa sổ hiện hành (khóa theo §6.1 bước 6).
    const [budget] = await tx<
      {
        window_start: Date;
        max_tokens: string;
        reserved_tokens: string;
        max_cost_micros: string;
        reserved_cost_micros: string;
        spent_tokens: string;
        spent_cost_micros: string;
      }[]
    >`
      select window_start, max_tokens, reserved_tokens, max_cost_micros, reserved_cost_micros, spent_tokens, spent_cost_micros
      from project_budgets
      where project_id = ${projectId} and window_start <= ${p.now} and ${p.now} < window_end
      for update`;
    if (!budget) continue; // không có ngân sách thì fail closed
    const tokens = p.maxTokensAttempt ?? attemptTokenCap(c.agent_role as AgentRole);
    if (
      Number(budget.reserved_tokens) + Number(budget.spent_tokens) + tokens > Number(budget.max_tokens) ||
      Number(budget.reserved_cost_micros) + Number(budget.spent_cost_micros) + p.maxCostMicrosAttempt >
        Number(budget.max_cost_micros)
    ) {
      continue;
    }

    return commitClaim(tx, p, projectId, c, budget.window_start, tokens);
  }
  return null;
}

async function commitClaim(
  tx: Tx,
  p: ClaimParams,
  projectId: string,
  c: { id: string; revision: number; input_id: string },
  windowStart: Date,
  tokens: number,
): Promise<ClaimResult> {
  const attemptId = crypto.randomUUID();
  const ttl = p.leaseTtlSeconds ?? DEFAULT_LEASE_TTL_SECONDS;
  const expires = new Date(p.now.getTime() + ttl * 1000);

  // Bước 9: chuyển task sang executing, tăng generation và state_version.
  const [t] = await tx<{ generation: string; state_version: string }[]>`
    update tasks set status = 'executing', generation = generation + 1, state_version = state_version + 1,
                     attempt_count = attempt_count + 1, current_attempt_id = ${attemptId}
    where project_id = ${projectId} and id = ${c.id}
    returning generation, state_version`;
  if (!t) throw new Error('claim: không cập nhật được task đã khóa');
  const generation = Number(t.generation);
  const stateVersion = Number(t.state_version);

  // Bước 10: attempt, lease, reservation.
  await tx`
    insert into task_attempts (id, project_id, task_id, revision, execution_input_id, worker_id, generation, control_epoch, state, process_state)
    values (${attemptId}, ${projectId}, ${c.id}, ${c.revision}, ${c.input_id}, ${p.workerId}, ${generation}, ${p.workerEpoch}, 'claimed', 'not_started')`;
  await tx`
    insert into task_leases (id, project_id, task_id, attempt_id, worker_id, generation, control_epoch, state, issued_at, expires_at)
    values (${crypto.randomUUID()}, ${projectId}, ${c.id}, ${attemptId}, ${p.workerId}, ${generation}, ${p.workerEpoch}, 'active', ${p.now}, ${expires})`;
  await tx`
    insert into capacity_reservations (attempt_id, project_id, task_id, worker_id, generation, control_epoch)
    values (${attemptId}, ${projectId}, ${c.id}, ${p.workerId}, ${generation}, ${p.workerEpoch})`;
  await tx`
    insert into budget_reservations (attempt_id, project_id, task_id, budget_window_start, max_tokens, max_cost_micros, status)
    values (${attemptId}, ${projectId}, ${c.id}, ${windowStart}, ${tokens}, ${p.maxCostMicrosAttempt}, 'reserved')`;

  // Bước 11: counter (đã khóa ở các bước trên).
  await tx`update global_capacity set active_count = active_count + 1 where id = 1`;
  await tx`update workers set active_count = active_count + 1 where id = ${p.workerId}`;
  await tx`update projects set active_count = active_count + 1, last_claimed_at = ${p.now} where id = ${projectId}`;
  await tx`
    update project_budgets set reserved_tokens = reserved_tokens + ${tokens},
                               reserved_cost_micros = reserved_cost_micros + ${p.maxCostMicrosAttempt}
    where project_id = ${projectId} and window_start = ${windowStart}`;

  // Bước 12: sự kiện, audit, outbox (cùng transaction).
  const eventId = crypto.randomUUID();
  await tx`
    insert into domain_events (id, project_id, task_id, sequence, type, payload)
    values (${eventId}, ${projectId}, ${c.id}, ${stateVersion}, 'task.claimed', ${tx.json({ attemptId, generation })})`;
  await tx`
    insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
    values (${crypto.randomUUID()}, ${projectId}, ${p.actorId}, 'scheduler', 'claim', 'task', ${c.id}, ${p.idempotencyKey}, ${tx.json({ attemptId })})`;
  await tx`
    insert into outbox_events (event_id, delivery_state, attempts, next_attempt_at)
    values (${eventId}, 'pending', 0, ${p.now})`;

  return { kind: 'claimed', taskId: c.id, attemptId, projectId, generation, stateVersion };
}
