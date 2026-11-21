import type { Tx } from './claim.js';
import { authorize } from './authz.js';

/**
 * Mở lại project sau khi bị tạm dừng vì vượt ngân sách (quyết định Owner).
 * Chỉ Owner (quyền approve_risk) được mở lại. Boss hoặc người khác bị từ chối và không đổi gì.
 * Mọi lần mở lại đều được ghi audit kèm lý do.
 */
export type ResumeResult =
  { kind: 'resumed' } | { kind: 'forbidden' } | { kind: 'not_found' } | { kind: 'not_paused'; status: string };

export async function resumeProject(
  tx: Tx,
  projectId: string,
  actorId: string,
  reason: string,
  now: Date,
): Promise<ResumeResult> {
  const authz = await authorize(tx, actorId, projectId, 'approve_risk');
  if (authz.kind === 'not_found') return { kind: 'not_found' };
  if (authz.kind === 'forbidden') return { kind: 'forbidden' };

  const [p] = await tx<{ status: string }[]>`select status from projects where id = ${projectId} for update`;
  if (!p) return { kind: 'not_found' };
  if (p.status !== 'paused') return { kind: 'not_paused', status: p.status };
  if (reason.trim().length === 0) throw new Error('mở lại project cần lý do');

  await tx`update projects set status = 'active' where id = ${projectId}`;
  await tx`
    insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
    values (${crypto.randomUUID()}, ${projectId}, ${actorId}, 'owner', 'project_resumed', 'project', ${projectId}, ${crypto.randomUUID()},
            ${tx.json({ reason, at: now.toISOString() })})`;
  return { kind: 'resumed' };
}
