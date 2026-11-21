-- migrate:up
-- Chi tiêu đã quyết toán theo cửa sổ ngân sách (D16: trần ngày 2 USD cộng dồn qua mọi attempt).
-- Trước đây project_budgets chỉ có reserved_*, nên sau khi attempt xong trần không cộng dồn được.
-- Ràng buộc mới ở DB: reserved + spent không vượt trần của cửa sổ.
ALTER TABLE project_budgets
  ADD COLUMN spent_tokens bigint NOT NULL DEFAULT 0 CHECK (spent_tokens >= 0),
  ADD COLUMN spent_cost_micros bigint NOT NULL DEFAULT 0 CHECK (spent_cost_micros >= 0),
  ADD CONSTRAINT budget_tokens_cap CHECK (reserved_tokens + spent_tokens <= max_tokens),
  ADD CONSTRAINT budget_cost_cap CHECK (reserved_cost_micros + spent_cost_micros <= max_cost_micros);

-- migrate:down
ALTER TABLE project_budgets
  DROP CONSTRAINT IF EXISTS budget_cost_cap,
  DROP CONSTRAINT IF EXISTS budget_tokens_cap,
  DROP COLUMN IF EXISTS spent_cost_micros,
  DROP COLUMN IF EXISTS spent_tokens;
