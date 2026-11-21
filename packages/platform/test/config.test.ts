import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '@mac/platform';

const valid = { DATABASE_URL: 'postgres://app:pw@127.0.0.1:55432/platform' };

describe('loadConfig (DEP-02)', () => {
  it('áp dụng mặc định khi env tối thiểu', () => {
    const c = loadConfig(valid);
    expect(c.API_PORT).toBe(8787);
    expect(c.WORKER_OS_TYPE).toBe('windows');
  });

  it('thiếu DATABASE_URL thì dừng với ConfigError', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  it('báo tên biến sai nhưng không in giá trị (có thể là credential)', () => {
    try {
      loadConfig({ DATABASE_URL: 'mysql://user:TOPSECRET@h/db' });
      expect.fail('phải ném lỗi');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as Error).message;
      expect(msg).toContain('DATABASE_URL');
      expect(msg).not.toContain('TOPSECRET');
    }
  });

  it('từ chối WORKER_OS_TYPE ngoài ba OS được hỗ trợ (WRK-03)', () => {
    expect(() => loadConfig({ ...valid, WORKER_OS_TYPE: 'freebsd' })).toThrow(ConfigError);
    expect(loadConfig({ ...valid, WORKER_OS_TYPE: 'macos' }).WORKER_OS_TYPE).toBe('macos');
  });

  it('trần ngày 2 USD và trần attempt 0,25 USD là mặc định; trần token ngày không đặt là không giới hạn', () => {
    const c = loadConfig(valid);
    expect(c.DAILY_COST_CAP_USD).toBe(2);
    expect(c.ATTEMPT_COST_CAP_USD).toBe(0.25);
    expect(c.DAILY_TOKEN_CAP).toBeUndefined();
    expect(loadConfig({ ...valid, DAILY_TOKEN_CAP: '5000' }).DAILY_TOKEN_CAP).toBe(5000);
  });
});
