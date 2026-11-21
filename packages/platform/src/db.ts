import postgres from 'postgres';

export type Sql = ReturnType<typeof createDb>;

/** Pool có timeout tường minh (RES-03). Không có giá trị mặc định vô hạn. */
export function createDb(url: string) {
  return postgres(url, {
    max: 10,
    connect_timeout: 5,
    idle_timeout: 30,
    max_lifetime: 60 * 30,
    connection: { statement_timeout: 10_000, application_name: 'mac-platform' },
    onnotice: () => undefined,
  });
}

/** Port để tầng trên không phụ thuộc driver (LCK-01). */
export interface DatabaseProbe {
  ping(): Promise<void>;
  serverVersionNum(): Promise<number>;
}

export function createPostgresProbe(sql: Sql): DatabaseProbe {
  return {
    async ping() {
      await sql`select 1`;
    },
    async serverVersionNum() {
      const rows = await sql<{ v: number }[]>`select current_setting('server_version_num')::int as v`;
      const v = rows[0]?.v;
      if (v === undefined) throw new Error('không đọc được server_version_num');
      return v;
    },
  };
}
