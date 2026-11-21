import type { Tx } from './claim.js';

/**
 * Dọn artifact quá hạn retention (§10.2). Artifact có legal_hold = true không bao giờ bị xóa (T36).
 * Hiện mốc tính là created_at; spec ghi "90 ngày sau terminal", cần xác nhận mốc này (xem PROGRESS).
 */
export async function purgeArtifacts(tx: Tx, cutoff: Date): Promise<number> {
  const rows = await tx<{ id: string }[]>`
    delete from artifacts
    where created_at < ${cutoff} and legal_hold = false
    returning id`;
  return rows.length;
}

export async function setLegalHold(tx: Tx, artifactId: string, hold: boolean): Promise<void> {
  await tx`update artifacts set legal_hold = ${hold} where id = ${artifactId}`;
}
