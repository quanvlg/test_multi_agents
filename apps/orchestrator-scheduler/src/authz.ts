import type { Tx } from './claim.js';

/**
 * AuthZ theo project (§3.1, INV03, SEC-04). Mặc định từ chối.
 * Quy ước trả về (theo API policy §3.1): tài nguyên không thuộc quyền của actor trả 404 khi actor không có
 * membership nào trong project đó (để không lộ sự tồn tại cross-project); trả 403 khi có membership
 * nhưng thiếu permission cần thiết.
 */

export const PERMISSIONS = ['read', 'plan', 'review', 'manage_policy', 'approve_risk'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type AuthzResult = { kind: 'allowed' } | { kind: 'forbidden' } | { kind: 'not_found' };

export async function authorize(tx: Tx, actorId: string, projectId: string, needed: Permission): Promise<AuthzResult> {
  const rows = await tx<{ permission: string; enabled: boolean }[]>`
    select permission, enabled from project_memberships
    where project_id = ${projectId} and actor_id = ${actorId}`;
  const active = rows.filter((r) => r.enabled).map((r) => r.permission);
  if (active.length === 0) return { kind: 'not_found' };
  if (active.includes(needed)) return { kind: 'allowed' };
  return { kind: 'forbidden' };
}
