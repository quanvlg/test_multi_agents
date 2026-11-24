import { describe, expect, it } from 'vitest';
import { evidenceDigest } from '../src/evidence.js';

const a = { artifact_id: 'art-2', sha256: 'f'.repeat(64), size_bytes: 3, object_version: 'v1' };
const b = { artifact_id: 'art-1', sha256: '0'.repeat(64), size_bytes: 9, object_version: 'v2' };

describe('evidence_digest (T19)', () => {
  it('bất biến với thứ tự key và thứ tự artifact đầu vào', () => {
    const d1 = evidenceDigest({ handoffId: 'h1', headCommit: 'c'.repeat(40), artifacts: [a, b] });
    const d2 = evidenceDigest({ artifacts: [b, a], headCommit: 'c'.repeat(40), handoffId: 'h1' });
    expect(d1).toBe(d2);
    expect(d1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('đổi một byte của artifact thì digest đổi', () => {
    const d1 = evidenceDigest({ artifacts: [a, b] });
    const d2 = evidenceDigest({ artifacts: [a, { ...b, size_bytes: 10 }] });
    expect(d1).not.toBe(d2);
  });
});
