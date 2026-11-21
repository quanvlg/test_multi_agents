import type postgres from 'postgres';
import type { Tx } from './claim.js';

/**
 * Idempotency cho mutation (§5.1 quy tắc chung 1, OPS-01).
 * Giữ chỗ key trong cùng transaction với thao tác. Chỉ lưu kết quả thành công (2xx).
 * Lỗi nghiệp vụ (409, 410, 422) gỡ giữ chỗ để client thử lại được với cùng key khi điều kiện đã đổi.
 * Cùng key khác payload → conflict (409). Cùng key mà lần trước chưa xong → in_progress.
 */

export interface IdemKey {
  actorId: string;
  operation: string;
  key: string;
  requestHash: string;
  now: Date;
}

export interface IdemResponse<T> {
  status: number;
  body: T;
}

export type IdemOutcome<T> =
  | { kind: 'executed'; status: number; body: T }
  | { kind: 'replay'; status: number; body: T }
  | { kind: 'conflict' }
  | { kind: 'in_progress' };

const TTL_MS = 24 * 3600 * 1000;

export async function withIdempotency<T>(
  tx: Tx,
  k: IdemKey,
  run: () => Promise<IdemResponse<T>>,
): Promise<IdemOutcome<T>> {
  const reserved = await tx<{ key: string }[]>`
    insert into idempotency_keys (actor_id, operation, key, request_hash, response_status, expires_at)
    values (${k.actorId}, ${k.operation}, ${k.key}, ${k.requestHash}, 102, ${new Date(k.now.getTime() + TTL_MS)})
    on conflict do nothing
    returning key`;
  if (reserved.length === 0) {
    const [prev] = await tx<{ request_hash: string; response_status: number; response_body: T | null }[]>`
      select request_hash, response_status, response_body from idempotency_keys
      where actor_id = ${k.actorId} and operation = ${k.operation} and key = ${k.key}`;
    if (!prev) return { kind: 'in_progress' };
    if (prev.request_hash !== k.requestHash) return { kind: 'conflict' };
    if (prev.response_body === null) return { kind: 'in_progress' };
    return { kind: 'replay', status: prev.response_status, body: prev.response_body };
  }

  const r = await run();
  if (r.status >= 200 && r.status < 300) {
    await tx`
      update idempotency_keys set response_status = ${r.status}, response_body = ${tx.json(r.body as unknown as postgres.JSONValue)}
      where actor_id = ${k.actorId} and operation = ${k.operation} and key = ${k.key}`;
  } else {
    await tx`
      delete from idempotency_keys
      where actor_id = ${k.actorId} and operation = ${k.operation} and key = ${k.key}`;
  }
  return { kind: 'executed', status: r.status, body: r.body };
}
