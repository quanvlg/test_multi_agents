import { verifyArtifact, type ArtifactVerdict } from '@mac/domain';
import { sha256Hex } from '@mac/platform';
import type { Tx } from './claim.js';

/**
 * Private Artifact Store (spec Phase 3, T18): băm nội dung thật do Store cung cấp, so với giá trị khai báo.
 * Sai hash hoặc size thì ghi artifact với status `quarantined`. Dòng audit ghi lý do và digest quan sát được.
 * Hàm chạy trong transaction của caller; không gọi mạng ngoài transaction.
 */
export interface RegisterArtifactInput {
  id: string;
  projectId: string;
  taskId: string;
  handoffId: string;
  storageKey: string;
  objectVersion: string;
  mediaType: string;
  declaredSha256: string;
  declaredSizeBytes: number;
  content: Uint8Array;
  actorId: string;
  correlationId: string;
}

export interface RegisterArtifactResult {
  id: string;
  verdict: ArtifactVerdict;
  observedSha256: string;
  observedSizeBytes: number;
}

export async function registerArtifact(tx: Tx, input: RegisterArtifactInput): Promise<RegisterArtifactResult> {
  const observedSha256 = sha256Hex(input.content);
  const observedSizeBytes = input.content.byteLength;
  const verdict = verifyArtifact(
    { sha256: input.declaredSha256, sizeBytes: input.declaredSizeBytes },
    { sha256: observedSha256, sizeBytes: observedSizeBytes },
  );
  const status = verdict.status === 'finalized' ? 'finalized' : 'quarantined';

  await tx`
    insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status)
    values (${input.id}, ${input.projectId}, ${input.taskId}, ${input.handoffId}, ${input.storageKey},
            ${input.objectVersion}, ${input.declaredSha256}, ${input.declaredSizeBytes}, ${input.mediaType}, ${status})`;

  await tx`
    insert into audit_logs (id, project_id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
    values (gen_random_uuid(), ${input.projectId}, ${input.actorId}, 'scheduler',
            ${status === 'finalized' ? 'artifact_finalized' : 'artifact_quarantined'}, 'artifact', ${input.id},
            ${input.correlationId},
            ${tx.json({
              reasons: verdict.status === 'quarantined' ? verdict.reasons : [],
              declared_sha256: input.declaredSha256,
              observed_sha256: observedSha256,
              declared_size_bytes: input.declaredSizeBytes,
              observed_size_bytes: observedSizeBytes,
            })})`;

  return { id: input.id, verdict, observedSha256, observedSizeBytes };
}
