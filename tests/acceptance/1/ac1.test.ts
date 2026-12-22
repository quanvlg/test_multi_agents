import { expect, test } from 'vitest';
import { isTerminal } from '../../../packages/domain/src/task-status.js';

test('AC1: done là trạng thái kết thúc', () => {
  expect(isTerminal('done')).toBe(true);
});
