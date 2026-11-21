import { describe, expect, it } from 'vitest';
import type { DatabaseProbe } from '@mac/platform';
import { Scheduler } from '../src/scheduler.js';
import { buildSchedulerHttp } from '../src/server.js';

const okProbe: DatabaseProbe = { ping: () => Promise.resolve(), serverVersionNum: () => Promise.resolve(170012) };

describe('scheduler health', () => {
  it('readyz 503 trước khi reconcile xong, 200 sau đó', async () => {
    const scheduler = new Scheduler();
    const app = buildSchedulerHttp({ probe: okProbe, scheduler });
    expect((await app.inject('/readyz')).statusCode).toBe(503);
    await scheduler.start(() => Promise.resolve());
    expect((await app.inject('/readyz')).statusCode).toBe(200);
    await app.close();
  });
});
