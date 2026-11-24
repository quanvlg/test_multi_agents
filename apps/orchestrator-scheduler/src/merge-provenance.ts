import type { Tx } from './claim.js';

/**
 * Provenance khi merge (T25, INV12). Ghi `merge_method`, `resulting_commit` và kiểm PR head gốc khớp run.
 * Trạng thái `merged` cần `e2_check_run_ref` (E2 độc lập, T23), nên chưa đặt ở đây.
 */
export type MergeProvenanceResult = 'recorded' | 'head_mismatch' | 'run_not_open';

export async function recordMergeProvenance(
  tx: Tx,
  r: {
    projectId: string;
    runId: string;
    prNumber: string;
    mergeMethod: 'merge' | 'squash' | 'rebase';
    originalPrHead: string;
    resultingCommit: string;
    now: Date;
    actorId: string;
    correlationId: string;
  },
): Promise<MergeProvenanceResult> {
  const [run] = await tx<{ head_commit: string; state: string }[]>`
    select head_commit, state from integration_runs where project_id = ${r.projectId} and id = ${r.runId} for update`;
  if (!run) return 'run_not_open';
  if (run.state !== 'pr_opened' && run.state !== 'checks_pending') return 'run_not_open';
  // PR head gốc phải là đúng commit mà run đã đăng ký; nếu không, không ghi provenance.
  if (run.head_commit !== r.originalPrHead) return 'head_mismatch';

  await tx`
    update integration_runs set pr_number = ${r.prNumber}, merge_method = ${r.mergeMethod},
      resulting_commit = ${r.resultingCommit}, updated_at = ${r.now}
    where project_id = ${r.projectId} and id = ${r.runId}`;
  await tx`
    insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details, created_at)
    values (gen_random_uuid(), ${r.projectId}, ${r.actorId}, 'integration_service', 'integration_merge_recorded',
            'integration_run', ${r.runId}, ${r.correlationId},
            ${tx.json({ pr_number: r.prNumber, merge_method: r.mergeMethod, original_pr_head: r.originalPrHead, resulting_commit: r.resultingCommit })},
            ${r.now})`;
  return 'recorded';
}
