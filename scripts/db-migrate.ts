// Nạp migration theo định dạng dbmate (`-- migrate:up` / `-- migrate:down`), idempotent.
// Dùng: node scripts/db-migrate.ts. Bảng theo dõi: schema_migrations (tên tương thích dbmate).
// Chỉ chạy phần `migrate:up`. Rollback vẫn làm bằng dbmate ngoài repo khi cần.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'db', 'migrations');
const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL bắt buộc');

const sql = postgres(url, { max: 1, onnotice: () => undefined });
try {
  await sql`create table if not exists schema_migrations (version text primary key)`;
  const rows = await sql<{ version: string }[]>`select version from schema_migrations`;
  const applied = new Set(rows.map((r) => r.version));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let count = 0;
  for (const file of files) {
    const version = file.split('_')[0] ?? file;
    if (applied.has(version)) continue;
    const text = readFileSync(join(dir, file), 'utf8');
    const up = (text.split(/^-- migrate:down\s*$/m)[0] ?? '').replace(/^-- migrate:up\s*$/m, '');
    await sql.begin(async (tx) => {
      await tx.unsafe(up);
      await tx`insert into schema_migrations (version) values (${version})`;
    });
    process.stdout.write(`applied ${file}\n`);
    count++;
  }
  process.stdout.write(
    `đã áp dụng ${String(count)} migration mới; đã có sẵn ${String(applied.size)}; tổng ${String(files.length)} file\n`,
  );
} finally {
  await sql.end();
}
