import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Tx } from './claim.js';

/**
 * Approval của Owner (spec §6.x, INV06, T20–T22). Chạy trong transaction của caller.
 *
 * Nonce là HMAC-SHA256(khóa server, request|subject|actor). Không cần bảng lưu nonce đã phát hành,
 * và không đổi schema. Chống replay nhờ UNIQUE(nonce) và UNIQUE(approval_request_id, actor_id) trong DB.
 */

export type Actor = { id: string; role: 'owner' | 'boss' };

export type DecisionOutcome =
  | { kind: 'ok'; decisionId: string }
  | { kind: 'not_found' }
  | { kind: 'forbidden'; reason: 'role' | 'no_permission' | 'invalid_nonce' } // 403
  | { kind: 'conflict'; reason: 'already_decided' | 'nonce_replay' } // 409
  | { kind: 'gone'; reason: 'expired' } // 410
  | { kind: 'unprocessable'; reason: 'subject_changed' }; // 422

export function issueNonce(key: Buffer, requestId: string, subjectDigest: string, actorId: string): string {
  return createHmac('sha256', key).update(`${requestId}|${subjectDigest}|${actorId}`).digest('base64url');
}

function nonceMatches(key: Buffer, expected: string, presented: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function createApprovalRequest(
  tx: Tx,
  r: {
    id: string;
    projectId: string;
    taskId: string;
    revision: number;
    purpose: 'execution_authorization' | 'result_acceptance' | 'integration_authorization';
    subjectDigest: string;
    requiredRole: 'boss' | 'owner';
    requestedBy: string;
    expiresAt: Date;
    now: Date;
  },
): Promise<string> {
  await tx`
    insert into approval_requests (id, project_id, task_id, revision, purpose, subject_digest, required_role, requested_by, expires_at, created_at)
    values (${r.id}, ${r.projectId}, ${r.taskId}, ${r.revision}, ${r.purpose}, ${r.subjectDigest}, ${r.requiredRole},
            ${r.requestedBy}, ${r.expiresAt}, ${r.now})`;
  return r.id;
}

export async function decideApproval(
  tx: Tx,
  input: {
    projectId: string;
    requestId: string;
    actor: Actor;
    decision: 'approved' | 'rejected';
    subjectDigest: string;
    nonce: string;
    reason: string;
    nonceKey: Buffer;
    now: Date;
    correlationId: string;
  },
): Promise<DecisionOutcome> {
  const [req] = await tx<
    {
      id: string;
      task_id: string;
      revision: number;
      subject_digest: string;
      required_role: string;
      expires_at: Date;
    }[]
  >`select id, task_id, revision, subject_digest, required_role, expires_at
    from approval_requests where project_id = ${input.projectId} and id = ${input.requestId} for update`;
  if (!req) return { kind: 'not_found' };

  // 1. Vai trò (T20): Boss không quyết định được request cần Owner.
  if (req.required_role === 'owner' && input.actor.role !== 'owner') return { kind: 'forbidden', reason: 'role' };

  // 2. Owner phải có quyền approve_risk còn hiệu lực trong project.
  if (input.actor.role === 'owner') {
    const [m] = await tx<{ ok: boolean }[]>`
      select exists (
        select 1 from project_memberships
        where project_id = ${input.projectId} and actor_id = ${input.actor.id}
          and actor_type = 'owner' and permission = 'approve_risk' and enabled
      ) as ok`;
    if (!m?.ok) return { kind: 'forbidden', reason: 'no_permission' };
  }

  // 3. Nonce phải đúng request, đúng subject và đúng actor (T20).
  const expectedNonce = issueNonce(input.nonceKey, req.id, req.subject_digest, input.actor.id);
  if (!nonceMatches(input.nonceKey, expectedNonce, input.nonce)) return { kind: 'forbidden', reason: 'invalid_nonce' };

  // 4. Hết hạn (410).
  if (req.expires_at.getTime() <= input.now.getTime()) return { kind: 'gone', reason: 'expired' };

  // 5. Subject phải khớp request và khớp trạng thái hiện tại của task (T21, 422).
  if (input.subjectDigest !== req.subject_digest) return { kind: 'unprocessable', reason: 'subject_changed' };
  const [cur] = await tx<{ current_revision: number | null; input_digest: string | null }[]>`
    select t.current_revision, ei.input_digest
    from tasks t left join execution_inputs ei on ei.id = t.current_input_id
    where t.project_id = ${input.projectId} and t.id = ${req.task_id}`;
  if (cur?.current_revision !== req.revision || cur.input_digest !== req.subject_digest) {
    return { kind: 'unprocessable', reason: 'subject_changed' };
  }

  // 6. Replay (409): mỗi actor quyết định một lần; nonce chỉ dùng một lần.
  const [dup] = await tx<{ ok: boolean }[]>`
    select exists (select 1 from approval_decisions
                   where approval_request_id = ${req.id} and actor_id = ${input.actor.id}) as ok`;
  if (dup?.ok) return { kind: 'conflict', reason: 'already_decided' };
  const [nonceUsed] = await tx<
    { ok: boolean }[]
  >`select exists (select 1 from approval_decisions where nonce = ${input.nonce}) as ok`;
  if (nonceUsed?.ok) return { kind: 'conflict', reason: 'nonce_replay' };

  // 7. Ghi append-only. DB còn kiểm digest (FK) và vai trò (trigger, CHECK).
  const decisionId = crypto.randomUUID();
  await tx`
    insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason, decided_at)
    values (${decisionId}, ${input.projectId}, ${req.id}, ${input.actor.id}, ${input.actor.role}, ${input.decision},
            ${input.subjectDigest}, ${input.nonce}, ${input.reason}, ${input.now})`;
  await tx`
    insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details, created_at)
    values (gen_random_uuid(), ${input.projectId}, ${input.actor.id}, ${input.actor.role}, 'approval_decided',
            'approval_decision', ${decisionId}, ${input.correlationId},
            ${tx.json({ request_id: req.id, decision: input.decision, subject_digest: input.subjectDigest })}, ${input.now})`;
  return { kind: 'ok', decisionId };
}

export type InvalidationReason = 'revision_changed' | 'base_changed' | 'head_changed' | 'policy_changed' | 'manual';

/**
 * Vô hiệu hóa mọi approval còn hiệu lực của task có subject khác `newSubjectDigest` (T21).
 * Idempotent: mỗi decision chỉ có tối đa một invalidation (UNIQUE trong DB). Trả số dòng mới ghi.
 */
export async function invalidateApprovalsForTask(
  tx: Tx,
  r: {
    projectId: string;
    taskId: string;
    reason: InvalidationReason;
    newSubjectDigest: string;
    now: Date;
  },
): Promise<number> {
  const rows = await tx<{ id: string }[]>`
    insert into approval_invalidations (id, project_id, approval_decision_id, reason, new_subject_digest, invalidated_at)
    select gen_random_uuid(), ad.project_id, ad.id, ${r.reason}, ${r.newSubjectDigest}, ${r.now}
    from approval_decisions ad
    join approval_requests ar on ar.project_id = ad.project_id and ar.id = ad.approval_request_id
    where ad.project_id = ${r.projectId} and ar.task_id = ${r.taskId}
      and ad.decision = 'approved' and ar.subject_digest <> ${r.newSubjectDigest}
      and not exists (select 1 from approval_invalidations ai where ai.approval_decision_id = ad.id)
    on conflict (approval_decision_id) do nothing
    returning id`;
  return rows.length;
}
