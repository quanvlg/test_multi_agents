import { afterAll, describe, expect, it } from 'vitest';
import { createDb, createPostgresProbe } from '@mac/platform';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc cho test tích hợp (xem .env.example)');

const sql = createDb(url);
afterAll(async () => {
  await sql.end();
});

describe('PostgreSQL 17 (MNT-04: integration)', () => {
  const probe = createPostgresProbe(sql);

  it('server là PostgreSQL 17.x', async () => {
    const v = await probe.serverVersionNum();
    expect(v).toBeGreaterThanOrEqual(170000);
    expect(v).toBeLessThan(180000);
  });

  it('ping thành công', async () => {
    await expect(probe.ping()).resolves.toBeUndefined();
  });
});
