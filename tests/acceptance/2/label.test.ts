import { expect, test } from 'vitest';

const load = async (path: string): Promise<Record<string, unknown>> => {
  try {
    return (await import(path)) as Record<string, unknown>;
  } catch {
    return {};
  }
};

test('AC1: nhãn của done', async () => {
  const m = await load('../../../packages/domain/src/task-label.ts');
  expect(m['taskStatusLabel'], 'chưa có taskStatusLabel').toBeTypeOf('function');
  const label = m['taskStatusLabel'] as (status: string) => string;
  expect(label('done')).toBe('hoàn tất');
});

test('AC2: nhãn của cancelled', async () => {
  const m = await load('../../../packages/domain/src/task-label.ts');
  expect(m['taskStatusLabel'], 'chưa có taskStatusLabel').toBeTypeOf('function');
  const label = m['taskStatusLabel'] as (status: string) => string;
  expect(label('cancelled')).toBe('đã huỷ');
});
