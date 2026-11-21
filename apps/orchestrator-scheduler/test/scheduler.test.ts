import { describe, expect, it } from 'vitest';
import { Scheduler } from '../src/scheduler.js';

describe('scheduler readiness (spec §10.1)', () => {
  it('chưa sẵn sàng trong lúc reconcile, sẵn sàng sau khi xong', async () => {
    const s = new Scheduler();
    let during: boolean | undefined;
    await s.start(() => {
      during = s.isReady();
      return Promise.resolve();
    });
    expect(during).toBe(false);
    expect(s.isReady()).toBe(true);
  });

  it('reconcile lỗi thì không bao giờ sẵn sàng', async () => {
    const s = new Scheduler();
    await expect(s.start(() => Promise.reject(new Error('lease mismatch')))).rejects.toThrow('lease mismatch');
    expect(s.isReady()).toBe(false);
  });
});
