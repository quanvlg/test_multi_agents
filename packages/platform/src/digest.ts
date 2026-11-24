import { createHash } from 'node:crypto';

/** SHA-256 hex thường (64 ký tự). Dùng cho digest của artifact và evidence. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
