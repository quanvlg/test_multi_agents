/**
 * FSM attempt, theo §5.2 của spec v2.10.
 * ASSUMPTION (chưa có trong spec): claimed và starting có thể chuyển sang expired khi quá hạn
 * (§5.2 "Start deadline": Worker phải gửi /start trong 60 giây). Cần Owner xác nhận.
 */
export const ATTEMPT_STATES = ['claimed', 'starting', 'running', 'succeeded', 'failed', 'revoked', 'expired'] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];

export const TERMINAL_ATTEMPT_STATES: readonly AttemptState[] = ['succeeded', 'failed', 'revoked', 'expired'];

const ALLOWED: Readonly<Record<AttemptState, readonly AttemptState[]>> = {
  claimed: ['starting', 'revoked', 'expired'],
  starting: ['running', 'revoked', 'expired'],
  running: ['succeeded', 'failed', 'revoked', 'expired'],
  succeeded: [],
  failed: [],
  revoked: [],
  expired: [],
};

export function canAttemptTransition(from: AttemptState, to: AttemptState): boolean {
  return ALLOWED[from].includes(to);
}

export class InvalidAttemptTransitionError extends Error {
  constructor(
    readonly from: AttemptState,
    readonly to: AttemptState,
  ) {
    super(`chuyển trạng thái attempt không hợp lệ: ${from} → ${to}`);
    this.name = 'InvalidAttemptTransitionError';
  }
}

export function assertAttemptTransition(from: AttemptState, to: AttemptState): void {
  if (!canAttemptTransition(from, to)) throw new InvalidAttemptTransitionError(from, to);
}
