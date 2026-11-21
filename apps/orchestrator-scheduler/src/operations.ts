import type { Tx } from './claim.js';
import { handoff, type Fence } from './lifecycle.js';
import { withIdempotency, type IdemOutcome, type IdemResponse } from './idempotency.js';

type HandoffBody = { handoffId?: string; reason?: string };

/** Handoff có idempotency: retry do timeout với cùng key trả lại kết quả cũ, không tạo handoff thứ hai (T09). */
export async function handoffIdempotent(
  tx: Tx,
  key: { actorId: string; idempotencyKey: string; requestHash: string },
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
): Promise<IdemOutcome<HandoffBody> | { kind: 'rejected'; status: number; reason: string }> {
  const outcome = await withIdempotency(
    tx,
    { actorId: key.actorId, operation: 'handoff', key: key.idempotencyKey, requestHash: key.requestHash, now },
    async (): Promise<IdemResponse<HandoffBody>> => {
      const r = await handoff(tx, f, input, now);
      if (r.kind === 'ok' && r.handoffId) return { status: 200, body: { handoffId: r.handoffId } };
      if (r.kind === 'fence') {
        return { status: r.reason === 'stale' ? 409 : 410, body: { reason: r.reason } };
      }
      return { status: 422, body: { reason: r.kind === 'invalid_state' ? r.detail : r.kind } };
    },
  );
  if (outcome.kind === 'executed' && outcome.status !== 200) {
    return { kind: 'rejected', status: outcome.status, reason: JSON.stringify(outcome.body) };
  }
  return outcome;
}
