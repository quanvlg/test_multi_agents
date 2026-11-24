import { describe, expect, it } from 'vitest';
import { verifyArtifact } from '../src/artifact-verify.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('verifyArtifact (T18)', () => {
  it('đúng hash và size: finalized', () => {
    expect(verifyArtifact({ sha256: A, sizeBytes: 10 }, { sha256: A, sizeBytes: 10 })).toEqual({ status: 'finalized' });
  });

  it('sai hash: quarantined với lý do sha256_mismatch', () => {
    expect(verifyArtifact({ sha256: A, sizeBytes: 10 }, { sha256: B, sizeBytes: 10 })).toEqual({
      status: 'quarantined',
      reasons: ['sha256_mismatch'],
    });
  });

  it('sai size: quarantined với lý do size_mismatch', () => {
    expect(verifyArtifact({ sha256: A, sizeBytes: 10 }, { sha256: A, sizeBytes: 11 })).toEqual({
      status: 'quarantined',
      reasons: ['size_mismatch'],
    });
  });

  it('sai cả hai: ghi đủ hai lý do', () => {
    const v = verifyArtifact({ sha256: A, sizeBytes: 10 }, { sha256: B, sizeBytes: 0 });
    expect(v).toEqual({ status: 'quarantined', reasons: ['sha256_mismatch', 'size_mismatch'] });
  });

  it('từ chối đầu vào sai định dạng', () => {
    expect(() => verifyArtifact({ sha256: 'ABC', sizeBytes: 1 }, { sha256: A, sizeBytes: 1 })).toThrow(RangeError);
    expect(() => verifyArtifact({ sha256: A, sizeBytes: -1 }, { sha256: A, sizeBytes: 1 })).toThrow(RangeError);
  });
});
