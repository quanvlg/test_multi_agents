import { describe, expect, it } from 'vitest';
import { GitHubError } from '../src/github-port.js';
import { mergeWhenGreen } from '../src/merge-flow.js';
import type { RunFact } from '../src/merge-gate.js';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const CI = '.github/workflows/ci.yml';

/** Port giả: ghi lại lệnh merge; có thể đổi head giữa lúc đọc và lúc merge. */
function fakePort(opts: {
  prHead: string;
  state?: string;
  merged?: boolean;
  runs?: RunFact[];
  mergeError?: GitHubError;
  headAfterRead?: string;
  refSha?: string;
  diff?: { files: { filename: string; previous_filename?: string }[]; truncated: boolean };
}) {
  const merges: { sha: string }[] = [];
  let reads = 0;
  return {
    merges,
    port: {
      getPr: () => {
        reads++;
        return Promise.resolve({
          number: '5',
          state: opts.state ?? 'open',
          merged: opts.merged ?? false,
          headSha: reads > 1 && opts.headAfterRead ? opts.headAfterRead : opts.prHead,
          headRef: 'agent/x',
          baseRef: 'main',
        });
      },
      getRefSha: () => Promise.resolve(opts.refSha ?? opts.prHead),
      compareFiles: () => Promise.resolve(opts.diff ?? { files: [{ filename: 'src/app.ts' }], truncated: false }),
      listRunsForSha: () => Promise.resolve(opts.runs ?? []),
      mergePr: (_n: string, input: { sha: string; method: 'merge' | 'squash' | 'rebase' }) => {
        merges.push({ sha: input.sha });
        if (opts.mergeError) return Promise.reject(opts.mergeError);
        return Promise.resolve({ sha: 'c'.repeat(40) });
      },
    },
  };
}

const green: RunFact = { id: 9, path: CI, headSha: HEAD, status: 'completed', conclusion: 'success' };

describe('mergeWhenGreen (T24)', () => {
  it('head khớp và check xanh: merge với khóa SHA đã duyệt', async () => {
    const f = fakePort({ prHead: HEAD, runs: [green] });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'merged', mergeSha: 'c'.repeat(40) });
    expect(f.merges).toEqual([{ sha: HEAD }]);
  });

  it('head đã đổi trước khi merge: chặn, không gọi merge', async () => {
    const f = fakePort({ prHead: OLD, runs: [{ ...green, headSha: OLD }] });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'head_changed' });
    expect(f.merges).toEqual([]);
  });

  it('head đổi giữa lúc kiểm và lúc merge: GitHub trả 409, trả blocked', async () => {
    const f = fakePort({
      prHead: HEAD,
      headAfterRead: OLD,
      runs: [green],
      mergeError: new GitHubError(409, 'head_changed'),
    });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'head_changed' });
  });

  it('PR head trễ so với ref nhánh (đã đẩy commit mới): chặn với head_changed', async () => {
    const f = fakePort({ prHead: HEAD, refSha: OLD, runs: [green] });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'head_changed' });
    expect(f.merges).toEqual([]);
  });

  it('PR đã đóng: chặn', async () => {
    const f = fakePort({ prHead: HEAD, state: 'closed', runs: [green] });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'pr_not_open' });
    expect(f.merges).toEqual([]);
  });

  it('lỗi không phải 409 thì ném ra, không nuốt', async () => {
    const f = fakePort({ prHead: HEAD, runs: [green], mergeError: new GitHubError(500, 'http_error') });
    await expect(
      mergeWhenGreen(f.port, { prNumber: '5', expectedHeadSha: HEAD, requiredPaths: [CI], method: 'squash' }),
    ).rejects.toBeInstanceOf(GitHubError);
  });

  it('PR sửa .github (cấu hình CI): chặn với ci_config_modified, không merge, dù check xanh (T23)', async () => {
    const f = fakePort({
      prHead: HEAD,
      runs: [green],
      diff: { files: [{ filename: '.github/workflows/ci.yml' }], truncated: false },
    });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'ci_config_modified' });
    expect(f.merges).toEqual([]);
  });

  it('diff bị cắt cụt: chặn với diff_unavailable', async () => {
    const f = fakePort({ prHead: HEAD, runs: [green], diff: { files: [], truncated: true } });
    const r = await mergeWhenGreen(f.port, {
      prNumber: '5',
      expectedHeadSha: HEAD,
      requiredPaths: [CI],
      method: 'squash',
    });
    expect(r).toEqual({ kind: 'blocked', reason: 'diff_unavailable' });
  });
});
