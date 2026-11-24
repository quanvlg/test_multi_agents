import { describe, expect, it } from 'vitest';
import { GitHubGitPort } from '../src/github-port.js';

/**
 * Kiểm trên GitHub thật (repo test). Chỉ chạy khi có GITHUB_TOKEN; nếu không thì bỏ qua.
 * Chưa chạy trong lượt này vì môi trường chưa có token.
 */
const token = process.env['GITHUB_TOKEN'];
const owner = process.env['GITHUB_TEST_OWNER'] ?? 'quanvlg';
const repo = process.env['GITHUB_TEST_REPO'] ?? 'test_multi_agents';

describe.skipIf(!token)('GitHub thật (live)', () => {
  it('tìm PR theo marker trả null khi chưa có', async () => {
    const port = new GitHubGitPort({ owner, repo, token: token ?? '' });
    expect(await port.findPr({ head: 'agent/live-test-none', marker: '<!-- mac-intent:none -->' })).toBeNull();
  });
});
