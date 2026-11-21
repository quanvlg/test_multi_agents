import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerHealth } from '@mac/platform';

async function build(opts: Parameters<typeof registerHealth>[1]) {
  const app = Fastify();
  registerHealth(app, opts);
  await app.ready();
  return app;
}

describe('health endpoints (OPS-04, OPS-05)', () => {
  it('/healthz trả 200 dù dependency lỗi (liveness không kiểm tra DB)', async () => {
    const app = await build({
      isReady: () => true,
      checks: [{ name: 'database', check: () => Promise.reject(new Error('down')) }],
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('/readyz trả 503 khi dependency lỗi, và không lộ chi tiết lỗi', async () => {
    const app = await build({
      isReady: () => true,
      checks: [{ name: 'database', check: () => Promise.reject(new Error('password=hunter2 refused')) }],
    });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('"database"');
    expect(res.body).not.toContain('hunter2');
    await app.close();
  });

  it('/readyz trả 503 khi isReady() = false, dù check pass (scheduler chưa reconcile)', async () => {
    const app = await build({ isReady: () => false, checks: [{ name: 'database', check: () => Promise.resolve() }] });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    await app.close();
  });

  it('/readyz trả 200 khi mọi check pass và isReady() = true', async () => {
    const app = await build({ isReady: () => true, checks: [{ name: 'database', check: () => Promise.resolve() }] });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
