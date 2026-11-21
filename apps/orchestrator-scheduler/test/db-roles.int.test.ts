import { afterAll, describe, expect, it } from 'vitest';
import { claimNext, type Tx } from '../src/claim.js';
import { advanceAttempt } from '../src/lifecycle.js';
import { handoffIdempotent } from '../src/operations.js';
import { h64, inTx, params, sql, uid, world, type World } from './fixtures.js';

/**
 * Quyền vai trò DB (migration 20261121020000, spec §6.4 S2-1).
 * Kiểm bằng cách chuyển sang vai trò runtime trong transaction (SET LOCAL ROLE) rồi thử thao tác.
 * Kết nối gốc là superuser nên không kiểm được quyền nếu không chuyển vai trò.
 */

afterAll(async () => {
  await sql.end();
});

async function codeOf(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

const DENIED = '42501'; // insufficient_privilege

describe('app_rw: runtime của control plane', () => {
  it('không DELETE được bảng trạng thái (tasks)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`set local role app_rw`;
      expect(await codeOf(tx`delete from tasks where id = ${w.taskId}`)).toBe(DENIED);
    });
  });

  it('không UPDATE được bảng append-only (domain_events)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const r = await claimNext(tx, params(w));
      expect(r.kind).toBe('claimed');
      await tx`set local role app_rw`;
      expect(await codeOf(tx`update domain_events set type = 'x' where task_id = ${w.taskId}`)).toBe(DENIED);
    });
  });

  it('không TRUNCATE, không ALTER, không CREATE', async () => {
    await inTx(async (tx) => {
      await tx`set local role app_rw`;
      expect(await codeOf(tx`truncate tasks`)).toBe(DENIED);
    });
    await inTx(async (tx) => {
      await tx`set local role app_rw`;
      expect(await codeOf(tx`alter table tasks add column zz integer`)).toBe(DENIED);
    });
    await inTx(async (tx) => {
      await tx`set local role app_rw`;
      expect(await codeOf(tx`create table zz_probe (id integer)`)).toBe(DENIED);
    });
  });

  it('được UPDATE bảng trạng thái (tasks) và được INSERT bảng append-only (dương)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`set local role app_rw`;
      await expect(tx`update tasks set priority = priority where id = ${w.taskId}`.then(() => true)).resolves.toBe(
        true,
      );
      await expect(
        tx`insert into audit_logs (id, actor_id, actor_role, action, resource_type, resource_id, correlation_id, details)
           values (${uid()}, ${uid()}, 'owner', 'probe', 'task', 'x', 'c', ${tx.json({})})`.then(() => true),
      ).resolves.toBe(true);
    });
  });

  it('không đọc được schema_migrations', async () => {
    await inTx(async (tx) => {
      await tx`set local role app_rw`;
      expect(await codeOf(tx`select 1 from schema_migrations limit 1`)).toBe(DENIED);
    });
  });
});

describe('retention_job: chỉ xóa outbox đã giao và artifact không giữ pháp lý', () => {
  it('không xóa được bảng khác (tasks)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`set local role retention_job`;
      expect(await codeOf(tx`delete from tasks where id = ${w.taskId}`)).toBe(DENIED);
    });
  });

  it('artifact có legal_hold không bị xóa (RLS lọc dòng, không báo lỗi)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const f = await claimedRunningFence(tx, w);
      const hr = await handoffIdempotent(
        tx,
        { actorId: uid(), idempotencyKey: uid(), requestHash: h64() },
        f,
        HANDOFF,
        w.now,
      );
      if (hr.kind !== 'executed' || !hr.body.handoffId) throw new Error('handoff thất bại');
      const handoffId = hr.body.handoffId;
      const old = new Date('2020-01-01T00:00:00Z');
      await tx`insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status, legal_hold, created_at)
               values (${uid()}, ${w.projectId}, ${w.taskId}, ${handoffId}, ${'k-held-' + uid()}, 'v1', ${h64()}, 1, 'text/plain', 'finalized', true, ${old})`;
      await tx`insert into artifacts (id, project_id, task_id, handoff_id, storage_key, object_version, sha256, size_bytes, media_type, status, legal_hold, created_at)
               values (${uid()}, ${w.projectId}, ${w.taskId}, ${handoffId}, ${'k-free-' + uid()}, 'v1', ${h64()}, 1, 'text/plain', 'finalized', false, ${old})`;

      await tx`set local role retention_job`;
      const deleted = await tx<{ id: string }[]>`delete from artifacts where handoff_id = ${handoffId} returning id`;
      expect(deleted).toHaveLength(1);
      await tx`reset role`;
      const [left] = await tx<
        { n: string }[]
      >`select count(*)::text as n from artifacts where handoff_id = ${handoffId} and legal_hold`;
      expect(left?.n).toBe('1');
    });
  });

  it('chỉ xóa outbox đã delivered; outbox đang pending không bị xóa', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const r = await claimNext(tx, params(w));
      expect(r.kind).toBe('claimed');
      // Sự kiện claim vừa sinh có outbox ở trạng thái pending.
      await tx`set local role retention_job`;
      const gone = await tx<
        { event_id: string }[]
      >`delete from outbox_events where delivery_state = 'pending' returning event_id`;
      expect(gone).toHaveLength(0);
    });
  });
});

describe('migrator: sở hữu bảng, không phải vai trò runtime', () => {
  it('mọi bảng public thuộc migrator', async () => {
    const rows = await sql<{ tablename: string; tableowner: string }[]>`
      select tablename, tableowner from pg_tables where schemaname = 'public' and tableowner <> 'migrator'`;
    expect(rows).toEqual([]);
  });
});

// Các helper cục bộ cho kịch bản handoff.
const HANDOFF = {
  headCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
  manifestKey: 'manifests/roles',
  evidenceDigest: 'c'.repeat(64),
  usedTokens: 1,
  usedCostMicros: 1,
};

async function claimedRunningFence(tx: Tx, w: World) {
  const r = await claimNext(tx, params(w));
  if (r.kind !== 'claimed') throw new Error(`claim: ${r.kind}`);
  const f = {
    projectId: r.projectId,
    taskId: r.taskId,
    attemptId: r.attemptId,
    workerId: w.workerId,
    generation: r.generation,
    controlEpoch: w.epoch,
  };
  await advanceAttempt(tx, f, 'starting', w.now);
  await advanceAttempt(tx, f, 'running', w.now);
  return f;
}
