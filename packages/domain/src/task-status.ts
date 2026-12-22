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

/** PR thử AC-01: code mới không có test. */
export function describeStatus(status: TaskStatus): string {
  if (status === 'done') {
    return 'hoàn tất';
  }
  if (status === 'cancelled') {
    return 'đã huỷ';
  }
  if (status === 'blocked') {
    return 'bị chặn';
  }
  return 'đang xử lý';
}
