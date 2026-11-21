import Fastify, { type FastifyInstance } from 'fastify';
import { registerHealth, type DatabaseProbe, type Logger } from '@mac/platform';

export interface ApiDeps {
  probe: DatabaseProbe;
  logger: Logger;
  isReady: () => boolean;
}

/**
 * Orchestrator REST API. Phase 1a chỉ có health; endpoint nghiệp vụ theo contracts/openapi.yaml ở Phase 1b.
 */
export function buildApi(deps: ApiDeps): FastifyInstance {
  // Typing của Fastify không khớp với pino Logger ở mức generic (msgPrefix); runtime tương thích.
  const app = Fastify({ loggerInstance: deps.logger, bodyLimit: 1_048_576 }) as unknown as FastifyInstance;
  registerHealth(app, {
    isReady: deps.isReady,
    checks: [{ name: 'database', check: () => deps.probe.ping() }],
  });
  return app;
}
