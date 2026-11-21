import { NotImplementedError } from '@mac/domain';
import type { WorkerIsolationPort } from '../../ports.js';

/** Adapter Linux. Cơ chế: nftables theo cgroup v2/UID, cgroup.kill (spec §7.3, §7.4). Chưa hiện thực: fail closed. */
export function createLinuxIsolation(): WorkerIsolationPort {
  return {
    osType: 'linux',
    supportedTrustModes: ['trusted-host', 'isolated-vm'],
    ensureDefaultDenyEgress: () => Promise.reject(new NotImplementedError('linux egress default-deny')),
    terminateAttempt: () => Promise.reject(new NotImplementedError('linux Proof-of-Stop')),
  };
}
