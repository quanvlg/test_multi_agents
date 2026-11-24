import { describe, expect, it } from 'vitest';
import { JcsError, canonicalManifestCore, canonicalize, parseStrictJson } from '../src/jcs.js';

describe('JCS RFC 8785 (spec §8.2, T19)', () => {
  it('sắp xếp key và bỏ khoảng trắng', () => {
    expect(canonicalize({ b: 1, a: [true, null], c: { z: 'x', y: 'é' } })).toBe(
      '{"a":[true,null],"b":1,"c":{"y":"é","z":"x"}}',
    );
  });

  it('thứ tự key đầu vào không đổi kết quả (T19)', () => {
    const one = canonicalize({ x: 1, y: { p: 2, q: 3 } });
    const two = canonicalize({ y: { q: 3, p: 2 }, x: 1 });
    expect(one).toBe(two);
  });

  it('số theo quy tắc ECMAScript: vector RFC 8785 §3.2.2.3', () => {
    expect(canonicalize([Number('333333333.33333329'), 1e30, 4.5, 0.002, 1e-27])).toBe(
      '[333333333.3333333,1e+30,4.5,0.002,1e-27]',
    );
    expect(canonicalize(-0)).toBe('0');
  });

  it('sắp xếp key theo UTF-16 code unit: emoji (surrogate D83D) đứng trước U+FB33', () => {
    const out = canonicalize({ דּ: 1, '\u{1F600}': 2 });
    expect(out).toBe('{"\u{1F600}":2,"דּ":1}');
  });

  it('từ chối NaN, Infinity, undefined và object không thuần', () => {
    expect(() => canonicalize(Number.NaN)).toThrow(JcsError);
    expect(() => canonicalize(Number.POSITIVE_INFINITY)).toThrow(JcsError);
    expect(() => canonicalize({ a: undefined })).toThrow(JcsError);
    expect(() => canonicalize(new Date(0))).toThrow(JcsError);
  });
});

describe('parseStrictJson', () => {
  it('chấp nhận JSON hợp lệ và giải mã escape', () => {
    expect(parseStrictJson('{"a":[1,-2.5e3,"\\u00e9"],"b":null}')).toEqual({ a: [1, -2500, 'é'], b: null });
  });

  it('từ chối key trùng lặp ở tầng gốc và tầng lồng (T19)', () => {
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(JcsError);
    expect(() => parseStrictJson('{"o":{"k":1,"k":1}}')).toThrow(/trùng lặp/);
  });

  it('từ chối NaN, Infinity, số đứng đầu 0, dữ liệu thừa', () => {
    expect(() => parseStrictJson('NaN')).toThrow(JcsError);
    expect(() => parseStrictJson('{"a":Infinity}')).toThrow(JcsError);
    expect(() => parseStrictJson('01')).toThrow(JcsError);
    expect(() => parseStrictJson('1 2')).toThrow(JcsError);
  });

  it('key "__proto__" là key thường, không đổi prototype', () => {
    const v = parseStrictJson('{"__proto__":{"x":1}}') as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toEqual(['__proto__']);
  });
});

describe('canonicalManifestCore', () => {
  const a = { artifact_id: 'a-2', sha256: 'f'.repeat(64), size_bytes: 3, object_version: 'v1' };
  const b = { artifact_id: 'a-1', sha256: '0'.repeat(64), size_bytes: 9, object_version: 'v2' };

  it('thứ tự artifact đầu vào không đổi chuỗi (T19)', () => {
    expect(canonicalManifestCore({ handoff: 'h', artifacts: [a, b] })).toBe(
      canonicalManifestCore({ handoff: 'h', artifacts: [b, a] }),
    );
  });

  it('artifact_id trùng bị từ chối', () => {
    expect(() => canonicalManifestCore({ artifacts: [a, { ...b, artifact_id: 'a-2' }] })).toThrow(/trùng/);
  });
});
