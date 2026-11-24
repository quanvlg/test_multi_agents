import { GitHubError, type GitHubGitPort } from './github-port.js';
import { guardCiConfig } from './ci-config-guard.js';
import { mergeGate } from './merge-gate.js';

/**
 * Luồng merge có cổng (T24): đọc head và run, kiểm cổng, rồi merge với khóa SHA.
 * Nếu GitHub báo head đổi (409) giữa lúc kiểm và lúc merge, trả `blocked` chứ không ném lỗi.
 */
export type MergeOutcome =
  | { kind: 'merged'; mergeSha: string }
  | {
      kind: 'blocked';
      reason:
        | 'pr_not_open'
        | 'head_changed'
        | 'ci_config_modified'
        | 'diff_unavailable'
        | 'required_run_missing'
        | 'required_run_not_successful';
    };

export async function mergeWhenGreen(
  port: Pick<GitHubGitPort, 'getPr' | 'getRefSha' | 'listRunsForSha' | 'mergePr' | 'compareFiles'>,
  input: {
    prNumber: string;
    expectedHeadSha: string;
    requiredPaths: readonly string[];
    method: 'merge' | 'squash' | 'rebase';
  },
): Promise<MergeOutcome> {
  const pr = await port.getPr(input.prNumber);
  if (pr.merged || pr.state !== 'open') return { kind: 'blocked', reason: 'pr_not_open' };
  // Nguồn sự thật là ref của nhánh. PR head có thể trễ; lệch nhau thì coi là head đã đổi (fail-closed).
  const refSha = await port.getRefSha(pr.headRef);
  if (refSha === null || refSha !== pr.headSha) return { kind: 'blocked', reason: 'head_changed' };
  // T23: cấu hình CI của head không được khác nhánh đích (trước khi xét workflow, vì workflow có thể bị sửa để luôn xanh).
  const diff = await port.compareFiles(pr.baseRef, refSha);
  const guard = guardCiConfig(diff.files, { truncated: diff.truncated });
  if (!guard.ok) return { kind: 'blocked', reason: guard.reason };
  const runs = await port.listRunsForSha(refSha);
  const gate = mergeGate({
    expectedHeadSha: input.expectedHeadSha,
    prHeadSha: refSha,
    runs,
    requiredPaths: input.requiredPaths,
  });
  if (!gate.ok) return { kind: 'blocked', reason: gate.reason };
  try {
    const m = await port.mergePr(input.prNumber, { sha: input.expectedHeadSha, method: input.method });
    return { kind: 'merged', mergeSha: m.sha };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 409) return { kind: 'blocked', reason: 'head_changed' };
    throw e;
  }
}
