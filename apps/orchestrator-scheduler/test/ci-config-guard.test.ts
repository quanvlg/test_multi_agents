import { describe, expect, it } from 'vitest';
import { guardCiConfig, normalizePath } from '../src/ci-config-guard.js';

const ok = { truncated: false };

describe('guardCiConfig (T23)', () => {
  it('file thường: cho qua', () => {
    expect(guardCiConfig([{ filename: 'src/app.ts' }, { filename: 'docs/README.md' }], ok)).toEqual({ ok: true });
  });

  it('sửa workflow: chặn', () => {
    expect(guardCiConfig([{ filename: '.github/workflows/ci.yml' }], ok)).toEqual({
      ok: false,
      reason: 'ci_config_modified',
      paths: ['.github/workflows/ci.yml'],
    });
  });

  it('thư mục .github khác (actions, CODEOWNERS): chặn', () => {
    expect(guardCiConfig([{ filename: '.github/actions/x/action.yml' }], ok).ok).toBe(false);
    expect(guardCiConfig([{ filename: '.github/CODEOWNERS' }], ok).ok).toBe(false);
  });

  it('lách bằng biến thể đường dẫn: ./, \\, hoa thường đều bị chặn', () => {
    expect(guardCiConfig([{ filename: './.github/workflows/ci.yml' }], ok).ok).toBe(false);
    expect(guardCiConfig([{ filename: '.github\\workflows\\ci.yml' }], ok).ok).toBe(false);
    expect(guardCiConfig([{ filename: '.GitHub/Workflows/CI.yml' }], ok).ok).toBe(false);
  });

  it('đổi tên từ .github ra ngoài: chặn qua previous_filename', () => {
    const r = guardCiConfig([{ filename: 'scripts/ci.yml', previous_filename: '.github/workflows/ci.yml' }], ok);
    expect(r).toMatchObject({ ok: false, reason: 'ci_config_modified' });
  });

  it('diff bị cắt cụt hoặc đạt 300 file: không biết đủ, chặn diff_unavailable', () => {
    expect(guardCiConfig([{ filename: 'a.ts' }], { truncated: true })).toEqual({
      ok: false,
      reason: 'diff_unavailable',
      paths: [],
    });
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `f${String(i)}.ts` }));
    expect(guardCiConfig(many, ok).ok).toBe(false);
  });

  it('normalizePath: bỏ ./ và đổi \\ thành /', () => {
    expect(normalizePath('./a\\B.ts')).toBe('a/b.ts');
  });
});
