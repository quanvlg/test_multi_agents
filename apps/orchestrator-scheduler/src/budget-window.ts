import type { Tx } from './claim.js';

/**
 * Mở cửa sổ ngân sách ngày cho project (UTC). Idempotent: gọi lại trong cùng ngày không đổi gì.
 * Trần token ngày không đặt thì dùng giá trị "không giới hạn thực tế" (1e15, vừa trong bigint).
 * Trần USD ngày lấy từ cấu hình (mặc định 2 USD).
 */
export const UNLIMITED_TOKENS = 1_000_000_000_000_000;
const DAY_MS = 86_400_000;

export interface DailyBudgetConfig {
  dailyCostCapUsd: number;
  dailyTokenCap?: number | undefined;
}

export function utcDayStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
}

export async function openBudgetWindow(tx: Tx, projectId: string, now: Date, cfg: DailyBudgetConfig): Promise<Date> {
  const start = utcDayStart(now);
  const end = new Date(start.getTime() + DAY_MS);
  const maxCostMicros = Math.round(cfg.dailyCostCapUsd * 1_000_000);
  await tx`
    insert into project_budgets (project_id, window_start, window_end, max_tokens, max_cost_micros)
    values (${projectId}, ${start}, ${end}, ${cfg.dailyTokenCap ?? UNLIMITED_TOKENS}, ${maxCostMicros})
    on conflict do nothing`;
  return start;
}
