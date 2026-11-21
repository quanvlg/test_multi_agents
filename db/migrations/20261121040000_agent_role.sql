-- migrate:up
-- Vai trò agent của task: quyết định trần token giữ chỗ cho attempt (bảng trần theo vai trò, Owner duyệt 2026-11-21).
ALTER TABLE tasks
  ADD COLUMN agent_role text NOT NULL DEFAULT 'coder'
    CHECK (agent_role IN ('planner', 'architect', 'coder', 'reviewer', 'tester', 'debugger'));

-- migrate:down
ALTER TABLE tasks DROP COLUMN IF EXISTS agent_role;
