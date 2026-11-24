import type { GitPort } from './integration.js';

/**
 * Adapter GitHub REST cho GitPort. Token truyền qua constructor, không ghi ra log hay thông báo lỗi.
 * Fail-closed: nhánh đã tồn tại nhưng trỏ sang SHA khác thì ném lỗi, không ghi đè.
 */

export class GitHubError extends Error {
  override readonly name = 'GitHubError';
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`GitHub ${String(status)}: ${code}`);
  }
}

export interface GitHubOptions {
  owner: string;
  repo: string;
  token: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

export class GitHubGitPort implements GitPort {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly o: GitHubOptions) {
    this.base = `${o.apiBase ?? 'https://api.github.com'}/repos/${encodeURIComponent(o.owner)}/${encodeURIComponent(o.repo)}`;
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    return this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.o.token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'mac-orchestrator',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private fail(res: Response): never {
    // Không đưa nội dung phản hồi đầy đủ vào lỗi: có thể chứa thông tin không cần thiết.
    throw new GitHubError(res.status, `${res.status === 422 ? 'validation' : 'http'}_error`);
  }

  async ensureBranch(name: string, sha: string): Promise<void> {
    const get = await this.call('GET', `/git/ref/heads/${name}`);
    if (get.status === 200) {
      const j = (await get.json()) as { object: { sha: string } };
      if (j.object.sha !== sha) throw new GitHubError(409, 'branch_points_elsewhere');
      return;
    }
    if (get.status !== 404) return this.fail(get);
    const created = await this.call('POST', '/git/refs', { ref: `refs/heads/${name}`, sha });
    if (created.status === 201) return;
    if (created.status === 422) {
      // Nhánh vừa được tạo bởi tiến trình khác: kiểm lại đúng một lần, không ghi đè.
      const again = await this.call('GET', `/git/ref/heads/${name}`);
      if (again.status !== 200) return this.fail(again);
      const j = (await again.json()) as { object: { sha: string } };
      if (j.object.sha !== sha) throw new GitHubError(409, 'branch_points_elsewhere');
      return;
    }
    return this.fail(created);
  }

  async findPr(input: { head: string; marker: string }): Promise<{ number: string } | null> {
    const q = `?state=all&per_page=100&head=${encodeURIComponent(`${this.o.owner}:${input.head}`)}`;
    const res = await this.call('GET', `/pulls${q}`);
    if (res.status !== 200) return this.fail(res);
    const list = (await res.json()) as { number: number; body: string | null }[];
    const hit = list.find((pr) => (pr.body ?? '').includes(input.marker));
    return hit ? { number: String(hit.number) } : null;
  }

  async createPr(input: { title: string; head: string; base: string; body: string }): Promise<{ number: string }> {
    const res = await this.call('POST', '/pulls', input);
    if (res.status !== 201) return this.fail(res);
    const j = (await res.json()) as { number: number };
    return { number: String(j.number) };
  }

  /** Trạng thái PR cần cho cổng merge: SHA head, nhánh đích, đã merge hay chưa. */
  async getPr(
    number: string,
  ): Promise<{ number: string; state: string; merged: boolean; headSha: string; headRef: string; baseRef: string }> {
    const res = await this.call('GET', `/pulls/${encodeURIComponent(number)}`);
    if (res.status !== 200) return this.fail(res);
    const j = (await res.json()) as {
      number: number;
      state: string;
      merged: boolean;
      head: { sha: string; ref: string };
      base: { ref: string };
    };
    return {
      number: String(j.number),
      state: j.state,
      merged: j.merged,
      headSha: j.head.sha,
      headRef: j.head.ref,
      baseRef: j.base.ref,
    };
  }

  /** SHA hiện tại của nhánh (nguồn sự thật cho head; PR head có thể trễ vài giây sau khi đẩy). */
  async getRefSha(branch: string): Promise<string | null> {
    const res = await this.call('GET', `/git/ref/heads/${branch}`);
    if (res.status === 404) return null;
    if (res.status !== 200) return this.fail(res);
    const j = (await res.json()) as { object: { sha: string } };
    return j.object.sha;
  }

  /** Các run GitHub Actions của một commit (dùng quyền Actions: read, không cần Checks). */
  async listRunsForSha(
    sha: string,
  ): Promise<{ id: number; path: string; headSha: string; status: string; conclusion: string | null }[]> {
    const res = await this.call('GET', `/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`);
    if (res.status !== 200) return this.fail(res);
    const j = (await res.json()) as {
      workflow_runs: { id: number; path: string; head_sha: string; status: string; conclusion: string | null }[];
    };
    return j.workflow_runs.map((r) => ({
      id: r.id,
      path: r.path,
      headSha: r.head_sha,
      status: r.status,
      conclusion: r.conclusion,
    }));
  }

  /**
   * Merge với khóa SHA: GitHub từ chối (409) nếu head đã khác `sha`, nên không merge commit chưa được kiểm.
   */
  async mergePr(
    number: string,
    input: { sha: string; method: 'merge' | 'squash' | 'rebase' },
  ): Promise<{ sha: string }> {
    const res = await this.call('PUT', `/pulls/${encodeURIComponent(number)}/merge`, {
      sha: input.sha,
      merge_method: input.method,
    });
    if (res.status !== 200) return this.fail(res);
    const j = (await res.json()) as { sha: string; merged: boolean };
    if (!j.merged) throw new GitHubError(409, 'not_merged');
    return { sha: j.sha };
  }

  /**
   * File thay đổi giữa nhánh đích và head (so sánh ba chấm: từ điểm chung). Trả `truncated` khi provider cắt cụt.
   */
  async compareFiles(
    baseRef: string,
    headSha: string,
  ): Promise<{ files: { filename: string; previous_filename?: string }[]; truncated: boolean }> {
    const res = await this.call('GET', `/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(headSha)}`);
    if (res.status !== 200) return this.fail(res);
    const j = (await res.json()) as {
      files?: { filename: string; previous_filename?: string }[];
      total_commits?: number;
    };
    const files = j.files ?? [];
    return { files, truncated: files.length >= 300 };
  }
}
