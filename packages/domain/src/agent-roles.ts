/**
 * Vai trò agent và trần token theo attempt (quyết định của Owner, 2026-11-21).
 * Trần lấy cận trên của khoảng đề xuất để giữ chỗ không bao giờ thiếu so với mức cho phép.
 */
export const AGENT_ROLES = ['planner', 'architect', 'coder', 'reviewer', 'tester', 'debugger'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const TOKEN_RANGE_BY_ROLE: Readonly<Record<AgentRole, { min: number; max: number }>> = {
  planner: { min: 8_000, max: 16_000 },
  architect: { min: 12_000, max: 20_000 },
  coder: { min: 8_000, max: 16_000 },
  reviewer: { min: 6_000, max: 12_000 },
  tester: { min: 4_000, max: 8_000 },
  debugger: { min: 8_000, max: 16_000 },
};

/** Trần token giữ chỗ cho một attempt của vai trò này. */
export function attemptTokenCap(role: AgentRole): number {
  return TOKEN_RANGE_BY_ROLE[role].max;
}
