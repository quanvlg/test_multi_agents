/**
 * E2 config guard (T23, spec §8.2). Worker không được sửa cấu hình CI.
 * Thuần: nhận danh sách file thay đổi giữa nhánh đích và head PR, không gọi mạng.
 * Chặn nếu có file thuộc `.github/` ở đường dẫn hiện tại hoặc đường dẫn cũ (đổi tên), sau khi chuẩn hóa.
 * Chặn luôn khi diff bị cắt cụt (provider trả tối đa `MAX_DIFF_FILES` file): không biết đủ thì không cho qua.
 */

export const PROTECTED_PREFIX = '.github/';
export const MAX_DIFF_FILES = 300;

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
}

/** Chuẩn hóa để không lách bằng biến thể: `./`, `\`, hoa thường (APFS và NTFS không phân biệt hoa thường). */
export function normalizePath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .toLowerCase();
}

export function isProtected(p: string): boolean {
  return normalizePath(p).startsWith(PROTECTED_PREFIX);
}

export type ConfigGuardResult =
  { ok: true } | { ok: false; reason: 'ci_config_modified' | 'diff_unavailable'; paths: string[] };

export function guardCiConfig(files: readonly ChangedFile[], opts: { truncated: boolean }): ConfigGuardResult {
  if (opts.truncated || files.length >= MAX_DIFF_FILES) return { ok: false, reason: 'diff_unavailable', paths: [] };
  const hits: string[] = [];
  for (const f of files) {
    if (isProtected(f.filename)) hits.push(f.filename);
    if (f.previous_filename !== undefined && isProtected(f.previous_filename)) hits.push(f.previous_filename);
  }
  return hits.length === 0 ? { ok: true } : { ok: false, reason: 'ci_config_modified', paths: hits };
}
