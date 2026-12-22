import { describe, expect, it } from 'vitest';
import { TASK_STATUSES, TERMINAL_TASK_STATUSES, isTerminal } from '@mac/domain';

describe('task status (spec §5.1)', () => {
  it('có đúng 14 trạng thái và không trùng', () => {
    expect(TASK_STATUSES).toHaveLength(14);
    expect(new Set(TASK_STATUSES).size).toBe(14);
  });

  it('chỉ done và cancelled là terminal', () => {
    expect([...TERMINAL_TASK_STATUSES].sort()).toEqual(['cancelled', 'done']);
    expect(TASK_STATUSES.filter(isTerminal).sort()).toEqual(['cancelled', 'done']);
  });
});

test('PR thử: đếm trạng thái kết thúc', async () => {
  const { terminalCount } = await import('../src/task-status.js');
  expect(terminalCount()).toBe(2);
});
