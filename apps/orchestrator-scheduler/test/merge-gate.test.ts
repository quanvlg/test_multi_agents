import { describe, expect, it } from 'vitest';
import { mergeGate, type RunFact } from '../src/merge-gate.js';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const CI = '.github/workflows/ci.yml';
const run = (over: Partial<RunFact> & { id: number }): RunFact => ({
  path: CI,
  headSha: HEAD,
  status: 'completed',
  conclusion: 'success',
  ...over,
});

describe('mergeGate (T24)', () => {
  it('head đổi sau khi check xanh: chặn', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: OLD,
      runs: [run({ id: 1, headSha: OLD })],
      requiredPaths: [CI],
    });
    expect(r).toEqual({ ok: false, reason: 'head_changed' });
  });

  it('check xanh trên head cũ không tính cho head mới (run của head khác bị bỏ qua)', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: HEAD,
      runs: [run({ id: 1, headSha: OLD })],
      requiredPaths: [CI],
    });
    expect(r).toEqual({ ok: false, reason: 'required_run_missing' });
  });

  it('run đang chạy: chặn', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: HEAD,
      runs: [run({ id: 1, status: 'in_progress', conclusion: null })],
      requiredPaths: [CI],
    });
    expect(r).toEqual({ ok: false, reason: 'required_run_not_successful' });
  });

  it('run mới nhất thất bại dù run cũ xanh: chặn (lấy run mới nhất)', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: HEAD,
      runs: [run({ id: 1 }), run({ id: 2, conclusion: 'failure' })],
      requiredPaths: [CI],
    });
    expect(r).toEqual({ ok: false, reason: 'required_run_not_successful' });
  });

  it('thiếu một workflow bắt buộc: chặn', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: HEAD,
      runs: [run({ id: 1 })],
      requiredPaths: [CI, '.github/workflows/e2.yml'],
    });
    expect(r).toEqual({ ok: false, reason: 'required_run_missing' });
  });

  it('không khai báo workflow bắt buộc nào: chặn (fail-closed)', () => {
    expect(mergeGate({ expectedHeadSha: HEAD, prHeadSha: HEAD, runs: [run({ id: 1 })], requiredPaths: [] })).toEqual({
      ok: false,
      reason: 'required_run_missing',
    });
  });

  it('head khớp, run mới nhất xanh: cho qua', () => {
    const r = mergeGate({
      expectedHeadSha: HEAD,
      prHeadSha: HEAD,
      runs: [run({ id: 1, conclusion: 'failure' }), run({ id: 2 })],
      requiredPaths: [CI],
    });
    expect(r).toEqual({ ok: true });
  });
});
