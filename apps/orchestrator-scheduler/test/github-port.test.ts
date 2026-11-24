import { describe, expect, it } from 'vitest';
import { GitHubError, GitHubGitPort } from '../src/github-port.js';

/** Fetch giả: ghi lại request và trả theo hàng đợi phản hồi. */
function fakeFetch(responses: { status: number; body?: unknown }[]) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const impl = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    });
    const r = responses.shift();
    if (!r) throw new Error('hết phản hồi giả');
    return Promise.resolve(new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status }));
  }) as typeof fetch;
  return { impl, calls };
}

const TOKEN = 'ghp_test_token_value';
const make = (f: typeof fetch) =>
  new GitHubGitPort({ owner: 'quanvlg', repo: 'test_multi_agents', token: TOKEN, fetchImpl: f });

describe('GitHubGitPort', () => {
  it('findPr lọc theo head đầy đủ owner:branch và khớp marker trong body', async () => {
    const f = fakeFetch([
      {
        status: 200,
        body: [
          { number: 7, body: 'khác' },
          { number: 9, body: 'mô tả\n<!-- mac-intent:abc -->' },
        ],
      },
    ]);
    const r = await make(f.impl).findPr({ head: 'agent/abc', marker: '<!-- mac-intent:abc -->' });
    expect(r).toEqual({ number: '9' });
    expect(f.calls[0]?.url).toContain('head=quanvlg%3Aagent%2Fabc');
    expect(f.calls[0]?.url).toContain('state=all');
  });

  it('findPr trả null khi không có PR khớp marker', async () => {
    const f = fakeFetch([{ status: 200, body: [{ number: 1, body: null }] }]);
    expect(await make(f.impl).findPr({ head: 'agent/x', marker: 'm' })).toBeNull();
  });

  it('createPr gửi đúng payload và trả số PR', async () => {
    const f = fakeFetch([{ status: 201, body: { number: 42 } }]);
    const r = await make(f.impl).createPr({ title: 't', head: 'agent/x', base: 'main', body: 'b' });
    expect(r).toEqual({ number: '42' });
    expect(f.calls[0]?.method).toBe('POST');
    expect(JSON.parse(f.calls[0]?.body ?? '{}')).toEqual({ title: 't', head: 'agent/x', base: 'main', body: 'b' });
  });

  it('ensureBranch: nhánh đã có đúng SHA thì không tạo lại', async () => {
    const f = fakeFetch([{ status: 200, body: { object: { sha: 'a'.repeat(40) } } }]);
    await make(f.impl).ensureBranch('agent/x', 'a'.repeat(40));
    expect(f.calls.length).toBe(1);
  });

  it('ensureBranch: nhánh trỏ sang SHA khác thì lỗi, không ghi đè (fail-closed)', async () => {
    const f = fakeFetch([{ status: 200, body: { object: { sha: 'b'.repeat(40) } } }]);
    await expect(make(f.impl).ensureBranch('agent/x', 'a'.repeat(40))).rejects.toMatchObject({
      code: 'branch_points_elsewhere',
    });
    expect(f.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('ensureBranch: chưa có nhánh thì tạo bằng POST git/refs', async () => {
    const f = fakeFetch([{ status: 404 }, { status: 201, body: {} }]);
    await make(f.impl).ensureBranch('agent/x', 'a'.repeat(40));
    expect(f.calls[1]?.method).toBe('POST');
    expect(JSON.parse(f.calls[1]?.body ?? '{}')).toEqual({ ref: 'refs/heads/agent/x', sha: 'a'.repeat(40) });
  });

  it('lỗi HTTP không chứa token trong thông báo', async () => {
    const f = fakeFetch([{ status: 403 }]);
    try {
      await make(f.impl).createPr({ title: 't', head: 'h', base: 'main', body: 'b' });
      throw new Error('phải ném lỗi');
    } catch (e) {
      expect(e).toBeInstanceOf(GitHubError);
      expect(String(e)).not.toContain(TOKEN);
      expect((e as GitHubError).status).toBe(403);
    }
  });

  it('gửi token trong Authorization, không đưa vào URL', async () => {
    const f = fakeFetch([{ status: 200, body: [] }]);
    await make(f.impl).findPr({ head: 'agent/x', marker: 'm' });
    expect(f.calls[0]?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    expect(f.calls[0]?.url).not.toContain(TOKEN);
  });
});

describe('GitHubGitPort: cổng merge (T24)', () => {
  it('listRunsForSha lọc theo head_sha và đọc đúng trường', async () => {
    const f = fakeFetch([
      {
        status: 200,
        body: {
          workflow_runs: [
            {
              id: 3,
              path: '.github/workflows/ci.yml',
              head_sha: 'a'.repeat(40),
              status: 'completed',
              conclusion: 'success',
            },
          ],
        },
      },
    ]);
    const r = await make(f.impl).listRunsForSha('a'.repeat(40));
    expect(r).toEqual([
      { id: 3, path: '.github/workflows/ci.yml', headSha: 'a'.repeat(40), status: 'completed', conclusion: 'success' },
    ]);
    expect(f.calls[0]?.url).toContain(`head_sha=${'a'.repeat(40)}`);
  });

  it('mergePr gửi sha đã duyệt và phương thức merge', async () => {
    const f = fakeFetch([{ status: 200, body: { sha: 'c'.repeat(40), merged: true } }]);
    const r = await make(f.impl).mergePr('5', { sha: 'a'.repeat(40), method: 'squash' });
    expect(r).toEqual({ sha: 'c'.repeat(40) });
    expect(f.calls[0]?.method).toBe('PUT');
    expect(f.calls[0]?.url).toContain('/pulls/5/merge');
    expect(JSON.parse(f.calls[0]?.body ?? '{}')).toEqual({ sha: 'a'.repeat(40), merge_method: 'squash' });
  });

  it('mergePr: head đổi (409) được ném ra với status 409', async () => {
    const f = fakeFetch([{ status: 409 }]);
    await expect(make(f.impl).mergePr('5', { sha: 'a'.repeat(40), method: 'squash' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('getPr đọc head SHA và nhánh đích', async () => {
    const f = fakeFetch([
      {
        status: 200,
        body: { number: 5, state: 'open', merged: false, head: { sha: 'a'.repeat(40) }, base: { ref: 'main' } },
      },
    ]);
    expect(await make(f.impl).getPr('5')).toEqual({
      number: '5',
      state: 'open',
      merged: false,
      headSha: 'a'.repeat(40),
      baseRef: 'main',
    });
  });
});

describe('GitHubGitPort: compareFiles (T23)', () => {
  it('đọc danh sách file và previous_filename', async () => {
    const f = fakeFetch([
      {
        status: 200,
        body: { files: [{ filename: 'a.ts' }, { filename: 'x.yml', previous_filename: '.github/workflows/ci.yml' }] },
      },
    ]);
    const r = await make(f.impl).compareFiles('main', 'a'.repeat(40));
    expect(r.files).toEqual([
      { filename: 'a.ts' },
      { filename: 'x.yml', previous_filename: '.github/workflows/ci.yml' },
    ]);
    expect(r.truncated).toBe(false);
    expect(f.calls[0]?.url).toContain(`/compare/main...${'a'.repeat(40)}`);
  });
});
