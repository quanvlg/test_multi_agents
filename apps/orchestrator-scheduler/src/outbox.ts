import { randomUUID } from 'node:crypto';
import type { Tx } from './claim.js';

/**
 * Transactional outbox (spec §6.4, INV08). Producer ghi `domain_events` + `outbox_events` cùng transaction.
 * Consumer thuê sự kiện theo lease có visibility timeout, ghi kết quả bằng ack/nack có fencing theo số lần thử:
 * lease cũ không ack được sau khi lease mới đã được cấp (attempts đã tăng).
 */

export const OUTBOX_MAX_ATTEMPTS = 8;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 3_600_000;

export interface LeasedEvent {
  eventId: string;
  type: string;
  projectId: string;
  taskId: string;
  payload: unknown;
  attempt: number;
}

/** Ghi sự kiện miền và outbox `pending` trong cùng transaction. Khóa task để sequence không đụng nhau. */
export async function appendDomainEvent(
  tx: Tx,
  r: { projectId: string; taskId: string; type: string; payload: unknown; now: Date },
): Promise<string> {
  await tx`select 1 from tasks where project_id = ${r.projectId} and id = ${r.taskId} for update`;
  const [seq] = await tx<{ next: string }[]>`
    select (coalesce(max(sequence), 0) + 1)::text as next from domain_events
    where project_id = ${r.projectId} and task_id = ${r.taskId}`;
  const eventId = randomUUID();
  await tx`
    insert into domain_events (id, project_id, task_id, sequence, type, payload, occurred_at)
    values (${eventId}, ${r.projectId}, ${r.taskId}, ${seq?.next ?? '1'}, ${r.type}, ${tx.json(r.payload as Parameters<typeof tx.json>[0])}, ${r.now})`;
  await tx`insert into outbox_events (event_id, delivery_state, attempts, next_attempt_at) values (${eventId}, 'pending', 0, ${r.now})`;
  return eventId;
}

/** Thuê các sự kiện đến hạn (pending, hoặc inflight quá visibility). Tăng attempts. */
export async function leaseDue(
  tx: Tx,
  r: { now: Date; visibilityMs: number; types: readonly string[]; limit: number },
): Promise<LeasedEvent[]> {
  const until = new Date(r.now.getTime() + r.visibilityMs);
  const types = [...r.types];
  const rows = await tx<
    { event_id: string; type: string; project_id: string; task_id: string; payload: unknown; attempts: number }[]
  >`
    update outbox_events o set delivery_state = 'inflight', attempts = o.attempts + 1, visibility_until = ${until}
    from domain_events e
    where e.id = o.event_id
      and o.event_id in (
        select o2.event_id from outbox_events o2 join domain_events e2 on e2.id = o2.event_id
        where e2.type = any(${types})
          and ((o2.delivery_state = 'pending' and o2.next_attempt_at <= ${r.now})
            or (o2.delivery_state = 'inflight' and o2.visibility_until <= ${r.now}))
        order by o2.next_attempt_at, o2.event_id
        limit ${r.limit}
        for update of o2 skip locked)
    returning o.event_id, e.type, e.project_id, e.task_id, e.payload, o.attempts`;
  return rows.map((x) => ({
    eventId: x.event_id,
    type: x.type,
    projectId: x.project_id,
    taskId: x.task_id,
    payload: x.payload,
    attempt: x.attempts,
  }));
}

/** Ack: chỉ thành công khi lease hiện tại vẫn là `attempt` này (fencing). Trả false nếu lease đã bị cấp lại. */
export async function ackDelivered(tx: Tx, eventId: string, attempt: number, now: Date): Promise<boolean> {
  const rows = await tx<{ event_id: string }[]>`
    update outbox_events set delivery_state = 'delivered', delivered_at = ${now}, visibility_until = null
    where event_id = ${eventId} and delivery_state = 'inflight' and attempts = ${attempt}
    returning event_id`;
  return rows.length === 1;
}

/** Nack: lỗi có kiểm soát. Quay về pending với backoff, hoặc dead_letter khi hết số lần. Có fencing như ack. */
export async function nackFailed(
  tx: Tx,
  r: { eventId: string; attempt: number; now: Date; errorCode: string },
): Promise<'pending' | 'dead_letter' | 'stale'> {
  const backoff = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, r.attempt - 1));
  const nextAt = new Date(r.now.getTime() + backoff);
  const rows = await tx<{ delivery_state: string }[]>`
    update outbox_events set
      delivery_state = case when attempts >= ${OUTBOX_MAX_ATTEMPTS} then 'dead_letter' else 'pending' end,
      next_attempt_at = ${nextAt}, visibility_until = null, last_error_code = ${r.errorCode}
    where event_id = ${r.eventId} and delivery_state = 'inflight' and attempts = ${r.attempt}
    returning delivery_state`;
  const s = rows[0]?.delivery_state;
  return s === 'pending' || s === 'dead_letter' ? s : 'stale';
}

/** Retention outbox (spec §10.2): chỉ xóa sự kiện đã delivered quá hạn. Pending, inflight, dead_letter không bao giờ bị xóa. */
export async function purgeDeliveredOutbox(tx: Tx, cutoff: Date): Promise<number> {
  const rows = await tx<{ event_id: string }[]>`
    delete from outbox_events
    where delivery_state = 'delivered' and delivered_at < ${cutoff}
    returning event_id`;
  return rows.length;
}
