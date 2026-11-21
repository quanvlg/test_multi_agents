import { afterAll, describe, expect, it } from 'vitest';
import { claimNext } from '../src/claim.js';
import { openBudgetWindow, UNLIMITED_TOKENS, utcDayStart } from '../src/budget-window.js';
import { resumeProject } from '../src/project-admin.js';
import { inTx, params, sql, uid, world } from './fixtures.js';

afterAll(async () => {
  await sql.end();
});

describe('cửa sổ ngân sách ngày', () => {
  it('mở cửa sổ theo UTC, idempotent, trần USD từ cấu hình, trần token mặc định không giới hạn', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const now = new Date();
      const start = await openBudgetWindow(tx, w.projectId, now, { dailyCostCapUsd: 2 });
      expect(start.getTime()).toBe(utcDayStart(now).getTime());
      await openBudgetWindow(tx, w.projectId, now, { dailyCostCapUsd: 2 });
      const [r] = await tx<{ n: string; max_cost_micros: string; max_tokens: string }[]>`
        select count(*)::text as n, max(max_cost_micros)::text as max_cost_micros, max(max_tokens)::text as max_tokens
        from project_budgets where project_id = ${w.projectId} and window_start = ${start}`;
      expect(r?.n).toBe('1');
      expect(Number(r?.max_cost_micros)).toBe(2_000_000);
      expect(Number(r?.max_tokens)).toBe(UNLIMITED_TOKENS);
    });
  });

  it('trần token ngày khi đặt trong cấu hình được áp dụng', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const start = await openBudgetWindow(tx, w.projectId, new Date(), { dailyCostCapUsd: 2, dailyTokenCap: 5000 });
      const [r] = await tx<
        { max_tokens: string }[]
      >`select max_tokens from project_budgets where project_id = ${w.projectId} and window_start = ${start}`;
      expect(Number(r?.max_tokens)).toBe(5000);
    });
  });
});

describe('mở lại project sau khi vượt ngân sách (quyết định Owner)', () => {
  it('chỉ Owner mở được; Boss và người ngoài không mở được; sau khi mở project claim được', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      const owner = uid();
      const boss = uid();
      const outsider = uid();
      await tx`insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by) values
        (${w.projectId}, ${owner}, 'owner', 'approve_risk', ${uid()}),
        (${w.projectId}, ${boss}, 'boss', 'review', ${uid()})`;
      await tx`update projects set status = 'paused' where id = ${w.projectId}`;

      expect(await resumeProject(tx, w.projectId, boss, 'thử', w.now)).toEqual({ kind: 'forbidden' });
      expect(await resumeProject(tx, w.projectId, outsider, 'thử', w.now)).toEqual({ kind: 'not_found' });
      const [still] = await tx<{ status: string }[]>`select status from projects where id = ${w.projectId}`;
      expect(still?.status).toBe('paused');

      expect(await resumeProject(tx, w.projectId, owner, 'đã xem xét, usage hợp lệ', w.now)).toEqual({
        kind: 'resumed',
      });
      const [audit] = await tx<
        { n: string }[]
      >`select count(*)::text as n from audit_logs where project_id = ${w.projectId} and action = 'project_resumed'`;
      expect(audit?.n).toBe('1');
      expect((await claimNext(tx, params(w))).kind).toBe('claimed');
    });
  });

  it('không mở lại project đang active, và bắt buộc có lý do', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`insert into project_memberships (project_id, actor_id, actor_type, permission, granted_by)
               values (${w.projectId}, ${uid()}, 'owner', 'approve_risk', ${uid()})`;
      const [m] = await tx<
        { actor_id: string }[]
      >`select actor_id from project_memberships where project_id = ${w.projectId}`;
      expect(await resumeProject(tx, w.projectId, m?.actor_id ?? '', 'x', w.now)).toEqual({
        kind: 'not_paused',
        status: 'active',
      });
      await tx`update projects set status = 'paused' where id = ${w.projectId}`;
      await expect(resumeProject(tx, w.projectId, m?.actor_id ?? '', '  ', w.now)).rejects.toThrow('cần lý do');
    });
  });
});
