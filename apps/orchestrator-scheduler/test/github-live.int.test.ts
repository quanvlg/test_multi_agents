import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GitHubGitPort } from '../src/github-port.js';
import { markerFor } from '../src/integration.js';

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
