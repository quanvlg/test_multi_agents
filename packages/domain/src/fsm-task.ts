import type { TaskStatus } from './task-status.js';

/**
 * FSM task, theo bảng §5.1 của spec v2.10. Mỗi cạnh có lệnh (command) gây ra chuyển đổi.
 * Hàm thuần: không I/O, không đọc DB. Guard về dữ liệu (ví dụ next_retry_at) do DB và claim kiểm.
 */
export interface TaskTransition {
  from: TaskStatus;
  to: TaskStatus;
  command: string;
}

const T = (from: TaskStatus | TaskStatus[], to: TaskStatus, command: string): TaskTransition[] =>
  (Array.isArray(from) ? from : [from]).map((f) => ({ from: f, to, command }));

export const TASK_TRANSITIONS: readonly TaskTransition[] = [
  ...T('draft', 'ready', 'submit'),
  ...T('ready', 'executing', 'claim'),
  ...T('executing', 'handoff_pending', 'handoff'),
  ...T('handoff_pending', 'in_review', 'validate_evidence'),
  ...T('handoff_pending', 'blocked', 'reject_evidence'),
  ...T('executing', 'retry_wait', 'fail_transient'),
  ...T('executing', 'retry_wait', 'lease_expired'),
  ...T('executing', 'blocked', 'fail_fatal'),
  ...T('retry_wait', 'ready', 'retry_due'),
  ...T('in_review', 'changes_requested', 'request_changes'),
  ...T('changes_requested', 'ready', 'submit_revision'),
  ...T('in_review', 'approved', 'accept_result'),
  ...T('approved', 'integration_queued', 'queue_integration'),
  ...T('approved', 'done', 'complete_noncode'),
  ...T('integration_queued', 'integrating', 'prepare_pr'),
  ...T('integrating', 'done', 'verify_merge'),
  ...T('integrating', 'blocked', 'integration_failure'),
  ...T('blocked', 'ready', 'resolve_execution'),
  ...T('blocked', 'in_review', 'resolve_evidence'),
  ...T('blocked', 'integration_queued', 'resolve_integration'),
  ...T(['approved', 'integration_queued', 'integrating'], 'in_review', 'invalidate_subject'),
  ...T(
    ['ready', 'retry_wait', 'blocked', 'in_review', 'changes_requested', 'approved', 'integration_queued'],
    'cancelled',
    'cancel',
  ),
  ...T(['executing', 'handoff_pending', 'integrating'], 'cancel_requested', 'cancel'),
  ...T('cancel_requested', 'cancelled', 'confirm_cancel'),
  ...T('cancel_requested', 'done', 'reconcile_merge'),
];

export class InvalidTaskTransitionError extends Error {
  constructor(
    readonly from: TaskStatus,
    readonly command: string,
  ) {
    super(`chuyển trạng thái task không hợp lệ: ${from} + ${command}`);
    this.name = 'InvalidTaskTransitionError';
  }
}

/** Trả trạng thái đích khi áp dụng lệnh, hoặc ném lỗi nếu cạnh không có trong FSM. */
export function nextTaskStatus(from: TaskStatus, command: string): TaskStatus {
  const hit = TASK_TRANSITIONS.find((t) => t.from === from && t.command === command);
  if (!hit) throw new InvalidTaskTransitionError(from, command);
  return hit.to;
}

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS.some((t) => t.from === from && t.to === to);
}
