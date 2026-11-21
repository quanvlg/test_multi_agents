import { NotImplementedError } from '@mac/domain';
import type { WorkerIsolationPort } from '../../ports.js';

/** Adapter macOS. Cơ chế: pf theo user và Proof-of-Stop CẦN SPIKE (D22). Chưa hiện thực: fail closed. */
export function createMacosIsolation(): WorkerIsolationPort {
  return {
    osType: 'macos',
    supportedTrustModes: ['isolated-vm'],
    ensureDefaultDenyEgress: () => Promise.reject(new NotImplementedError('macos egress default-deny')),
    terminateAttempt: () => Promise.reject(new NotImplementedError('macos Proof-of-Stop')),
  };
}
