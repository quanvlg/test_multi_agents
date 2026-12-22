/** 14 trạng thái task, khớp `tasks.status` trong DDL §6.4 và FSM §5.1. */
export const TASK_STATUSES = [
  'draft',
  'ready',
  'executing',
  'handoff_pending',
  'in_review',
  'changes_requested',
  'approved',
  'integration_queued',
  'integrating',
  'retry_wait',
  'blocked',
  'cancel_requested',
  'cancelled',
  'done',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** `done` và `cancelled` là trạng thái kết thúc, không reopen (spec §5.1, quy tắc chung 3). */
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['done', 'cancelled'];

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

/** PR thử AC-01: số trạng thái kết thúc. */
export function terminalCount(): number {
  return TERMINAL_TASK_STATUSES.length;
}
