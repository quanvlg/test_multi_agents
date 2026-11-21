import type { OsType, WorkerIsolationPort } from './ports.js';
import { createWindowsIsolation } from './adapters/worker-windows/index.js';
import { createMacosIsolation } from './adapters/worker-macos/index.js';
import { createLinuxIsolation } from './adapters/worker-linux/index.js';

/** Điểm duy nhất nạp adapter theo OS (WRK-01). Không rẽ nhánh theo OS ở nơi khác. */
export function createIsolation(osType: OsType): WorkerIsolationPort {
  switch (osType) {
    case 'windows':
      return createWindowsIsolation();
    case 'macos':
      return createMacosIsolation();
    case 'linux':
      return createLinuxIsolation();
  }
}
