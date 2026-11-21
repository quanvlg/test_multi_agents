import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, type DatabaseProbe } from '@mac/platform';
import { buildApi } from '../src/server.js';

const quietLogger = () =>
  createLogger({
    service: 'api-test',
    version: 'test',
    level: 'silent',
    destination: new Writable({
      write: (_c, _e, cb) => {
        cb();
      },
    }),
  });

const okProbe: DatabaseProbe = { ping: () => Promise.resolve(), serverVersionNum: () => Promise.resolve(170012) };
const downProbe: DatabaseProbe = {
  ping: () => Promise.reject(new Error('ECONNREFUSED')),
  serverVersionNum: () => Promise.reject(new Error('x')),
};

describe('orchestrator-api health', () => {
  it('readyz 200 khi DB sống', async () => {
    const app = buildApi({ probe: okProbe, logger: quietLogger(), isReady: () => true });
    expect((await app.inject('/readyz')).statusCode).toBe(200);
    await app.close();
  });

  it('readyz 503 khi DB chết; healthz vẫn 200 (không restart storm, OPS-04)', async () => {
    const app = buildApi({ probe: downProbe, logger: quietLogger(), isReady: () => true });
    expect((await app.inject('/readyz')).statusCode).toBe(503);
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    await app.close();
  });
});
