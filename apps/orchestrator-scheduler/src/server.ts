import Fastify, { type FastifyInstance } from 'fastify';
import { registerHealth, type DatabaseProbe } from '@mac/platform';
import type { Scheduler } from './scheduler.js';

/** HTTP chỉ phục vụ health; scheduler không nhận việc qua HTTP (spec §2.2). */
export function buildSchedulerHttp(deps: { probe: DatabaseProbe; scheduler: Scheduler }): FastifyInstance {
  const app = Fastify({ bodyLimit: 4096 });
  registerHealth(app, {
    isReady: () => deps.scheduler.isReady(),
    checks: [{ name: 'database', check: () => deps.probe.ping() }],
  });
  return app;
}
