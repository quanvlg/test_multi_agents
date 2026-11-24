/**
 * Phân loại artifact sau khi Store đã băm nội dung thật (T18, spec §8 / INV07).
 * Thuần: nhận digest và kích thước đã tính sẵn, không tự đọc dữ liệu.
 */

export type QuarantineReason = 'sha256_mismatch' | 'size_mismatch';

export type ArtifactVerdict = { status: 'finalized' } | { status: 'quarantined'; reasons: QuarantineReason[] };

export interface ArtifactFacts {
  sha256: string;
  sizeBytes: number;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Sai hash hoặc sai size thì quarantine. Cả hai cùng sai thì ghi đủ hai lý do. */
export function verifyArtifact(declared: ArtifactFacts, observed: ArtifactFacts): ArtifactVerdict {
  if (!SHA256.test(declared.sha256) || !SHA256.test(observed.sha256)) {
    throw new RangeError('sha256 phải là 64 ký tự hex thường');
  }
  if (!Number.isSafeInteger(declared.sizeBytes) || declared.sizeBytes < 0)
    throw new RangeError('size khai báo không hợp lệ');
  if (!Number.isSafeInteger(observed.sizeBytes) || observed.sizeBytes < 0)
    throw new RangeError('size thực tế không hợp lệ');

  const reasons: QuarantineReason[] = [];
  if (declared.sha256 !== observed.sha256) reasons.push('sha256_mismatch');
  if (declared.sizeBytes !== observed.sizeBytes) reasons.push('size_mismatch');
  return reasons.length === 0 ? { status: 'finalized' } : { status: 'quarantined', reasons };
}
