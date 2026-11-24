import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GitHubGitPort } from '../src/github-port.js';
import { markerFor } from '../src/integration.js';
import { mergeWhenGreen } from '../src/merge-flow.js';
import { mergeGate } from '../src/merge-gate.js';

/**
 * Kiểm trên GitHub thật (repo test). Chỉ chạy khi có GITHUB_TOKEN; nếu không thì bỏ qua.
 * Tạo một nhánh `agent/live-*` và một PR thử, kiểm đối soát bằng marker, rồi đóng PR và xóa nhánh.
 */
const token = process.env['GITHUB_TOKEN'];
const owner = process.env['GITHUB_TEST_OWNER'] ?? 'quanvlg';
const repo = process.env['GITHUB_TEST_REPO'] ?? 'test_multi_agents';
const api = `https://api.github.com/repos/${owner}/${repo}`;

function headers(): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token ?? ''}`,
    'x-github-api-version': '2022-11-28',
  };
}

async function mainSha(): Promise<string> {
  const res = await fetch(`${api}/git/ref/heads/main`, { headers: headers() });
  if (res.status !== 200) throw new Error(`không đọc được main: HTTP ${String(res.status)}`);
  const j = (await res.json()) as { object: { sha: string } };
  return j.object.sha;
}

async function putFile(branch: string, path: string, text: string): Promise<void> {
  const res = await fetch(`${api}/contents/${path}`, {
    method: 'PUT',
    headers: { ...headers(), 'content-type': 'application/json' },
    body: JSON.stringify({
      message: 'live test: commit thử (tự xóa cùng nhánh)',
      content: Buffer.from(text).toString('base64'),
      branch,
    }),
  });
  if (res.status !== 201) throw new Error(`không tạo được commit thử: HTTP ${String(res.status)}`);
}

/** Ref đọc qua REST có thể trễ vài giây sau khi đẩy commit; chờ tới khi ref khác `old` (tối đa 30 giây). */
async function waitRefMoved(port: GitHubGitPort, branch: string, old: string): Promise<string | null> {
  for (let i = 0; i < 30; i++) {
    const sha = await port.getRefSha(branch);
    if (sha !== null && sha !== old) return sha;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return port.getRefSha(branch);
}

describe.skipIf(!token)('GitHub thật (live)', () => {
  it('đối soát bằng marker: PR được tạo một lần, lần tìm lại trả đúng số PR, không tạo trùng', async () => {
    const key = randomUUID().replace(/-/g, '');
    const head = `agent/live-${key.slice(0, 12)}`;
    const marker = markerFor(key);
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    let prNumber: string | undefined;
    try {
      expect(await port.findPr({ head, marker })).toBeNull();
      await port.ensureBranch(head, await mainSha());
      // GitHub không mở PR khi nhánh không có commit khác base: tạo một commit thử trên nhánh.
      await putFile(head, `live-test/${key}.txt`, `bài kiểm live ${key}\n`);
      const created = await port.createPr({
        title: `live test ${key.slice(0, 8)} (tự đóng)`,
        head,
        base: 'main',
        body: `PR thử của bài kiểm live, sẽ được đóng ngay.\n\n${marker}`,
      });
      prNumber = created.number;
      expect(await port.findPr({ head, marker })).toEqual({ number: created.number });
      // Gọi lại ensureBranch với cùng SHA: không lỗi, không ghi đè.
      const r = await fetch(`${api}/git/ref/heads/${head}`, { headers: headers() });
      const cur = ((await r.json()) as { object: { sha: string } }).object.sha;
      await port.ensureBranch(head, cur);
    } finally {
      if (prNumber) {
        await fetch(`${api}/pulls/${prNumber}`, {
          method: 'PATCH',
          headers: { ...headers(), 'content-type': 'application/json' },
          body: JSON.stringify({ state: 'closed' }),
        });
      }
      await fetch(`${api}/git/refs/heads/${head}`, { method: 'DELETE', headers: headers() });
    }
  });
});

describe.skipIf(!token)('GitHub thật (live): cổng merge T24', () => {
  it('đọc actions/runs của main: đúng hình dạng dữ liệu (chỉ đọc)', async () => {
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    const runs = await port.listRunsForSha(await mainSha());
    expect(Array.isArray(runs)).toBe(true);
    for (const r of runs) {
      expect(typeof r.path).toBe('string');
      expect(r.headSha).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it('head PR đổi sau khi duyệt: cổng chặn với head_changed, không gọi merge, main không đổi', async () => {
    const key = randomUUID().replace(/-/g, '');
    const head = `agent/live-t24-${key.slice(0, 10)}`;
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    const base = await mainSha();
    let prNumber: string | undefined;
    try {
      await port.ensureBranch(head, base);
      await putFile(head, `live-test/${key}-a.txt`, 'commit A\n');
      const headA = (
        (await (await fetch(`${api}/git/ref/heads/${head}`, { headers: headers() })).json()) as {
          object: { sha: string };
        }
      ).object.sha;
      const created = await port.createPr({
        title: `live T24 ${key.slice(0, 8)} (tự đóng)`,
        head,
        base: 'main',
        body: `PR thử T24, sẽ được đóng ngay.\n\n${markerFor(key)}`,
      });
      prNumber = created.number;
      // Sau khi "duyệt" head A, người khác đẩy thêm commit B lên nhánh.
      await putFile(head, `live-test/${key}-b.txt`, 'commit B\n');

      // Ref nhánh là nguồn sự thật; PR head có thể trễ vài giây sau khi đẩy (đã kiểm).
      const refB = await waitRefMoved(port, head, headA);
      expect(refB).not.toBe(headA);
      expect(
        mergeGate({
          expectedHeadSha: headA,
          prHeadSha: refB ?? '',
          runs: [],
          requiredPaths: ['.github/workflows/ci.yml'],
        }),
      ).toEqual({ ok: false, reason: 'head_changed' });
      const outcome = await mergeWhenGreen(port, {
        prNumber: created.number,
        expectedHeadSha: headA,
        requiredPaths: ['.github/workflows/ci.yml'],
        method: 'squash',
      });
      expect(outcome).toEqual({ kind: 'blocked', reason: 'head_changed' });
      expect(await mainSha()).toBe(base);
    } finally {
      if (prNumber) {
        await fetch(`${api}/pulls/${prNumber}`, {
          method: 'PATCH',
          headers: { ...headers(), 'content-type': 'application/json' },
          body: JSON.stringify({ state: 'closed' }),
        });
      }
      await fetch(`${api}/git/refs/heads/${head}`, { method: 'DELETE', headers: headers() });
    }
  });
});

describe.skipIf(!token)('GitHub thật (live): T23 guard cấu hình CI', () => {
  async function openPr(port: GitHubGitPort, key: string, file: string, text: string) {
    const head = `agent/live-t23-${key.slice(0, 10)}`;
    await port.ensureBranch(head, await mainSha());
    await putFile(head, file, text);
    const r = await fetch(`${api}/git/ref/heads/${head}`, { headers: headers() });
    const sha = ((await r.json()) as { object: { sha: string } }).object.sha;
    const pr = await port.createPr({
      title: `live T23 ${key.slice(0, 8)} (tự đóng)`,
      head,
      base: 'main',
      body: `PR thử T23, sẽ được đóng ngay.\n\n${markerFor(key)}`,
    });
    return { head, sha, pr };
  }

  async function cleanup(head: string, prNumber: string | undefined): Promise<void> {
    if (prNumber) {
      await fetch(`${api}/pulls/${prNumber}`, {
        method: 'PATCH',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ state: 'closed' }),
      });
    }
    await fetch(`${api}/git/refs/heads/${head}`, { method: 'DELETE', headers: headers() });
  }

  it('PR sửa .github/actions: bị chặn ci_config_modified, không merge, main không đổi', async () => {
    const key = randomUUID().replace(/-/g, '');
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    const base = await mainSha();
    let head: string | undefined;
    let prNumber: string | undefined;
    try {
      const o = await openPr(port, key, `.github/actions/live-t23-${key}/README.md`, 'thử T23\n');
      head = o.head;
      prNumber = o.pr.number;
      const outcome = await mergeWhenGreen(port, {
        prNumber: o.pr.number,
        expectedHeadSha: o.sha,
        requiredPaths: ['.github/workflows/ci.yml'],
        method: 'squash',
      });
      expect(outcome).toEqual({ kind: 'blocked', reason: 'ci_config_modified' });
      expect(await mainSha()).toBe(base);
    } finally {
      await cleanup(head ?? '', prNumber);
    }
  });

  it('PR sửa file thường: guard không chặn (lý do chặn, nếu có, không phải ci_config_modified)', async () => {
    const key = randomUUID().replace(/-/g, '');
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    let head: string | undefined;
    let prNumber: string | undefined;
    try {
      const o = await openPr(port, key, `live-test/t23-${key}.txt`, 'thử T23 file thường\n');
      head = o.head;
      prNumber = o.pr.number;
      const outcome = await mergeWhenGreen(port, {
        prNumber: o.pr.number,
        expectedHeadSha: o.sha,
        requiredPaths: ['.github/workflows/ci.yml'],
        method: 'squash',
      });
      expect(outcome.kind).toBe('blocked');
      if (outcome.kind === 'blocked') expect(outcome.reason).not.toBe('ci_config_modified');
    } finally {
      await cleanup(head ?? '', prNumber);
    }
  });
});
