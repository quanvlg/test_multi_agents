import { assertAttemptTransition, nextTaskStatus, type AttemptState, type TaskStatus } from '@mac/domain';
import type { Tx } from './claim.js';

/**
 * Vòng đời attempt sau claim: handoff, hết hạn lease, hủy, thu hồi (spec v2.10 §5, §6.2, §7.1, §7.3).
 * Mọi thao tác chạy trong transaction do bên gọi mở, và khóa theo lock order §6.1:
 *   system_state (FOR SHARE) → global_capacity → workers → projects → tasks → task_attempts → task_leases.
 * Mọi thao tác giải phóng slot đối chiếu fence 6-tuple (P0-1) và chỉ giảm counter khi UPDATE trả đúng 1 dòng.
 */

export interface Fence {
  projectId: string;
  taskId: string;
  attemptId: string;
  workerId: string;
  generation: number;
  controlEpoch: string;
}

export type FenceCheck = 'ok' | 'epoch' | 'stale' | 'expired';

interface Locked {
  epoch: string | undefined;
  task:
    | {
        status: TaskStatus;
        generation: number;
        state_version: number;
        attempt_count: number;
        max_attempts: number;
        current_revision: number | null;
      }
    | undefined;
  att:
    | {
        state: AttemptState;
        process_state: string;
        worker_id: string;
        generation: number;
        control_epoch: string;
        project_id: string;
        task_id: string;
      }
    | undefined;
  lease: { state: string; expires_at: Date } | undefined;
}

const TERMINAL: readonly AttemptState[] = ['succeeded', 'failed', 'revoked', 'expired'];

async function lockScope(tx: Tx, f: Fence): Promise<Locked> {
  const [sys] = await tx<{ current_epoch: string }[]>`select current_epoch from system_state where id = 1 for share`;
  await tx`select 1 from global_capacity where id = 1 for update`;
  await tx`select 1 from workers where id = ${f.workerId} for update`;
  await tx`select 1 from projects where id = ${f.projectId} for update`;
  const [task] = await tx<
    {
      status: TaskStatus;
      generation: string;
      state_version: string;
      attempt_count: number;
      max_attempts: number;
      current_revision: number | null;
    }[]
  >`select status, generation, state_version, attempt_count, max_attempts, current_revision
    from tasks where project_id = ${f.projectId} and id = ${f.taskId} for update`;
  const [att] = await tx<
    {
      state: AttemptState;
      process_state: string;
      worker_id: string;
      generation: string;
      control_epoch: string;
      project_id: string;
      task_id: string;
    }[]
  >`select state, process_state, worker_id, generation, control_epoch, project_id, task_id
    from task_attempts where id = ${f.attemptId} for update`;
  const [lease] = await tx<{ state: string; expires_at: Date }[]>`
    select state, expires_at from task_leases where attempt_id = ${f.attemptId} for update`;
  return {
    epoch: sys?.current_epoch,
    task: task && {
      status: task.status,
      generation: Number(task.generation),
      state_version: Number(task.state_version),
      attempt_count: task.attempt_count,
      max_attempts: task.max_attempts,
      current_revision: task.current_revision,
    },
    att: att && { ...att, generation: Number(att.generation) },
    lease,
  };
}

/** Thứ tự kiểm: epoch (410) → fence khớp (409) → lease và attempt còn sống (410). */
function checkFence(l: Locked, f: Fence, now: Date): FenceCheck {
  if (l.epoch !== f.controlEpoch) return 'epoch';
  if (!l.task || !l.att) return 'stale';
  const a = l.att;
  if (
    a.project_id !== f.projectId ||
    a.task_id !== f.taskId ||
    a.worker_id !== f.workerId ||
    a.generation !== f.generation ||
    a.control_epoch !== f.controlEpoch ||
    l.task.generation !== f.generation
  ) {
    return 'stale';
  }
  if (TERMINAL.includes(a.state)) return 'expired';
  if (!l.lease || l.lease.state !== 'active' || l.lease.expires_at <= now) return 'expired';
  return 'ok';
}

/** P0-1: giải phóng slot đúng một lần, đối chiếu 6-tuple. Trả true nếu thực sự giải phóng. */
async function releaseSlot(tx: Tx, f: Fence, reason: string): Promise<boolean> {
  const rows = await tx<{ attempt_id: string }[]>`
    update capacity_reservations set released_at = clock_timestamp(), release_reason = ${reason}
    where attempt_id = ${f.attemptId} and project_id = ${f.projectId} and task_id = ${f.taskId}
      and worker_id = ${f.workerId} and generation = ${f.generation} and control_epoch = ${f.controlEpoch}
      and released_at is null
    returning attempt_id`;
  if (rows.length !== 1) return false;
  await tx`update global_capacity set active_count = active_count - 1 where id = 1`;
  await tx`update workers set active_count = active_count - 1 where id = ${f.workerId}`;
  await tx`update projects set active_count = active_count - 1 where id = ${f.projectId}`;
  return true;
}

/** Actor hệ thống cho audit do scheduler tự ghi. */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

/**
 * Quyết toán hoặc hoàn trả budget của attempt (khóa theo §6.1 bước 6).
 * Hoàn trả phần giữ chỗ luôn. Khi quyết toán: chi tiêu được cộng nhưng không vượt phần còn lại của cửa sổ
 * (để không vi phạm ràng buộc DB). Nếu usage vượt phần giữ chỗ của attempt thì project bị tạm dừng
 * (status = paused) để chờ xem xét, và ghi audit.
 */
async function settleBudget(
  tx: Tx,
  attemptId: string,
  projectId: string,
  status: 'settled' | 'released',
  used?: { tokens: number; costMicros: number },
): Promise<void> {
  const [r] = await tx<{ budget_window_start: Date; max_tokens: string; max_cost_micros: string }[]>`
    select budget_window_start, max_tokens, max_cost_micros from budget_reservations
    where attempt_id = ${attemptId} and status = 'reserved' for update`;
  if (!r) return;
  const usedTokens = status === 'settled' ? (used?.tokens ?? 0) : 0;
  const usedCost = status === 'settled' ? (used?.costMicros ?? 0) : 0;
  const reservedTokens = Number(r.max_tokens);
  const reservedCost = Number(r.max_cost_micros);

  await tx`
    update budget_reservations set status = ${status},
      settled_tokens = ${status === 'settled' ? usedTokens : null},
      settled_cost_micros = ${status === 'settled' ? usedCost : null},
      updated_at = clock_timestamp()
    where attempt_id = ${attemptId}`;
  await tx`
    update project_budgets set reserved_tokens = reserved_tokens - ${reservedTokens},
                               reserved_cost_micros = reserved_cost_micros - ${reservedCost}
    where project_id = ${projectId} and window_start = ${r.budget_window_start}`;
  if (status !== 'settled') return;

  // Chi tiêu chỉ được cộng trong phần còn lại của cửa sổ (reserved + spent ≤ max).
  const [b] = await tx<
    {
      max_tokens: string;
      reserved_tokens: string;
      spent_tokens: string;
      max_cost_micros: string;
      reserved_cost_micros: string;
      spent_cost_micros: string;
    }[]
  >`
    select max_tokens, reserved_tokens, spent_tokens, max_cost_micros, reserved_cost_micros, spent_cost_micros
    from project_budgets where project_id = ${projectId} and window_start = ${r.budget_window_start} for update`;
  if (!b) return;
  const roomTokens = Math.max(0, Number(b.max_tokens) - Number(b.reserved_tokens) - Number(b.spent_tokens));
  const roomCost = Math.max(
    0,
    Number(b.max_cost_micros) - Number(b.reserved_cost_micros) - Number(b.spent_cost_micros),
  );
  const addTokens = Math.min(usedTokens, roomTokens);
  const addCost = Math.min(usedCost, roomCost);
  await tx`
    update project_budgets set spent_tokens = spent_tokens + ${addTokens}, spent_cost_micros = spent_cost_micros + ${addCost}
    where project_id = ${projectId} and window_start = ${r.budget_window_start}`;

  if (usedTokens > reservedTokens || usedCost > reservedCost) {
    await tx`update projects set status = 'paused' where id = ${projectId}`;
    await tx`
      insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
      values (${crypto.randomUUID()}, ${projectId}, ${SYSTEM_ACTOR}, 'scheduler', 'budget_overrun', 'project', ${projectId}, ${attemptId},
              ${tx.json({ attemptId, usedTokens, reservedTokens, usedCost, reservedCost, addedCost: addCost })})`;
  }
}

/** Chuyển trạng thái task theo FSM, tăng state_version và ghi sự kiện + outbox cùng transaction. */
async function moveTask(
  tx: Tx,
  f: { projectId: string; taskId: string },
  from: TaskStatus,
  command: string,
  now: Date,
  payload: object,
): Promise<number> {
  const to = nextTaskStatus(from, command);
  const [t] = await tx<{ state_version: string }[]>`
    update tasks set status = ${to}, state_version = state_version + 1
    where project_id = ${f.projectId} and id = ${f.taskId} returning state_version`;
  if (!t) throw new Error('moveTask: không cập nhật được task đã khóa');
  const sv = Number(t.state_version);
  const eventId = crypto.randomUUID();
  await tx`
    insert into domain_events (id, project_id, task_id, sequence, type, payload)
    values (${eventId}, ${f.projectId}, ${f.taskId}, ${sv}, ${'task.' + command}, ${tx.json({ ...payload, from, to })})`;
  await tx`insert into outbox_events (event_id, delivery_state, attempts, next_attempt_at) values (${eventId}, 'pending', 0, ${now})`;
  return sv;
}

export type OpResult =
  { kind: 'ok' } | { kind: 'fence'; reason: Exclude<FenceCheck, 'ok'> } | { kind: 'invalid_state'; detail: string };

/** Worker nộp handoff: attempt đang running, task executing → handoff_pending (§5.1). */
export async function handoff(
  tx: Tx,
  f: Fence,
  input: {
    headCommit: string;
    baseCommit: string;
    manifestKey: string;
    evidenceDigest: string;
    usedTokens: number;
    usedCostMicros: number;
  },
  now: Date,
): Promise<OpResult & { handoffId?: string }> {
  const l = await lockScope(tx, f);
  const check = checkFence(l, f, now);
  if (check !== 'ok') return { kind: 'fence', reason: check };
  if (l.att?.state !== 'running')
    return { kind: 'invalid_state', detail: `attempt không ở running: ${l.att?.state ?? 'thiếu'}` };
  if (!l.task || l.task.current_revision === null) return { kind: 'invalid_state', detail: 'task thiếu revision' };

  const handoffId = crypto.randomUUID();
  await moveTask(tx, f, l.task.status, 'handoff', now, { attemptId: f.attemptId });
  await tx`
    insert into handoffs (id, project_id, task_id, revision, attempt_id, head_commit, base_commit,
                          manifest_object_key, evidence_digest, validation_state)
    values (${handoffId}, ${f.projectId}, ${f.taskId}, ${l.task.current_revision}, ${f.attemptId},
            ${input.headCommit}, ${input.baseCommit}, ${input.manifestKey}, ${input.evidenceDigest}, 'pending')`;
  await tx`update task_leases set state = 'completed' where attempt_id = ${f.attemptId}`;
  await tx`update task_attempts set state = 'succeeded', ended_at = ${now} where id = ${f.attemptId}`;
  await releaseSlot(tx, f, 'handoff');
  await settleBudget(tx, f.attemptId, f.projectId, 'settled', {
    tokens: input.usedTokens,
    costMicros: input.usedCostMicros,
  });
  return { kind: 'ok', handoffId };
}

/** Chuyển trạng thái attempt theo FSM §5.2 (kiểm fence trước). */
export async function advanceAttempt(tx: Tx, f: Fence, to: AttemptState, now: Date): Promise<OpResult> {
  const l = await lockScope(tx, f);
  const check = checkFence(l, f, now);
  if (check !== 'ok') return { kind: 'fence', reason: check };
  if (!l.att) return { kind: 'fence', reason: 'stale' };
  try {
    assertAttemptTransition(l.att.state, to);
  } catch (e) {
    return { kind: 'invalid_state', detail: (e as Error).message };
  }
  await tx`update task_attempts set state = ${to}, started_at = case when ${to} = 'running' then ${now} else started_at end,
             ended_at = case when ${to} in ('succeeded','failed','revoked','expired') then ${now} else ended_at end
           where id = ${f.attemptId}`;
  return { kind: 'ok' };
}

/** Hết hạn lease (T12): lease → expired, attempt → expired, giải phóng slot; retry hoặc blocked; quarantine nếu process còn sống. */
export async function expireLease(
  tx: Tx,
  projectId: string,
  taskId: string,
  now: Date,
  retryBackoffMs = 60_000,
): Promise<
  { kind: 'expired'; next: 'retry_wait' | 'blocked' | 'cancel_pending'; quarantined: boolean } | { kind: 'none' }
> {
  // Tìm ứng viên KHÔNG khóa: khóa lease trước global_capacity sẽ đảo lock order §6.1 và gây deadlock
  // (đã phát hiện bởi T50). Sau đó khóa theo đúng thứ tự trong lockScope và kiểm lại.
  const [lease] = await tx<{ attempt_id: string; worker_id: string; generation: string; control_epoch: string }[]>`
    select l.attempt_id, l.worker_id, l.generation, l.control_epoch from task_leases l
    where l.project_id = ${projectId} and l.task_id = ${taskId} and l.state = 'active' and l.expires_at <= ${now}`;
  if (!lease) return { kind: 'none' };
  const f: Fence = {
    projectId,
    taskId,
    attemptId: lease.attempt_id,
    workerId: lease.worker_id,
    generation: Number(lease.generation),
    controlEpoch: lease.control_epoch,
  };
  const l = await lockScope(tx, f);
  if (!l.task || !l.att) return { kind: 'none' };
  // Kiểm lại sau khi khóa: lease có thể đã được giải phóng bởi thao tác khác.
  if (!l.lease || l.lease.state !== 'active' || l.lease.expires_at > now) return { kind: 'none' };

  // Process còn sống hoặc không rõ → quarantine worker, không nhận task mới (§5.2).
  const quarantined = l.att.process_state === 'alive' || l.att.process_state === 'unknown';

  if (l.task.status === 'cancel_requested') {
    // Đang hủy: lease hết hạn nhưng GIỮ slot và task cho tới khi có Proof-of-Stop (§5.2, §7.3, T11).
    await tx`update task_leases set state = 'expired' where attempt_id = ${f.attemptId}`;
    if (quarantined) await tx`update workers set status = 'quarantined' where id = ${f.workerId}`;
    return { kind: 'expired', next: 'cancel_pending', quarantined };
  }
  if (l.task.status !== 'executing') return { kind: 'none' };

  await tx`update task_leases set state = 'expired' where attempt_id = ${f.attemptId}`;
  await tx`update task_attempts set state = 'expired', ended_at = ${now} where id = ${f.attemptId}`;
  await releaseSlot(tx, f, 'expiry');
  await settleBudget(tx, f.attemptId, projectId, 'released');
  if (quarantined) await tx`update workers set status = 'quarantined' where id = ${f.workerId}`;

  const retryable = l.task.attempt_count < l.task.max_attempts;
  if (retryable) {
    // CHECK tasks: retry_wait bắt buộc có next_retry_at, nên đặt trước khi đổi trạng thái.
    await tx`update tasks set next_retry_at = ${new Date(now.getTime() + retryBackoffMs)} where project_id = ${projectId} and id = ${taskId}`;
    await moveTask(tx, f, l.task.status, 'lease_expired', now, { attemptId: f.attemptId });
    return { kind: 'expired', next: 'retry_wait', quarantined };
  }
  await moveTask(tx, f, l.task.status, 'fail_fatal', now, { attemptId: f.attemptId });
  return { kind: 'expired', next: 'blocked', quarantined };
}

/** Hủy khi đang chạy: task → cancel_requested, phát lệnh dừng, GIỮ slot tới khi có Proof-of-Stop (T11). */
export async function requestCancel(tx: Tx, f: Fence, now: Date): Promise<OpResult> {
  const l = await lockScope(tx, f);
  const check = checkFence(l, f, now);
  if (check !== 'ok') return { kind: 'fence', reason: check };
  if (!l.task) return { kind: 'fence', reason: 'stale' };
  if (l.task.status !== 'executing' && l.task.status !== 'handoff_pending') {
    return { kind: 'invalid_state', detail: `không hủy được khi task ở ${l.task.status}` };
  }
  await moveTask(tx, f, l.task.status, 'cancel', now, { attemptId: f.attemptId });
  await tx`update task_attempts set process_state = 'stop_requested' where id = ${f.attemptId}`;
  return { kind: 'ok' };
}

/** Xác nhận hủy bằng Proof-of-Stop (§7.3). Không có bằng chứng thì giữ nguyên cancel_requested. */
export async function confirmCancel(tx: Tx, f: Fence, stopProofRef: string | null, now: Date): Promise<OpResult> {
  if (!stopProofRef) return { kind: 'invalid_state', detail: 'thiếu Proof-of-Stop' };
  const l = await lockScope(tx, f);
  // Proof-of-Stop là bằng chứng có thẩm quyền (§7.3): chấp nhận cả khi lease đã hết hạn lúc đang hủy.
  const raw = checkFence(l, f, now);
  const cancelingExpired =
    raw === 'expired' &&
    l.task?.status === 'cancel_requested' &&
    l.lease?.state === 'expired' &&
    l.att !== undefined &&
    !TERMINAL.includes(l.att.state);
  const check: FenceCheck = cancelingExpired ? 'ok' : raw;
  if (check !== 'ok') return { kind: 'fence', reason: check };
  if (!l.task || l.task.status !== 'cancel_requested') {
    return { kind: 'invalid_state', detail: `task không ở cancel_requested: ${l.task?.status ?? 'thiếu'}` };
  }
  await moveTask(tx, f, l.task.status, 'confirm_cancel', now, { attemptId: f.attemptId, stopProofRef });
  await tx`update task_attempts set process_state = 'stopped', stop_proof_ref = ${stopProofRef}, state = 'revoked', ended_at = ${now}
           where id = ${f.attemptId}`;
  await tx`update task_leases set state = 'revoked' where attempt_id = ${f.attemptId}`;
  await releaseSlot(tx, f, 'cancel');
  await settleBudget(tx, f.attemptId, f.projectId, 'released');
  return { kind: 'ok' };
}

/** Thu hồi cứng: lease và attempt revoked, task executing → blocked (fail_fatal), giải phóng slot. */
export async function revokeAttempt(tx: Tx, f: Fence, now: Date): Promise<OpResult> {
  const l = await lockScope(tx, f);
  const check = checkFence(l, f, now);
  if (check !== 'ok') return { kind: 'fence', reason: check };
  if (!l.task) return { kind: 'fence', reason: 'stale' };
  await moveTask(tx, f, l.task.status, 'fail_fatal', now, { attemptId: f.attemptId });
  await tx`update task_attempts set state = 'revoked', ended_at = ${now} where id = ${f.attemptId}`;
  await tx`update task_leases set state = 'revoked' where attempt_id = ${f.attemptId}`;
  await releaseSlot(tx, f, 'revoke');
  await settleBudget(tx, f.attemptId, f.projectId, 'released');
  return { kind: 'ok' };
}

/** Heartbeat của worker (§7.1): gia hạn lease TTL 90 giây. Lease đã hết hạn thì không gia hạn được. */
export const LEASE_TTL_MS = 90_000;

export async function renewLease(tx: Tx, f: Fence, now: Date): Promise<OpResult> {
  const l = await lockScope(tx, f);
  const check = checkFence(l, f, now);
  if (check !== 'ok') return { kind: 'fence', reason: check };
  await tx`update task_leases set expires_at = ${new Date(now.getTime() + LEASE_TTL_MS)} where attempt_id = ${f.attemptId}`;
  return { kind: 'ok' };
}

/** retry_due (§5.1): retry_wait → ready khi đã qua backoff. Task được claim lại với generation mới. */
export async function retryDue(tx: Tx, projectId: string, taskId: string, now: Date): Promise<OpResult> {
  const [t] = await tx<{ status: TaskStatus; next_retry_at: Date | null }[]>`
    select status, next_retry_at from tasks where project_id = ${projectId} and id = ${taskId} for update`;
  if (!t || t.status !== 'retry_wait')
    return { kind: 'invalid_state', detail: `task không ở retry_wait: ${t?.status ?? 'thiếu'}` };
  if (!t.next_retry_at || t.next_retry_at > now) return { kind: 'invalid_state', detail: 'chưa đến hạn retry' };
  await moveTask(tx, { projectId, taskId }, 'retry_wait', 'retry_due', now, {});
  await tx`update tasks set ready_at = ${now} where project_id = ${projectId} and id = ${taskId}`;
  return { kind: 'ok' };
}
