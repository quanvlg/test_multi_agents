import { NotImplementedError } from '@mac/domain';
import type { WorkerIsolationPort } from '../../ports.js';

/** Adapter Windows. Cơ chế: WFP block-all theo User SID (spec §7.4), Job Object (spec §7.3). Chưa hiện thực: fail closed. */
export function createWindowsIsolation(): WorkerIsolationPort {
  return {
    osType: 'windows',
    supportedTrustModes: ['trusted-host', 'isolated-vm'],
    ensureDefaultDenyEgress: () => Promise.reject(new NotImplementedError('windows egress default-deny')),
    terminateAttempt: () => Promise.reject(new NotImplementedError('windows Proof-of-Stop')),
  };
}
