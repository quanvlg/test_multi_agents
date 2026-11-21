-- migrate:up
-- Chặn vai trò quyết định sai (spec §6.5, INV06, SEC-04):
-- quyết định phải do đúng vai trò mà approval_request yêu cầu (required_role).
-- Ví dụ: Boss không được quyết định execution_authorization (required_role = owner).
-- Dùng check_violation (23514) để khớp với các CHECK khác trong schema.
CREATE FUNCTION approval_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  req_role text;
BEGIN
  SELECT required_role INTO req_role
  FROM approval_requests
  WHERE project_id = NEW.project_id AND id = NEW.approval_request_id;

  IF req_role IS NULL THEN
    RAISE EXCEPTION 'approval request % không tồn tại trong project %', NEW.approval_request_id, NEW.project_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.actor_role <> req_role THEN
    RAISE EXCEPTION 'approval % yêu cầu vai trò %, nhận %', NEW.approval_request_id, req_role, NEW.actor_role
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER approval_decisions_role_guard
  BEFORE INSERT ON approval_decisions
  FOR EACH ROW EXECUTE FUNCTION approval_role_guard();

-- migrate:down
DROP TRIGGER IF EXISTS approval_decisions_role_guard ON approval_decisions;
DROP FUNCTION IF EXISTS approval_role_guard();
