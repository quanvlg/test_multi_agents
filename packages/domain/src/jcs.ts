/**
 * Canonical JSON theo RFC 8785 (JCS) và parser JSON nghiêm ngặt (spec §8.2).
 * Thuần: không I/O. Từ chối NaN/Infinity, undefined, object không thuần, phần tử thưa, và key trùng lặp.
 */

export class JcsError extends Error {
  override readonly name = 'JcsError';
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Chuỗi canonical RFC 8785 của một giá trị JSON. Key sắp xếp theo UTF-16 code units (mặc định của `sort()`). */
export function canonicalize(value: unknown): string {
  return serialize(value, '$');
}

function serialize(v: unknown, path: string): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'string':
      // JSON.stringify là đúng theo RFC 8785 §3.2.2.2 (escape tối thiểu, hex thường).
      return JSON.stringify(v);
    case 'number':
      if (!Number.isFinite(v)) throw new JcsError(`số không hữu hạn tại ${path}`);
      // Number → String dùng đúng quy tắc ECMAScript mà RFC 8785 §3.2.2.3 yêu cầu. -0 → "0".
      return Object.is(v, -0) ? '0' : String(v);
    case 'object': {
      if (Array.isArray(v)) {
        const parts: string[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!(i in v)) throw new JcsError(`mảng thưa tại ${path}[${String(i)}]`);
          parts.push(serialize(v[i], `${path}[${String(i)}]`));
        }
        return `[${parts.join(',')}]`;
      }
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new JcsError(`không phải object thuần tại ${path}`);
      const record = v as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const parts = keys.map((k) => {
        const child = record[k];
        if (child === undefined) throw new JcsError(`giá trị undefined tại ${path}.${k}`);
        return `${JSON.stringify(k)}:${serialize(child, `${path}.${k}`)}`;
      });
      return `{${parts.join(',')}}`;
    }
    default:
      throw new JcsError(`kiểu không hỗ trợ tại ${path}: ${typeof v}`);
  }
}

/**
 * Parse JSON từ chuỗi, từ chối key trùng lặp ở bất kỳ tầng nào (JSON.parse thì âm thầm lấy giá trị cuối).
 * Dùng cho dữ liệu nhận từ bên ngoài trước khi tính digest.
 */
export function parseStrictJson(text: string): JsonValue {
  const p = { s: text, i: 0 };
  skipWs(p);
  const value = parseValue(p);
  skipWs(p);
  if (p.i !== p.s.length) fail(p, 'dữ liệu thừa sau giá trị JSON');
  return value;
}

interface Cursor {
  s: string;
  i: number;
}

function fail(p: Cursor, msg: string): never {
  throw new JcsError(`JSON không hợp lệ tại ký tự ${String(p.i)}: ${msg}`);
}

function skipWs(p: Cursor): void {
  while (p.i < p.s.length && ' \t\n\r'.includes(p.s[p.i] ?? '\0')) p.i++;
}

function parseValue(p: Cursor): JsonValue {
  const c = p.s[p.i];
  if (c === '{') return parseObject(p);
  if (c === '[') return parseArray(p);
  if (c === '"') return parseString(p);
  if (c === 't') return literal(p, 'true', true);
  if (c === 'f') return literal(p, 'false', false);
  if (c === 'n') return literal(p, 'null', null);
  return parseNumber(p);
}

function literal<T extends JsonValue>(p: Cursor, word: string, value: T): T {
  if (p.s.startsWith(word, p.i)) {
    p.i += word.length;
    return value;
  }
  return fail(p, `mong đợi ${word}`);
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

function parseNumber(p: Cursor): number {
  NUMBER.lastIndex = p.i;
  const m = NUMBER.exec(p.s);
  if (!m) return fail(p, 'mong đợi giá trị');
  p.i += m[0].length;
  const n = Number(m[0]);
  if (!Number.isFinite(n)) fail(p, 'số ngoài phạm vi');
  return n;
}

function parseString(p: Cursor): string {
  const start = p.i;
  p.i++; // mở "
  while (p.i < p.s.length) {
    const c = p.s[p.i];
    if (c === '\\') {
      p.i += 2;
      continue;
    }
    if (c === '"') {
      p.i++;
      // JSON.parse giải mã escape; chuỗi đã được kiểm cú pháp ở bước trên.
      return JSON.parse(p.s.slice(start, p.i)) as string;
    }
    if (c !== undefined && c < ' ') fail(p, 'ký tự điều khiển chưa escape trong chuỗi');
    p.i++;
  }
  return fail(p, 'chuỗi chưa đóng');
}

function parseArray(p: Cursor): JsonValue[] {
  p.i++; // [
  const out: JsonValue[] = [];
  skipWs(p);
  if (p.s[p.i] === ']') {
    p.i++;
    return out;
  }
  for (;;) {
    skipWs(p);
    out.push(parseValue(p));
    skipWs(p);
    const c = p.s[p.i];
    p.i++;
    if (c === ']') return out;
    if (c !== ',') fail(p, 'mong đợi , hoặc ]');
  }
}

function parseObject(p: Cursor): { [key: string]: JsonValue } {
  p.i++; // {
  const out: { [key: string]: JsonValue } = {};
  skipWs(p);
  if (p.s[p.i] === '}') {
    p.i++;
    return out;
  }
  for (;;) {
    skipWs(p);
    if (p.s[p.i] !== '"') fail(p, 'mong đợi key chuỗi');
    const key = parseString(p);
    if (Object.prototype.hasOwnProperty.call(out, key)) fail(p, `key trùng lặp: ${key}`);
    skipWs(p);
    if (p.s[p.i] !== ':') fail(p, 'mong đợi :');
    p.i++;
    skipWs(p);
    // defineProperty để key "__proto__" không đổi prototype.
    Object.defineProperty(out, key, { value: parseValue(p), enumerable: true, writable: true, configurable: true });
    skipWs(p);
    const c = p.s[p.i];
    p.i++;
    if (c === '}') return out;
    if (c !== ',') fail(p, 'mong đợi , hoặc }');
  }
}

export interface ManifestArtifact {
  artifact_id: string;
  sha256: string;
  size_bytes: number;
  object_version: string;
}

/**
 * Manifest core (spec §8.2): danh sách artifact được sắp xếp tăng dần theo artifact_id,
 * trùng artifact_id bị từ chối. Trả về chuỗi JCS để băm.
 */
export function canonicalManifestCore(
  core: { artifacts: readonly ManifestArtifact[] } & Record<string, unknown>,
): string {
  const ids = core.artifacts.map((a) => a.artifact_id);
  if (new Set(ids).size !== ids.length) throw new JcsError('artifact_id trùng lặp trong manifest');
  const sorted = [...core.artifacts].sort((a, b) =>
    a.artifact_id < b.artifact_id ? -1 : a.artifact_id > b.artifact_id ? 1 : 0,
  );
  return canonicalize({ ...core, artifacts: sorted });
}
