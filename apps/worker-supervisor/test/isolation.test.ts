import { describe, expect, it } from 'vitest';
import { NotImplementedError } from '@mac/domain';
import { createIsolation } from '../src/composition-root.js';
import type { OsType } from '../src/ports.js';

const OSES: OsType[] = ['windows', 'macos', 'linux'];

describe('worker isolation adapters (WRK-01, AG-05, D22)', () => {
  it.each(OSES)('%s: composition root trả đúng osType', (os) => {
    expect(createIsolation(os).osType).toBe(os);
  });

  it.each(OSES)('%s: egress và Proof-of-Stop fail closed khi chưa hiện thực', async (os) => {
    const port = createIsolation(os);
    await expect(port.ensureDefaultDenyEgress()).rejects.toBeInstanceOf(NotImplementedError);
    await expect(port.terminateAttempt('att-1')).rejects.toBeInstanceOf(NotImplementedError);
  });

  it('macOS chỉ hỗ trợ isolated-vm cho đến khi spike xong (D22)', () => {
    expect(createIsolation('macos').supportedTrustModes).toEqual(['isolated-vm']);
  });

  it('Windows và Linux hỗ trợ cả hai trust mode', () => {
    expect(createIsolation('windows').supportedTrustModes).toEqual(['trusted-host', 'isolated-vm']);
    expect(createIsolation('linux').supportedTrustModes).toEqual(['trusted-host', 'isolated-vm']);
  });
});
