export type OsType = 'windows' | 'macos' | 'linux';
export type TrustMode = 'trusted-host' | 'isolated-vm';

/**
 * Port cơ chế cưỡng chế cục bộ của Worker (WRK-01). Mỗi OS có adapter riêng.
 * Adapter chưa hiện thực phải reject với NotImplementedError, không trả thành công giả.
 */
export interface WorkerIsolationPort {
  readonly osType: OsType;
  /** macOS chỉ `isolated-vm` đến khi spike xong (D22). */
  readonly supportedTrustModes: readonly TrustMode[];
  /** Xác nhận egress default-deny đang hiệu lực; reject nếu không xác minh được. */
  ensureDefaultDenyEgress(): Promise<void>;
  /** Dừng attempt và trả bằng chứng dừng (Proof-of-Stop, spec §7.3). */
  terminateAttempt(attemptId: string): Promise<{ attemptId: string; evidence: string }>;
}
