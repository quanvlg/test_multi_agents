/** Ranh giới kiến trúc (AGENTS.md MNT-02, MSR-02, WRK-01). Vi phạm = lỗi CI. */
module.exports = {
  forbidden: [
    {
      name: 'domain-is-pure',
      comment: 'packages/domain không import gì ngoài chính nó (MNT-02).',
      severity: 'error',
      from: { path: '^packages/domain/src/' },
      to: { pathNot: '^packages/domain/' },
    },
    {
      name: 'apps-use-packages-not-internals',
      comment: 'Ứng dụng chỉ import packages/* hoặc chính module của mình, không import chéo (MSR-02).',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'worker-os-adapters-only-via-composition-root',
      comment: 'Adapter theo OS chỉ được nạp từ composition root (WRK-01).',
      severity: 'error',
      from: { pathNot: '^apps/worker-supervisor/src/(composition-root|adapters/worker-[a-z]+/)' },
      to: { path: '^apps/worker-supervisor/src/adapters/worker-(windows|macos|linux)/' },
    },
    {
      name: 'platform-not-depend-on-apps',
      comment: 'packages/platform không phụ thuộc ứng dụng.',
      severity: 'error',
      from: { path: '^packages/platform/' },
      to: { path: '^apps/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};
