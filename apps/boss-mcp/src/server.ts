import { NotImplementedError } from '@mac/domain';

/** Boss MCP server (22 tools). Chưa hiện thực: Phase 3. Fail closed. */
export function startBossMcp(): Promise<never> {
  return Promise.reject(new NotImplementedError('Boss MCP server — Phase 3'));
}
