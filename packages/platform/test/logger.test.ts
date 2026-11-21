import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@mac/platform';

function capture() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('logger (SEC-13, OPS-02)', () => {
  it('che Authorization và credential, giữ các trường bắt buộc', () => {
    const out = capture();
    const log = createLogger({ service: 'test', version: '0.0.0', level: 'info', destination: out.stream });
    log.info({ headers: { authorization: 'Bearer abc123' }, credential: 'sekret-xyz', trace_id: 't1' }, 'request');
    const [line] = out.lines();
    expect(JSON.stringify(line)).not.toContain('abc123');
    expect(JSON.stringify(line)).not.toContain('sekret-xyz');
    expect(line).toMatchObject({ service: 'test', version: '0.0.0', msg: 'request', trace_id: 't1' });
    expect(typeof line?.['time']).toBe('string');
  });
});
