import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { claimNext, type Tx } from '../src/claim.js';
import {
  createApprovalRequest,
  decideApproval,
  invalidateApprovalsForTask,
  issueNonce,
  type DecisionOutcome,
} from '../src/approval.js';
import { DAY, inTx, params, sql, uid, world, type World } from './fixtures.js';

afterAll(async () => {
  await sql.end();
});

const KEY = randomBytes(32);

async function digestOf(tx: Tx, inputId: string): Promise<string> {
  const [r] = await tx<{ input_digest: string }[]>`select input_digest from execution_inputs where id = ${inputId}`;
  if (!r) throw new Error('thiếu execution_input');
  return r.input_digest;
}

/** Tạo approval execution_authorization của task hiện tại, do một owner có quyền approve_risk. */
async function requestAuth(tx: Tx, w: World, opts: { expiresAt?: Date; role?: 'owner' | 'boss' } = {}) {
  const digest = await digestOf(tx, w.inputId);
  const requestId = uid();
  await createApprovalRequest(tx, {
    id: requestId,
    projectId: w.projectId,
    taskId: w.taskId,
    revision: 1,
    purpose: 'execution_authorization',
    subjectDigest: digest,
    requiredRole: 'owner',
    requestedBy: uid(),
    expiresAt: opts.expiresAt ?? new Date(Date.now() + DAY),
    now: w.now,
  });
  return { requestId, digest };
}

async function grantOwner(tx: Tx, w: World, ownerId: string): Promise<void> {
  await tx`insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by)
           values (${w.projectId}, ${ownerId}, 'owner', 'approve_risk', ${uid()})`;
}

async function decide(
  tx: Tx,
  w: World,
  requestId: string,
  digest: string,
  actor: { id: string; role: 'owner' | 'boss' },
  over: { nonce?: string; now?: Date; decision?: 'approved' | 'rejected'; subjectDigest?: string } = {},
): Promise<DecisionOutcome> {
  return decideApproval(tx, {
    projectId: w.projectId,
    requestId,
    actor,
    decision: over.decision ?? 'approved',
    subjectDigest: over.subjectDigest ?? digest,
    nonce: over.nonce ?? issueNonce(KEY, requestId, digest, actor.id),
    reason: 'probe',
    nonceKey: KEY,
    now: over.now ?? w.now,
    correlationId: uid(),
  });
}

describe('T20: AuthZ và nonce của approval', () => {
  it('Boss không quyết định được request cần Owner (403)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const boss = { id: uid(), role: 'boss' as const };
      expect(await decide(tx, w, requestId, digest, boss)).toEqual({ kind: 'forbidden', reason: 'role' });
    });
  });

  it('Owner không có quyền approve_risk trong project bị từ chối (403)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      expect(await decide(tx, w, requestId, digest, { id: uid(), role: 'owner' })).toEqual({
        kind: 'forbidden',
        reason: 'no_permission',
      });
    });
  });

  it('Owner có quyền, nonce đúng: ghi quyết định', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      const r = await decide(tx, w, requestId, digest, owner);
      expect(r.kind).toBe('ok');
    });
  });

  it('nonce giả bị từ chối (403)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      expect(await decide(tx, w, requestId, digest, owner, { nonce: 'forged' })).toEqual({
        kind: 'forbidden',
        reason: 'invalid_nonce',
      });
    });
  });

  it('nonce của request khác không dùng được (403)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const a = await requestAuth(tx, w);
      const b = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      const stolen = issueNonce(KEY, a.requestId, a.digest, owner.id);
      expect(await decide(tx, w, b.requestId, b.digest, owner, { nonce: stolen })).toEqual({
        kind: 'forbidden',
        reason: 'invalid_nonce',
      });
    });
  });

  it('replay: cùng owner quyết định lại request, hoặc dùng lại nonce (409)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      const nonce = issueNonce(KEY, requestId, digest, owner.id);
      expect((await decide(tx, w, requestId, digest, owner, { nonce })).kind).toBe('ok');
      expect(await decide(tx, w, requestId, digest, owner, { nonce })).toEqual({
        kind: 'conflict',
        reason: 'already_decided',
      });
    });
  });

  it('DB chặn nonce trùng lặp ở tầng bảng (UNIQUE nonce, 23505), kể cả khi ứng dụng bỏ qua kiểm tra', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      const nonce = issueNonce(KEY, requestId, digest, owner.id);
      expect((await decide(tx, w, requestId, digest, owner, { nonce })).kind).toBe('ok');
      // Actor khác trên cùng request, dùng lại đúng nonce: chỉ UNIQUE(nonce) còn chặn.
      const other = uid();
      await expect(
        tx`insert into approval_decisions (id, project_id, approval_request_id, actor_id, actor_role, decision, subject_digest, nonce, reason)
           values (${uid()}, ${w.projectId}, ${requestId}, ${other}, 'owner', 'approved', ${digest}, ${nonce}, 'probe')`,
      ).rejects.toMatchObject({ code: '23505' });
    });
  });
});

describe('approval: hết hạn, subject đổi, cross-project', () => {
  it('quá hạn: 410', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w, { expiresAt: new Date(Date.now() + 1000) });
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      const later = new Date(Date.now() + 2 * DAY);
      expect(await decide(tx, w, requestId, digest, owner, { now: later })).toEqual({
        kind: 'gone',
        reason: 'expired',
      });
    });
  });

  it('request của project khác: 404', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      expect(await decide(tx, { ...w, projectId: uid() }, requestId, digest, owner)).toEqual({ kind: 'not_found' });
    });
  });
});

describe('T21: sửa revision làm vô hiệu approval cũ', () => {
  it('sau khi đổi revision và vô hiệu hóa: claim không dùng approval cũ, quyết định mới bị 422', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      expect((await decide(tx, w, requestId, digest, owner)).kind).toBe('ok');
      expect((await claimNext(tx, params(w))).kind).toBe('claimed');

      // Revision 2 với input mới, rồi vô hiệu hóa mọi approval của subject cũ.
      const newDigest = randomBytes(32).toString('hex');
      const newInput = uid();
      await tx`insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
               values (${w.projectId}, ${w.taskId}, 2, 1, ${tx.json({ goal: 'g2', scope_paths: [], protected_paths: [], acceptance_criteria: [] })}, ${randomBytes(32).toString('hex')}, ${uid()})`;
      await tx`insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
               values (${newInput}, ${w.projectId}, ${w.taskId}, 2, ${await repoOf(tx, w)}, ${'d'.repeat(40)}, ${tx.json([])}, ${newDigest})`;
      await tx`update tasks set current_revision = 2, current_input_id = ${newInput} where project_id = ${w.projectId} and id = ${w.taskId}`;
      const n = await invalidateApprovalsForTask(tx, {
        projectId: w.projectId,
        taskId: w.taskId,
        reason: 'revision_changed',
        newSubjectDigest: newDigest,
        now: w.now,
      });
      expect(n).toBe(1);
      // Idempotent: gọi lại không ghi thêm.
      expect(
        await invalidateApprovalsForTask(tx, {
          projectId: w.projectId,
          taskId: w.taskId,
          reason: 'revision_changed',
          newSubjectDigest: newDigest,
          now: w.now,
        }),
      ).toBe(0);

      // Task mới ở revision 2 không có approval hợp lệ: claim trả none sau khi task quay về ready.
      await tx`update tasks set status = 'ready' where project_id = ${w.projectId} and id = ${w.taskId}`;
      expect((await claimNext(tx, params(w, { idempotencyKey: uid() }))).kind).toBe('none');

      // Quyết định mới cho request cũ: subject đã đổi, từ chối (422).
      expect(await decide(tx, w, requestId, digest, owner)).toEqual({
        kind: 'unprocessable',
        reason: 'subject_changed',
      });
    });
  });
});

describe('T22: high-risk cần execution_authorization đúng digest', () => {
  it('không có approval: không claim; có quyết định owner đúng digest: claim được', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      expect((await claimNext(tx, params(w))).kind).toBe('none');

      const { requestId, digest } = await requestAuth(tx, w);
      expect((await claimNext(tx, params(w, { idempotencyKey: uid() }))).kind).toBe('none');

      const owner = { id: uid(), role: 'owner' as const };
      await grantOwner(tx, w, owner.id);
      expect((await decide(tx, w, requestId, digest, owner)).kind).toBe('ok');
      expect((await claimNext(tx, params(w, { idempotencyKey: uid() }))).kind).toBe('claimed');
    });
  });

  it('Boss quyết định thay không tạo approval hợp lệ: vẫn không claim (T22, T42)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx, { risk: 'high' });
      const { requestId, digest } = await requestAuth(tx, w);
      const boss = { id: uid(), role: 'boss' as const };
      expect(await decide(tx, w, requestId, digest, boss)).toEqual({ kind: 'forbidden', reason: 'role' });
      expect((await claimNext(tx, params(w))).kind).toBe('none');
    });
  });
});

async function repoOf(tx: Tx, w: World): Promise<string> {
  const [r] = await tx<
    { repository_id: string }[]
  >`select repository_id from tasks where project_id = ${w.projectId} and id = ${w.taskId}`;
  if (!r) throw new Error('thiếu task');
  return r.repository_id;
}
