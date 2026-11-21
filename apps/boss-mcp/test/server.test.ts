import { describe, expect, it } from 'vitest';
import { NotImplementedError } from '@mac/domain';
import { startBossMcp } from '../src/server.js';

describe('boss-mcp (chưa hiện thực)', () => {
  it('từ chối khởi động thay vì chạy giả', async () => {
    await expect(startBossMcp()).rejects.toBeInstanceOf(NotImplementedError);
  });
});
