-- Lược đồ lõi theo spec v2.10 §6.4 (PostgreSQL 17).
-- Nguồn: multi_agent_coding_platform_v2_10_specification.md, mục 6.4, nguyên văn, không sửa logic.
-- Khác v2.9: os_type gồm 'macos' (D21).

-- migrate:up
-- ============================================================================
-- 0. CONTROL EPOCH (nguồn sự thật cho epoch hiện hành — mới ở v2.9)
-- ============================================================================
CREATE TABLE control_epochs (
  id uuid PRIMARY KEY,
  reason text NOT NULL CHECK (reason IN ('bootstrap','backup_restore','security_reset')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE system_state (
  id integer PRIMARY KEY CHECK (id = 1),
  current_epoch uuid NOT NULL REFERENCES control_epochs(id),
  claims_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ============================================================================
-- 1. CORE CAPACITY, WORKERS, PROJECTS & REPOSITORIES
-- ============================================================================
CREATE TABLE projects (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('active','paused','archived')),
  concurrency_limit integer NOT NULL CHECK (concurrency_limit > 0),
  active_count integer NOT NULL DEFAULT 0 CHECK (active_count >= 0),
  last_claimed_at timestamptz,                       -- v2.9: round-robin công bằng giữa project
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (active_count <= concurrency_limit)
);

CREATE TABLE repositories (                           -- v2.9: v2.8 tham chiếu repository_id nhưng không có bảng
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  remote_url_ref text NOT NULL,                       -- reference, không phải URL chứa credential
  default_branch text NOT NULL,
  required_trust_mode text NOT NULL CHECK (required_trust_mode IN ('trusted-host','isolated-vm')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, id)
);

CREATE TABLE global_capacity (
  id integer PRIMARY KEY CHECK (id = 1),
  capacity_limit integer NOT NULL CHECK (capacity_limit > 0),
  active_count integer NOT NULL DEFAULT 0 CHECK (active_count >= 0),
  CHECK (active_count <= capacity_limit)
);

CREATE TABLE workers (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  os_type text NOT NULL CHECK (os_type IN ('windows','macos','linux')),
  status text NOT NULL CHECK (status IN ('active','draining','quarantined','disabled')),
  trust_mode text NOT NULL CHECK (trust_mode IN ('trusted-host','isolated-vm')),
  -- v2.9: phiên bản runtime do Supervisor báo khi register; dùng để khớp compatibility tuple
  cli_name text,
  cli_version text,
  adapter_version text,
  runtime_reported_at timestamptz,
  concurrency_limit integer NOT NULL DEFAULT 1 CHECK (concurrency_limit BETWEEN 1 AND 4), -- MVP cấu hình = 1 qua D08
  active_count integer NOT NULL DEFAULT 0 CHECK (active_count >= 0),
  last_heartbeat_at timestamptz,
  CHECK (active_count <= concurrency_limit),
  CHECK (status <> 'active' OR (cli_name IS NOT NULL AND cli_version IS NOT NULL AND adapter_version IS NOT NULL))
);

CREATE TABLE worker_credentials (
  id uuid PRIMARY KEY,
  worker_id uuid NOT NULL REFERENCES workers(id),
  control_epoch uuid NOT NULL REFERENCES control_epochs(id), -- v2.9: credential gắn epoch, restore => vô hiệu
  verifier_hash text NOT NULL CHECK (verifier_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > issued_at)
);

CREATE TABLE project_worker_grants (
  project_id uuid NOT NULL REFERENCES projects(id),
  worker_id uuid NOT NULL REFERENCES workers(id),
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, worker_id)
);

-- ============================================================================
-- 2. IAM, POLICY, BUDGET & COMPATIBILITY PROFILES
-- ============================================================================
CREATE TABLE project_memberships (
  project_id uuid NOT NULL REFERENCES projects(id),
  actor_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('owner','boss','operator')),
  permission text NOT NULL CHECK (permission IN ('read','plan','review','manage_policy','approve_risk')),
  enabled boolean NOT NULL DEFAULT true,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, actor_id, permission),
  CHECK (permission <> 'approve_risk' OR actor_type = 'owner')   -- v2.9: Boss không bao giờ có approve_risk
);

CREATE TABLE policy_versions (
  project_id uuid NOT NULL REFERENCES projects(id),
  version integer NOT NULL CHECK (version > 0),
  policy_doc jsonb NOT NULL,
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, version)
);

CREATE TABLE project_budgets (                        -- v2.9: v2.8 kiểm "budget đủ" nhưng không có bảng hạn mức
  project_id uuid NOT NULL REFERENCES projects(id),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  max_tokens bigint NOT NULL CHECK (max_tokens > 0),
  max_cost_micros bigint NOT NULL CHECK (max_cost_micros >= 0),
  reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  reserved_cost_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_cost_micros >= 0),
  PRIMARY KEY (project_id, window_start),
  CHECK (window_end > window_start),
  CHECK (reserved_tokens <= max_tokens),
  CHECK (reserved_cost_micros <= max_cost_micros)
);

CREATE TABLE compatibility_profiles (
  id uuid PRIMARY KEY,
  tuple_digest text NOT NULL UNIQUE CHECK (tuple_digest ~ '^[0-9a-f]{64}$'),
  os_type text NOT NULL CHECK (os_type IN ('windows','macos','linux')),
  cli_name text NOT NULL,
  cli_version text NOT NULL,
  adapter_version text NOT NULL,
  omniroute_version text NOT NULL,
  omniroute_config_digest text NOT NULL CHECK (omniroute_config_digest ~ '^[0-9a-f]{64}$'),
  model_profile_id text NOT NULL,
  cases_passed integer NOT NULL CHECK (cases_passed BETWEEN 0 AND 20),
  status text NOT NULL CHECK (status IN ('eligible','expired','revoked')),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  verified_by uuid NOT NULL,
  evidence_uri text NOT NULL,
  CHECK (valid_until > valid_from AND valid_until <= valid_from + interval '30 days'),
  CHECK (status <> 'eligible' OR cases_passed = 20)  -- v2.9: không thể eligible nếu chưa pass đủ 20 case
);

-- ============================================================================
-- 3. TASKS, REVISIONS, IMMUTABLE EXECUTION INPUTS & DAG
-- ============================================================================
CREATE TABLE tasks (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  repository_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN (
    'draft','ready','executing','handoff_pending','in_review','changes_requested',
    'approved','integration_queued','integrating','retry_wait','blocked',
    'cancel_requested','cancelled','done')),
  risk_level text NOT NULL CHECK (risk_level IN ('low','medium','high','critical')),
  is_code_task boolean NOT NULL DEFAULT true,
  model_profile_id text NOT NULL,
  state_version bigint NOT NULL DEFAULT 0 CHECK (state_version >= 0),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  next_retry_at timestamptz,
  ready_at timestamptz,                               -- v2.9: mốc tính aging
  current_revision integer,
  current_input_id uuid,
  current_attempt_id uuid,
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id, repository_id) REFERENCES repositories(project_id, id),
  CHECK (attempt_count <= max_attempts),
  CHECK (status <> 'retry_wait' OR next_retry_at IS NOT NULL),
  CHECK (status <> 'ready' OR (ready_at IS NOT NULL AND current_revision IS NOT NULL AND current_input_id IS NOT NULL)),
  -- v2.9: critical nằm ngoài tự động hóa MVP — DB chặn luôn, không chỉ dựa vào claim query
  CHECK (risk_level <> 'critical' OR status IN ('draft','blocked','cancelled'))
);

CREATE TABLE task_revisions (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  policy_version integer NOT NULL,
  specification jsonb NOT NULL,   -- goal, scope_paths, protected_paths, acceptance_criteria, profiles
  plan_digest text NOT NULL CHECK (plan_digest ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, task_id, revision),
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id),
  FOREIGN KEY (project_id, policy_version) REFERENCES policy_versions(project_id, version),
  CHECK (specification ? 'scope_paths' AND specification ? 'protected_paths' AND specification ? 'acceptance_criteria')
);

CREATE TABLE execution_inputs (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision integer NOT NULL,
  repository_id uuid NOT NULL,
  base_commit text NOT NULL CHECK (base_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  dependency_snapshot jsonb NOT NULL,
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  pinned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, task_id, id),
  UNIQUE (project_id, task_id, revision, id),
  FOREIGN KEY (project_id, task_id, revision)
    REFERENCES task_revisions(project_id, task_id, revision),
  FOREIGN KEY (project_id, repository_id) REFERENCES repositories(project_id, id)
);

ALTER TABLE tasks ADD CONSTRAINT current_revision_fk
  FOREIGN KEY (project_id, id, current_revision)
  REFERENCES task_revisions(project_id, task_id, revision)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE tasks ADD CONSTRAINT current_input_fk
  FOREIGN KEY (project_id, id, current_revision, current_input_id)   -- v2.9: 4 cột, input phải thuộc đúng revision hiện hành
  REFERENCES execution_inputs(project_id, task_id, revision, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE task_dependencies (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  depends_on_task_id uuid NOT NULL,
  PRIMARY KEY (project_id, task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id),
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id),
  FOREIGN KEY (project_id, depends_on_task_id) REFERENCES tasks(project_id, id)
);

CREATE INDEX tasks_ready_idx ON tasks(project_id, priority DESC, ready_at ASC, id ASC)
  WHERE status = 'ready';

-- ============================================================================
-- 4. ATTEMPTS, LEASES & CAPACITY RESERVATIONS
-- ============================================================================
CREATE TABLE task_attempts (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision integer NOT NULL,
  execution_input_id uuid NOT NULL,
  worker_id uuid NOT NULL REFERENCES workers(id),
  generation bigint NOT NULL CHECK (generation > 0),
  control_epoch uuid NOT NULL REFERENCES control_epochs(id),
  state text NOT NULL CHECK (state IN (
    'claimed','starting','running','succeeded','failed','revoked','expired')),
  process_state text NOT NULL CHECK (process_state IN (
    'not_started','alive','stop_requested','stopped','unknown')),
  stop_proof_ref text,
  started_at timestamptz,
  ended_at timestamptz,
  UNIQUE (task_id, generation),
  UNIQUE (project_id, task_id, id),
  UNIQUE (project_id, task_id, id, worker_id, generation, control_epoch),
  FOREIGN KEY (project_id, task_id, revision, execution_input_id)
    REFERENCES execution_inputs(project_id, task_id, revision, id),
  CHECK (process_state <> 'stopped' OR stop_proof_ref IS NOT NULL),           -- v2.9: không có proof thì không 'stopped'
  CHECK (state NOT IN ('succeeded','failed','revoked','expired') OR ended_at IS NOT NULL)
);

ALTER TABLE tasks ADD CONSTRAINT current_attempt_fk
  FOREIGN KEY (project_id, id, current_attempt_id)
  REFERENCES task_attempts(project_id, task_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE task_leases (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  attempt_id uuid NOT NULL UNIQUE,
  worker_id uuid NOT NULL,
  generation bigint NOT NULL,
  control_epoch uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active','completed','revoked','expired')),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > issued_at),
  UNIQUE (task_id, generation),
  FOREIGN KEY (project_id, task_id, attempt_id, worker_id, generation, control_epoch)
    REFERENCES task_attempts(project_id, task_id, id, worker_id, generation, control_epoch)
);

CREATE UNIQUE INDEX one_active_lease_per_task ON task_leases(task_id)
  WHERE state = 'active';
CREATE INDEX lease_expiry_scan ON task_leases(expires_at) WHERE state = 'active';

CREATE TABLE capacity_reservations (
  attempt_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  generation bigint NOT NULL,
  control_epoch uuid NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  release_reason text CHECK (release_reason IN ('handoff','failure','expiry','cancel','revoke','reconcile')),
  CHECK ((released_at IS NULL) = (release_reason IS NULL)),
  FOREIGN KEY (project_id, task_id, attempt_id, worker_id, generation, control_epoch)
    REFERENCES task_attempts(project_id, task_id, id, worker_id, generation, control_epoch)
);

-- MVP (D08 = 1): DB bảo đảm trực tiếp 1 slot mở mỗi worker. Khi nâng D08 > 1, migration thay bằng
-- index thường và dựa vào CHECK workers.active_count <= concurrency_limit + test đối soát counter.
CREATE UNIQUE INDEX one_worker_slot ON capacity_reservations(worker_id) WHERE released_at IS NULL;

-- ============================================================================
-- 5. HANDOFFS, ARTIFACTS, APPROVALS, INTEGRATION & BUDGET
-- ============================================================================
CREATE TABLE handoffs (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision integer NOT NULL,
  attempt_id uuid NOT NULL UNIQUE,
  head_commit text NOT NULL CHECK (head_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  base_commit text NOT NULL CHECK (base_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  manifest_object_key text NOT NULL,
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  validation_state text NOT NULL CHECK (validation_state IN ('pending','valid','rejected')),
  rejection_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, task_id, id),
  FOREIGN KEY (project_id, task_id, attempt_id)
    REFERENCES task_attempts(project_id, task_id, id),
  FOREIGN KEY (project_id, task_id, revision)
    REFERENCES task_revisions(project_id, task_id, revision),
  CHECK ((validation_state = 'rejected') = (rejection_code IS NOT NULL))
);

CREATE TABLE artifacts (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,                              -- v2.9
  handoff_id uuid NOT NULL,
  storage_key text NOT NULL UNIQUE,
  object_version text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  media_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('finalized','quarantined','tombstoned')),
  legal_hold boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- v2.9: composite FK thay cho 2 FK đơn của v2.8 (v2.8 cho phép artifact project B trỏ handoff project A)
  FOREIGN KEY (project_id, task_id, handoff_id)
    REFERENCES handoffs(project_id, task_id, id) ON DELETE RESTRICT
);

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision integer NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('execution_authorization','result_acceptance','integration_authorization')),
  subject_digest text NOT NULL CHECK (subject_digest ~ '^[0-9a-f]{64}$'),
  required_role text NOT NULL CHECK (required_role IN ('boss','owner')),
  requested_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, id),
  UNIQUE (project_id, id, subject_digest),             -- v2.9: đích cho FK digest của decision
  FOREIGN KEY (project_id, task_id, revision)
    REFERENCES task_revisions(project_id, task_id, revision),
  CHECK (purpose <> 'execution_authorization' OR required_role = 'owner'),
  CHECK (expires_at > created_at)
);

-- Append-only (trigger ở mục 7 + role chỉ có INSERT/SELECT)
CREATE TABLE approval_decisions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  approval_request_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('boss','owner')),
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  subject_digest text NOT NULL CHECK (subject_digest ~ '^[0-9a-f]{64}$'),
  nonce text NOT NULL UNIQUE,
  reason text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (approval_request_id, actor_id),
  UNIQUE (project_id, id),
  -- v2.9: DB bảo đảm decision ký đúng digest của request (v2.8 chỉ kiểm ở tầng ứng dụng)
  FOREIGN KEY (project_id, approval_request_id, subject_digest)
    REFERENCES approval_requests(project_id, id, subject_digest) ON DELETE RESTRICT
);

CREATE TABLE approval_invalidations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  approval_decision_id uuid NOT NULL UNIQUE,
  reason text NOT NULL CHECK (reason IN ('revision_changed','base_changed','head_changed','policy_changed','expired','manual')),
  new_subject_digest text CHECK (new_subject_digest ~ '^[0-9a-f]{64}$'),
  invalidated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (project_id, approval_decision_id)
    REFERENCES approval_decisions(project_id, id) ON DELETE RESTRICT
);

CREATE TABLE integration_runs (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  handoff_id uuid NOT NULL,
  result_digest text NOT NULL CHECK (result_digest ~ '^[0-9a-f]{64}$'),
  external_intent_key text NOT NULL UNIQUE,
  pr_number text,
  head_commit text NOT NULL CHECK (head_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  target_branch text NOT NULL,
  merge_method text CHECK (merge_method IN ('merge','squash','rebase')),
  resulting_commit text CHECK (resulting_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  e2_check_run_ref text,
  state text NOT NULL CHECK (state IN ('queued','pr_opened','checks_pending','merged','blocked','cancelled')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (project_id, task_id, handoff_id)
    REFERENCES handoffs(project_id, task_id, id),
  -- v2.9: 'merged' bắt buộc đủ provenance (INV12)
  CHECK (state <> 'merged' OR (pr_number IS NOT NULL AND merge_method IS NOT NULL
                               AND resulting_commit IS NOT NULL AND e2_check_run_ref IS NOT NULL))
);

CREATE UNIQUE INDEX one_open_integration_per_task ON integration_runs(task_id)
  WHERE state IN ('queued','pr_opened','checks_pending');

CREATE TABLE budget_reservations (
  attempt_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,                              -- v2.9
  budget_window_start timestamptz NOT NULL,
  max_tokens bigint NOT NULL CHECK (max_tokens > 0),
  max_cost_micros bigint NOT NULL CHECK (max_cost_micros >= 0),
  settled_tokens bigint CHECK (settled_tokens >= 0),
  settled_cost_micros bigint CHECK (settled_cost_micros >= 0),
  status text NOT NULL CHECK (status IN ('reserved','settled','released')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (project_id, task_id, attempt_id)
    REFERENCES task_attempts(project_id, task_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, budget_window_start)
    REFERENCES project_budgets(project_id, window_start),
  CHECK (status <> 'settled' OR (settled_tokens IS NOT NULL AND settled_cost_micros IS NOT NULL))
);

CREATE TABLE model_invocations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,                              -- v2.9
  attempt_id uuid NOT NULL,
  request_id text NOT NULL UNIQUE,
  provider text NOT NULL,
  model_name text NOT NULL,
  usage_known boolean NOT NULL,
  prompt_tokens bigint NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens bigint NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  cost_micros bigint CHECK (cost_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (project_id, task_id, attempt_id)
    REFERENCES task_attempts(project_id, task_id, id) ON DELETE RESTRICT
);

-- ============================================================================
-- 6. EVENTS, AUDIT, OUTBOX & IDEMPOTENCY
-- ============================================================================
CREATE TABLE domain_events (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  type text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, task_id, sequence),
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id)
);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  project_id uuid REFERENCES projects(id),
  actor_id uuid NOT NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('owner','boss','worker','integration_service','scheduler','operator')),
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  correlation_id text NOT NULL,
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE outbox_events (
  event_id uuid PRIMARY KEY REFERENCES domain_events(id),
  delivery_state text NOT NULL CHECK (delivery_state IN ('pending','inflight','delivered','dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL,
  visibility_until timestamptz,
  delivered_at timestamptz,
  last_error_code text,
  CHECK ((delivery_state = 'delivered') = (delivered_at IS NOT NULL)),
  CHECK (delivery_state <> 'inflight' OR visibility_until IS NOT NULL)
);

CREATE INDEX outbox_due ON outbox_events(next_attempt_at)
  WHERE delivery_state IN ('pending','inflight');

CREATE TABLE idempotency_keys (
  actor_id uuid NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response_status integer NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (actor_id, operation, key),
  CHECK (expires_at > created_at)
);

-- ============================================================================
-- 7. APPEND-ONLY ENFORCEMENT (v2.9 — DB tự chặn, không chỉ dựa vào role)
-- ============================================================================
CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: % is forbidden', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER approval_decisions_append_only BEFORE UPDATE OR DELETE ON approval_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER approval_invalidations_append_only BEFORE UPDATE OR DELETE ON approval_invalidations
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER task_revisions_append_only BEFORE UPDATE OR DELETE ON task_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER execution_inputs_append_only BEFORE UPDATE OR DELETE ON execution_inputs
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER domain_events_append_only BEFORE UPDATE OR DELETE ON domain_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER policy_versions_append_only BEFORE UPDATE OR DELETE ON policy_versions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Handoff: chỉ cho đổi validation_state/rejection_code từ 'pending'; mọi trường evidence bất biến
CREATE FUNCTION handoff_seal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'handoffs are sealed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.head_commit, NEW.base_commit, NEW.evidence_digest, NEW.manifest_object_key, NEW.attempt_id, NEW.revision)
     IS DISTINCT FROM (OLD.head_commit, OLD.base_commit, OLD.evidence_digest, OLD.manifest_object_key, OLD.attempt_id, OLD.revision)
     OR OLD.validation_state <> 'pending' THEN
    RAISE EXCEPTION 'handoff % is sealed', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER handoffs_sealed BEFORE UPDATE OR DELETE ON handoffs
  FOR EACH ROW EXECUTE FUNCTION handoff_seal();

-- migrate:down
DROP TABLE IF EXISTS idempotency_keys CASCADE;
DROP TABLE IF EXISTS outbox_events CASCADE;
DROP TABLE IF EXISTS audit_logs CASCADE;
DROP TABLE IF EXISTS domain_events CASCADE;
DROP TABLE IF EXISTS model_invocations CASCADE;
DROP TABLE IF EXISTS budget_reservations CASCADE;
DROP TABLE IF EXISTS integration_runs CASCADE;
DROP TABLE IF EXISTS approval_invalidations CASCADE;
DROP TABLE IF EXISTS approval_decisions CASCADE;
DROP TABLE IF EXISTS approval_requests CASCADE;
DROP TABLE IF EXISTS artifacts CASCADE;
DROP TABLE IF EXISTS handoffs CASCADE;
DROP TABLE IF EXISTS capacity_reservations CASCADE;
DROP TABLE IF EXISTS task_leases CASCADE;
DROP TABLE IF EXISTS task_attempts CASCADE;
DROP TABLE IF EXISTS task_dependencies CASCADE;
DROP TABLE IF EXISTS execution_inputs CASCADE;
DROP TABLE IF EXISTS task_revisions CASCADE;
DROP TABLE IF EXISTS tasks CASCADE;
DROP TABLE IF EXISTS compatibility_profiles CASCADE;
DROP TABLE IF EXISTS project_budgets CASCADE;
DROP TABLE IF EXISTS policy_versions CASCADE;
DROP TABLE IF EXISTS project_memberships CASCADE;
DROP TABLE IF EXISTS project_worker_grants CASCADE;
DROP TABLE IF EXISTS worker_credentials CASCADE;
DROP TABLE IF EXISTS workers CASCADE;
DROP TABLE IF EXISTS global_capacity CASCADE;
DROP TABLE IF EXISTS repositories CASCADE;
DROP TABLE IF EXISTS projects CASCADE;
DROP TABLE IF EXISTS system_state CASCADE;
DROP TABLE IF EXISTS control_epochs CASCADE;
DROP FUNCTION IF EXISTS handoff_seal();
DROP FUNCTION IF EXISTS reject_mutation();
