import { afterAll, describe, expect, it } from 'vitest';
import { claimNext, type Tx } from '../src/claim.js';
import { advanceAttempt, handoff, type Fence } from '../src/lifecycle.js';
import { h64, hex, inTx, params, sql, uid, world, type World } from './fixtures.js';

/**
 * Ngân sách ngày (D16, đã chốt): trần 2 USD/ngày, cộng dồn qua mọi attempt.
 * Mỗi attempt giữ chỗ 0,25 USD khi claim; khi quyết toán, phần giữ chỗ được trả và chi tiêu thực tế được cộng.
 */

afterAll(async () => {
  await sql.end();
});

const DAILY_CAP_MICROS = 2_000_000; // 2 USD
const ATTEMPT_CAP_MICROS = 250_000; // 0,25 USD

async function codeOf(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

/** Đặt trần ngày 2 USD cho cửa sổ của project. */
async function setDailyCap(tx: Tx, w: World): Promise<void> {
  await tx`update project_budgets set max_cost_micros = ${DAILY_CAP_MICROS} where project_id = ${w.projectId}`;
}

/** Thêm một task sẵn sàng thứ hai vào cùng project (cùng ngân sách). */
async function addReadyTask(tx: Tx, w: World): Promise<string> {
  const taskId = uid();
  const inputId = uid();
  await tx`insert into tasks (id, project_id, repository_id, status, risk_level, model_profile_id, priority, ready_at,
                              attempt_count, max_attempts, current_revision, current_input_id)
           values (${taskId}, ${w.projectId}, ${w.repoId}, 'ready', 'low', 'profile-a', 0, ${w.now}, 0, 3, 1, ${inputId})`;
  await tx`insert into task_revisions (project_id, task_id, revision, policy_version, specification, plan_digest, created_by)
           values (${w.projectId}, ${taskId}, 1, 1, ${tx.json({ goal: 'g', scope_paths: [], protected_paths: [], acceptance_criteria: [] })}, ${h64()}, ${uid()})`;
  await tx`insert into execution_inputs (id, project_id, task_id, revision, repository_id, base_commit, dependency_snapshot, input_digest)
           values (${inputId}, ${w.projectId}, ${taskId}, 1, ${w.repoId}, ${hex(40)}, ${tx.json([])}, ${h64()})`;
  return taskId;
}

/** Claim, ưu tiên task cần claim bằng priority cao; không làm thay đổi các task khác. */
async function claimTask(tx: Tx, w: World, taskId: string) {
  await tx`update tasks set priority = 100 where project_id = ${w.projectId} and id = ${taskId}`;
  return claimNext(tx, params(w));
}

async function runAndHandoff(tx: Tx, w: World, taskId: string, usedCostMicros: number): Promise<Fence> {
  const r = await claimTask(tx, w, taskId);
  if (r.kind !== 'claimed') throw new Error(`claim: ${r.kind}`);
  const f: Fence = {
    projectId: r.projectId,
    taskId: r.taskId,
    attemptId: r.attemptId,
    workerId: w.workerId,
    generation: r.generation,
    controlEpoch: w.epoch,
  };
  for (const to of ['starting', 'running'] as const) {
    const a = await advanceAttempt(tx, f, to, w.now);
    if (a.kind !== 'ok') throw new Error(`advance: ${a.kind}`);
  }
  const h = await handoff(
    tx,
    f,
    {
      headCommit: 'a'.repeat(40),
      baseCommit: 'b'.repeat(40),
      manifestKey: 'm',
      evidenceDigest: 'c'.repeat(64),
      usedTokens: 10,
      usedCostMicros,
    },
    w.now,
  );
  if (h.kind !== 'ok') throw new Error(`handoff: ${h.kind}`);
  return f;
}

/** Đặt chi tiêu đã quyết toán (mô phỏng các attempt trước đó trong ngày) mà không làm project bị tạm dừng. */
async function setSpent(tx: Tx, w: World, costMicros: number): Promise<void> {
  await tx`update project_budgets set spent_cost_micros = ${costMicros} where project_id = ${w.projectId}`;
}

async function budgetRow(tx: Tx, projectId: string) {
  const [b] = await tx<{ reserved_cost_micros: string; spent_cost_micros: string }[]>`
    select reserved_cost_micros, spent_cost_micros from project_budgets where project_id = ${projectId}`;
  return { reserved: Number(b?.reserved_cost_micros), spent: Number(b?.spent_cost_micros) };
}

describe('ngân sách ngày 2 USD cộng dồn qua attempt', () => {
  it('quyết toán cộng chi tiêu thực tế và trả phần giữ chỗ', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      await runAndHandoff(tx, w, w.taskId, 400_000);
      expect(await budgetRow(tx, w.projectId)).toEqual({ reserved: 0, spent: 400_000 });
    });
  });

  it('chi tiêu đã cộng dồn chặn claim khi cộng thêm giữ chỗ vượt 2 USD', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      const second = await addReadyTask(tx, w);
      // Attempt đầu tiêu 1,9 USD. Còn 0,1 USD, không đủ giữ chỗ 0,25 USD cho attempt tiếp theo.
      await setSpent(tx, w, 1_900_000);
      expect(await budgetRow(tx, w.projectId)).toEqual({ reserved: 0, spent: 1_900_000 });
      // Task thứ hai vẫn sẵn sàng: nếu không claim được, đó là do ngân sách chứ không phải do task.
      const [t2] = await tx<{ status: string }[]>`select status from tasks where id = ${second}`;
      expect(t2?.status).toBe('ready');
      const r = await claimTask(tx, w, second);
      expect(r.kind).toBe('none');
    });
  });

  it('còn đủ hạn mức thì claim được (đối chứng dương)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      const second = await addReadyTask(tx, w);
      await setSpent(tx, w, 1_000_000);
      const r = await claimTask(tx, w, second);
      expect(r.kind).toBe('claimed');
      expect(await budgetRow(tx, w.projectId)).toEqual({ reserved: ATTEMPT_CAP_MICROS, spent: 1_000_000 });
    });
  });

  it('DB chặn reserved + spent vượt trần của cửa sổ (23514)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      const code = await codeOf(
        tx`update project_budgets set spent_cost_micros = ${DAILY_CAP_MICROS + 1} where project_id = ${w.projectId}`,
      );
      expect(code).toBe('23514');
    });
  });
});

describe('vượt ngân sách attempt và trần token theo vai trò', () => {
  it('usage vượt phần giữ chỗ của attempt: project bị tạm dừng, có audit, task kế tiếp không được claim', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      const second = await addReadyTask(tx, w);
      await runAndHandoff(tx, w, w.taskId, 300_000); // vượt 250_000 của attempt
      const [p] = await tx<{ status: string }[]>`select status from projects where id = ${w.projectId}`;
      expect(p?.status).toBe('paused');
      const [audit] = await tx<{ n: string }[]>`
        select count(*)::text as n from audit_logs where project_id = ${w.projectId} and action = 'budget_overrun'`;
      expect(audit?.n).toBe('1');
      expect((await claimTask(tx, w, second)).kind).toBe('none');
    });
  });

  it('quyết toán vượt phần còn lại của cửa sổ: không lỗi ràng buộc DB, chi tiêu bị giới hạn ở trần', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await setDailyCap(tx, w);
      await runAndHandoff(tx, w, w.taskId, 2_500_000);
      expect(await budgetRow(tx, w.projectId)).toEqual({ reserved: 0, spent: DAILY_CAP_MICROS });
    });
  });

  it('trần token giữ chỗ lấy theo vai trò của task (reviewer = 12 000)', async () => {
    await inTx(async (tx) => {
      const w = await world(tx);
      await tx`update tasks set agent_role = 'reviewer' where id = ${w.taskId}`;
      const r = await claimTask(tx, w, w.taskId);
      expect(r.kind).toBe('claimed');
      const [br] = await tx<
        { max_tokens: string }[]
      >`select max_tokens from budget_reservations where project_id = ${w.projectId}`;
      expect(Number(br?.max_tokens)).toBe(12_000);
      const [b] = await tx<
        { reserved_tokens: string }[]
      >`select reserved_tokens from project_budgets where project_id = ${w.projectId}`;
      expect(Number(b?.reserved_tokens)).toBe(12_000);
    });
  });
});
