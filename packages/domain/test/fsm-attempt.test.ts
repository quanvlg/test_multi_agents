import { describe, expect, it } from 'vitest';
import {
  ATTEMPT_STATES,
  TERMINAL_ATTEMPT_STATES,
  assertAttemptTransition,
  canAttemptTransition,
  InvalidAttemptTransitionError,
  type AttemptState,
} from '@mac/domain';

describe('FSM attempt (§5.2)', () => {
  it('chuỗi chính: claimed → starting → running → succeeded', () => {
    expect(canAttemptTransition('claimed', 'starting')).toBe(true);
    expect(canAttemptTransition('starting', 'running')).toBe(true);
    expect(canAttemptTransition('running', 'succeeded')).toBe(true);
  });

  it('trạng thái kết thúc không đi tiếp được', () => {
    for (const s of TERMINAL_ATTEMPT_STATES as AttemptState[]) {
      for (const to of ATTEMPT_STATES) {
        expect(canAttemptTransition(s, to), `${s} → ${to}`).toBe(false);
      }
    }
  });

  it('không nhảy cóc: claimed không đi thẳng tới running hay succeeded', () => {
    expect(canAttemptTransition('claimed', 'running')).toBe(false);
    expect(canAttemptTransition('claimed', 'succeeded')).toBe(false);
  });

  it('assert ném lỗi có kiểu khi chuyển sai', () => {
    expect(() => {
      assertAttemptTransition('succeeded', 'running');
    }).toThrow(InvalidAttemptTransitionError);
  });
});
