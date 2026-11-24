/**
 * Cổng merge (T24). Thuần: nhận dữ liệu đã đọc từ provider, không gọi mạng.
 * Chặn nếu head PR đã đổi so với SHA được duyệt, hoặc workflow bắt buộc chưa thành công trên đúng head đó.
 * Chỉ dùng run mới nhất của mỗi workflow (id lớn nhất).
 */

export interface RunFact {
  id: number;
  path: string;
  headSha: string;
  status: string;
  conclusion: string | null;
}

export type GateResult =
  { ok: true } | { ok: false; reason: 'head_changed' | 'required_run_missing' | 'required_run_not_successful' };

export function mergeGate(input: {
  expectedHeadSha: string;
  prHeadSha: string;
  runs: readonly RunFact[];
  requiredPaths: readonly string[];
}): GateResult {
  if (input.prHeadSha !== input.expectedHeadSha) return { ok: false, reason: 'head_changed' };
  if (input.requiredPaths.length === 0) return { ok: false, reason: 'required_run_missing' };
  for (const path of input.requiredPaths) {
    const latest = input.runs
      .filter((r) => r.path === path && r.headSha === input.prHeadSha)
      .reduce<RunFact | undefined>((best, r) => (best === undefined || r.id > best.id ? r : best), undefined);
    if (!latest) return { ok: false, reason: 'required_run_missing' };
    if (latest.status !== 'completed' || latest.conclusion !== 'success') {
      return { ok: false, reason: 'required_run_not_successful' };
    }
  }
  return { ok: true };
}
