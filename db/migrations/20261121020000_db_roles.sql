-- migrate:up
-- Vai trò DB theo spec v2.10 §6.4 (S2-1). Ba nhóm vai trò, đều NOLOGIN; tài khoản đăng nhập
-- do Operator tạo ngoài migration và gán vào vai trò tương ứng (CREATE ROLE svc LOGIN IN ROLE app_rw).
--   migrator:      sở hữu mọi bảng, chỉ chạy migration, không dùng lúc runtime.
--   app_rw:        runtime của control plane. SELECT/INSERT/UPDATE bảng trạng thái;
--                  chỉ SELECT/INSERT trên 7 bảng append-only; không DELETE, TRUNCATE, ALTER, CREATE.
--   retention_job: chỉ DELETE outbox_events (đã delivered) và artifacts (không legal_hold).
--                  Điều kiện dòng được cưỡng chế bằng RLS, không chỉ bằng quyền bảng.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN CREATE ROLE migrator NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN CREATE ROLE app_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retention_job') THEN CREATE ROLE retention_job NOLOGIN; END IF;
END $$;

-- Quyền sở hữu: migrator sở hữu mọi bảng. Vai trò runtime không sở hữu bảng nên không ALTER được.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE %I OWNER TO migrator', r.tablename);
  END LOOP;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_rw, retention_job;

-- app_rw: đọc, ghi trên bảng trạng thái. Không DELETE, TRUNCATE, ALTER.
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO app_rw;
REVOKE ALL ON schema_migrations FROM app_rw;
REVOKE UPDATE ON approval_decisions, approval_invalidations, task_revisions, execution_inputs,
                 domain_events, audit_logs, policy_versions FROM app_rw;

-- retention_job: chỉ đọc và xóa hai bảng được phép.
GRANT SELECT, DELETE ON outbox_events, artifacts TO retention_job;

-- RLS cho hai bảng có điều kiện xóa. Chủ sở hữu (migrator) không bị ràng buộc bởi RLS.
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_rw_all ON outbox_events FOR ALL TO app_rw USING (true) WITH CHECK (true);
CREATE POLICY retention_read ON outbox_events FOR SELECT TO retention_job USING (true);
CREATE POLICY retention_delete_delivered ON outbox_events FOR DELETE TO retention_job
  USING (delivery_state = 'delivered');

CREATE POLICY app_rw_all ON artifacts FOR ALL TO app_rw USING (true) WITH CHECK (true);
CREATE POLICY retention_read ON artifacts FOR SELECT TO retention_job USING (true);
CREATE POLICY retention_delete_unheld ON artifacts FOR DELETE TO retention_job
  USING (legal_hold = false);

-- migrate:down
DROP POLICY IF EXISTS retention_delete_unheld ON artifacts;
DROP POLICY IF EXISTS retention_read ON artifacts;
DROP POLICY IF EXISTS app_rw_all ON artifacts;
DROP POLICY IF EXISTS retention_delete_delivered ON outbox_events;
DROP POLICY IF EXISTS retention_read ON outbox_events;
DROP POLICY IF EXISTS app_rw_all ON outbox_events;
ALTER TABLE artifacts DISABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events DISABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_rw, retention_job;
REVOKE USAGE ON SCHEMA public FROM app_rw, retention_job;
GRANT CREATE ON SCHEMA public TO PUBLIC;

-- Trả quyền sở hữu về người chạy migration CHO DATABASE NÀY. Vai trò là đối tượng cấp cụm nên
-- KHÔNG xóa ở đây: có thể còn database khác (ví dụ platform và platform_conc) đang dùng chúng.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
    EXECUTE format('REASSIGN OWNED BY migrator TO %I', current_user);
  END IF;
END $$;
