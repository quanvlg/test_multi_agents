import { describe, expect, it } from 'vitest';
import {
  TASK_STATUSES,
  TASK_TRANSITIONS,
  TERMINAL_TASK_STATUSES,
  canTransition,
  InvalidTaskTransitionError,
  nextTaskStatus,
  type TaskStatus,
} from '@mac/domain';

const allowedPairs = new Set(TASK_TRANSITIONS.map((t) => `${t.from}>${t.to}`));

describe('FSM task (§5.1, T38)', () => {
  it('mọi cặp (từ, đến) ngoài bảng đều bị từ chối', () => {
    let rejected = 0;
    for (const from of TASK_STATUSES) {
      for (const to of TASK_STATUSES) {
        const expected = allowedPairs.has(`${from}>${to}`);
        expect(canTransition(from, to), `${from} → ${to}`).toBe(expected);
        if (!expected) rejected++;
      }
    }
    // 14 × 14 = 196 cặp; số cặp được phép theo bảng là số cạnh duy nhất.
    expect(rejected).toBe(TASK_STATUSES.length * TASK_STATUSES.length - allowedPairs.size);
  });

  it('mọi cạnh trong bảng đi được bằng đúng lệnh của nó', () => {
    for (const t of TASK_TRANSITIONS) {
      expect(nextTaskStatus(t.from, t.command), `${t.from} + ${t.command}`).toBe(t.to);
    }
  });

  it('lệnh sai cho trạng thái hiện tại bị từ chối với lỗi có kiểu', () => {
    expect(() => nextTaskStatus('draft', 'claim')).toThrow(InvalidTaskTransitionError);
    expect(() => nextTaskStatus('ready', 'verify_merge')).toThrow(InvalidTaskTransitionError);
  });

  it('done và cancelled là kết thúc: không có cạnh đi ra (spec §5.1, quy tắc 3)', () => {
    for (const s of TERMINAL_TASK_STATUSES as TaskStatus[]) {
      expect(TASK_TRANSITIONS.filter((t) => t.from === s)).toEqual([]);
    }
  });

  it('không có trạng thái nào thiếu cạnh vào, trừ draft', () => {
    for (const s of TASK_STATUSES) {
      if (s === 'draft') continue;
      expect(
        TASK_TRANSITIONS.some((t) => t.to === s),
        `không có cạnh vào ${s}`,
      ).toBe(true);
    }
  });
});
