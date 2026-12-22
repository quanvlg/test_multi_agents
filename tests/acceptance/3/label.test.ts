import { expect, test } from 'vitest';
import { taskStatusLabel } from '../../../packages/domain/src/task-label.js';

test('AC1: nhãn của done', () => {
  expect(taskStatusLabel('done')).toBe('hoàn tất');
});

test('AC2: nhãn của cancelled', () => {
  expect(taskStatusLabel('cancelled')).toBe('đã huỷ');
});
