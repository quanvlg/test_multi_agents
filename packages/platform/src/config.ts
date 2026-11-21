import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  SCHEDULER_PORT: z.coerce.number().int().min(1).max(65535).default(8788),
  WORKER_OS_TYPE: z.enum(['windows', 'macos', 'linux']).default('windows'),
  /** Trần token ngày (tùy chọn). Không đặt = không giới hạn token; trần USD ngày vẫn áp dụng. */
  DAILY_TOKEN_CAP: z.coerce.number().int().positive().optional(),
  /** Trần chi phí ngày theo USD. Mặc định 2 USD (quyết định Owner). */
  DAILY_COST_CAP_USD: z.coerce.number().positive().default(2),
  /** Trần chi phí một attempt theo USD. Mặc định 0,25 USD (quyết định Owner). */
  ATTEMPT_COST_CAP_USD: z.coerce.number().positive().default(0.25),
});

export type Config = z.infer<typeof schema>;

/** Lỗi cấu hình: liệt kê biến sai, KHÔNG in giá trị (có thể là credential). */
export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Cấu hình không hợp lệ: ${issues.join('; ')}`);
    this.name = 'ConfigError';
  }
}

/** Validate toàn bộ env khi khởi động; thiếu hoặc sai thì dừng ngay (DEP-02). */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(issues);
  }
  return result.data;
}
