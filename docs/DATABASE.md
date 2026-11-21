# Cơ sở dữ liệu

Nguồn: spec v2.9 §6.4 (DDL) và §6.5 (kết quả probe). **Trạng thái:**
- Spec báo 30/30 probe PASS trên PostgreSQL 16.15.
- Ngày 2026-11-21: DDL §6.4 nạp vào **PostgreSQL 17.12** không lỗi, ra 31 bảng và 8 trigger. Kiểm bằng container tạm, ngoài repo.
- Chưa chạy lại 30 probe trên PG 17, vì file probe không có trong repo. Việc này thuộc Phase 1b. DDL chưa có trong repo; sẽ đưa vào `db/migrations/` ở Phase 1.

## Nhóm bảng

| Nhóm | Bảng | Vai trò |
|---|---|---|
| Epoch & hệ thống | `control_epochs`, `system_state` | Epoch hiện hành, cờ `claims_enabled` |
| Capacity & worker | `projects`, `repositories`, `global_capacity`, `workers`, `worker_credentials`, `project_worker_grants` | Giới hạn đồng thời, credential gắn epoch, quyền project–worker |
| IAM, policy, budget | `project_memberships`, `policy_versions`, `project_budgets`, `compatibility_profiles` | Quyền theo project, policy có version, trần token/chi phí, profile tương thích |
| Task | `tasks`, `task_revisions`, `execution_inputs`, `task_dependencies` | Task bất biến theo revision, input pin `base_commit`, DAG |
| Thực thi | `task_attempts`, `task_leases`, `capacity_reservations`, `budget_reservations`, `model_invocations` | Attempt, lease active duy nhất, slot và budget đã giữ |
| Bằng chứng & approval | `handoffs`, `artifacts`, `approval_requests`, `approval_decisions`, `approval_invalidations`, `integration_runs` | Handoff seal, artifact, approval theo digest, PR tích hợp |
| Sự kiện & vận hành | `domain_events`, `audit_logs`, `outbox_events`, `idempotency_keys` | Event sequence, audit, outbox at-least-once, idempotency |

Tổng: 31 bảng và 8 trigger (7 append-only + 1 seal cho `handoffs`).

**Thay đổi đề xuất (chờ D21):** CHECK `os_type` ở `workers` và `compatibility_profiles` thêm giá trị `macos`: `CHECK (os_type IN ('windows','linux','macos'))`. Xem [WORKER-OS.md](worker-os.html).

## Ràng buộc chính (kiểm bằng DB, không chỉ ứng dụng)

- **Composite FK `(project_id, ...)`** trên mọi bảng con: artifact, budget, model invocation, invalidation, repository không thể trỏ sang project khác.
- **Lease active duy nhất:** partial unique index `one_active_lease_per_task` và `UNIQUE (task_id, generation)`.
- **Một slot mở mỗi worker (MVP, D08 = 1):** `one_worker_slot` trên `capacity_reservations`.
- **Một integration mở mỗi task:** `one_open_integration_per_task`.
- **Approval `execution_authorization`** chỉ do `owner`; Boss không bao giờ có `approve_risk`.
- **Decision ký đúng digest** của request qua FK `(project_id, id, subject_digest)`.
- **Task `critical`** không được ở `ready`; `retry_wait` bắt buộc có `next_retry_at`.
- **`stopped`** chỉ hợp lệ khi có `stop_proof_ref`; **`merged`** bắt buộc đủ provenance.
- **Compatibility `eligible`** cần `cases_passed = 20` và hiệu lực tối đa 30 ngày.
- **Append-only:** `approval_decisions`, `approval_invalidations`, `task_revisions`, `execution_inputs`, `domain_events`, `audit_logs`, `policy_versions`; handoff đã seal không sửa được evidence.

## Quyền role

- `app_rw`: `SELECT, INSERT, UPDATE` trên bảng trạng thái; chỉ `SELECT, INSERT` trên bảng append-only; không `DELETE`, `TRUNCATE`, `ALTER`.
- `retention_job`: chỉ `DELETE` trên `outbox_events` (đã `delivered`) và `artifacts` (không `legal_hold`).
- `migrator`: chạy migration, không dùng ở runtime.

## Kết quả kiểm chứng hiện có (PG 16.15, schema-level)

Artifact/budget/model invocation/invalidation/repository chéo project bị chặn `23503`; sửa handoff đã seal và UPDATE/DELETE bảng append-only bị chặn `42501`; các CHECK nghiệp vụ bị chặn `23514`; 5 ca đối chứng dương được chấp nhận. Chi tiết xem spec §6.5.

## Chưa có (cần làm ở G1)

- Thuật toán claim chưa hiện thực; test concurrency `T01`–`T06`, `T44`, `T47`, `T50` chưa chạy.
- Các script `v29_ddl.sql`, `probe_v29.sql`, `probe_v29.out` được nhắc trong spec nhưng không có trong repo.
