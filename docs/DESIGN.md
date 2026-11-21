# Multi-Agent Coding Platform

## 1. Mục tiêu

Nền tảng điều phối nhiều coding agent (Claude Code và các CLI tương thích qua OmniRoute) để phân rã, thực thi, review và tích hợp các task lập trình trên repository nội bộ. Nguồn sự thật thiết kế là `multi_agent_coding_platform_v2_9_specification.md` (v2.9, baseline cho G0/G1, chưa phải runtime acceptance). Đối tượng dùng: Owner (phê duyệt rủi ro cao, policy, merge cuối), Operator (vận hành hạ tầng) và Boss (Claude, phân tích và review qua MCP).

## 2. Phạm vi

**Trong phạm vi MVP (pilot):**
- Control Plane trên Debian 13 (Docker Compose): Node.js/TypeScript modular monolith gồm `orchestrator-api` và `orchestrator-scheduler`, PostgreSQL 17 làm nguồn sự thật trạng thái.
- Execution Plane: Worker chạy trên Windows (pilot theo spec), kết nối outbound-only, 1 task đồng thời mỗi Worker, trên 2–3 repository rủi ro thấp/trung bình. macOS và Linux được thiết kế trong cùng giao thức nhưng trạng thái bật/tắt theo gate từng OS (xem [WORKER-OS.md](worker-os.html), đang chờ duyệt D21–D23).
- Mô hình qua OmniRoute, chỉ cho phép profile đã qua Compatibility Gate (20/20 case).
- PR-first, merge thủ công; Boss review qua MCP; Owner phê duyệt `execution_authorization` cho task `high`.

**Ngoài phạm vi MVP:**
- macOS và Linux Worker trong pilot: spec v2.9 đặt Linux sau G5 (D19). Đề xuất mở rộng đang chờ duyệt (D21–D23).
- Auto-merge và triển khai production.
- Task `critical` (DB chặn ở trạng thái `draft`/`blocked`/`cancelled`).
- Gọi trực tiếp nhà cung cấp model, không qua OmniRoute.
- Redis, Temporal, Python orchestration (ADR-02, ADR-03, ADR-04 hoãn/loại).

## 3. Kiến trúc tổng quan

Ba mặt phẳng tách biệt, nguồn sự thật tách biệt: PostgreSQL giữ trạng thái điều phối, Git remote giữ mã nguồn, Private Artifact Store giữ bằng chứng.

```mermaid
flowchart TB
  OWNER["Owner (session riêng + MFA)"] -->|Approval UI / HTTPS + CSRF| API
  BOSS["Claude Boss"] <--> MCP["MCP Server (không SQL/shell/secret)"]
  MCP <--> API["Orchestrator REST API (AuthN/AuthZ)"]

  subgraph CP["Control Plane - Debian 13 / Docker Compose"]
    API --> CORE["Domain Core: FSM / Policy / Claim / Review"]
    SCHED["Scheduler & Reconciler"] --> CORE
    CORE <--> DB[("PostgreSQL 17 - Source of Truth")]
    CORE <--> ART["Private Artifact Store"]
    CORE --> OUT["Transactional Outbox Dispatcher"]
    CORE --> INT["Integration Coordinator"]
  end

  subgraph EP["Execution Plane - Worker (Windows / macOS / Linux)"]
    SUP["Supervisor & Credential Broker (adapter theo OS)"]
    VM["Execution: trusted-host hoặc isolated-vm"]
    SUP --> VM --> CLI["Coding CLI + Test Runner"]
  end

  SUP <-->|Outbound HTTPS qua VPN| API
  SUP <-->|Scoped Git Broker| GIT["Git Remote / PR / CI"]
  CLI --> EG["Default-deny egress (WFP + Local Broker)"]
  EG --> OMNI["OmniRoute Gateway"]
  OMNI --> PROV["Nhà cung cấp model (allowlist)"]
  INT <--> GIT
  OUT --> NOTIFY["Control Board / Alerts"]
```

### Nguyên tắc cốt lõi

- **Server-enforced policy:** AuthZ, FSM, quota, lease fencing và approval được thực thi trong transaction phía server; prompt không phải cơ chế bảo mật.
- **Immutable execution input:** task chỉ được claim khi `base_commit` đã pin trong `execution_inputs` bất biến.
- **Fencing 6-tuple:** `(project_id, task_id, attempt_id, worker_id, generation, control_epoch)` áp dụng cho mọi thao tác giải phóng slot và handoff.
- **Trust mode:** code không tin cậy bắt buộc `isolated-vm` (VM dùng một lần, vSwitch cô lập); `trusted-host` chỉ cho repo Owner tin cậy.
- **Egress default-deny:** mọi lời gọi model đi qua OmniRoute; không có đường direct-provider.

## 4. Module và chức năng

### Control Plane API & Domain Core

- Xác thực actor từ credential (owner, boss, worker, integration_service, scheduler); không tin `actor_id`/`role`/`project_id` do payload khai.
- Phân quyền theo project: `read`, `plan`, `review`, `manage_policy`, `approve_risk` (Boss không có `approve_risk`).
- FSM task 14 trạng thái và bảng chuyển trạng thái (spec §5.1), mọi chuyển đổi qua command có `expected_state_version` và idempotency key.
- Lock order cố định (spec §6.1) để tránh deadlock.

### Scheduler & Atomic Claim

- Thuật toán claim 13 bước (spec §6.3): kiểm epoch, capacity toàn cục/worker/project, tính tập model profile hợp lệ, duyệt tối đa 5 project theo `last_claimed_at`, lấy 10 candidate với aging (+1 mỗi 10 phút, trần +50).
- Lease TTL 90s, heartbeat 15s, start deadline 60s.
- Reconciler: lease hết hạn → `expired`, worker không chứng minh được dừng → `quarantined`.

### PostgreSQL Schema & Ràng buộc

- DDL §6.4: 31 bảng, 8 trigger append-only/seal, composite FK `(project_id, ...)` trên mọi bảng con.
- Ràng buộc nghiệp vụ ở DB: `critical` không vào `ready`, `merged` cần provenance, `eligible` cần 20/20 case, budget không vượt trần.
- Quyền role: `app_rw`, `retention_job`, `migrator` tách biệt.

### Worker Supervisor & Execution Isolation

- Lõi Supervisor dùng chung; cơ chế cưỡng chế (isolation, egress, Proof-of-Stop, credential store, service) nằm ở adapter theo OS. Bảng so sánh: [WORKER-OS.md](worker-os.html).
- Enrollment bằng one-time bootstrap token (TTL 10 phút); credential lưu trong OS secret store, DB chỉ giữ `verifier_hash`.
- Local journal nguyên tử trước khi spawn; mất journal → `quarantined`.
- Quét workspace (path traversal, symlink/junction, ADS, case-collision, `protected_paths`) trước test và handoff.
- Proof-of-Stop theo OS và trust mode (Job Object, cgroup v2, hoặc trạng thái VM).

### Egress & Model Gateway

- WFP (Windows) / nftables (Linux) block-all IPv4/IPv6; chặn DNS, DoT, QUIC.
- Local Broker: attempt token, SNI/Host allowlist, ghim IP, từ chối IP private/loopback (chống DNS rebinding), fail-closed.
- OmniRoute Compatibility Gate: profile có hiệu lực tối đa 30 ngày, khớp đủ tuple `(os_type, cli, adapter, omniroute version/config, model_profile)`.

### Evidence, Approval & Integration

- Manifest canonical JCS RFC 8785; `evidence_digest` là đích của mọi approval.
- E1 (Worker chạy test) và E2 (CI độc lập, Worker không sửa được `.github/workflows/**`); mọi code task cần E2 pass trước `done`.
- Approval append-only với nonce một lần, subject digest khớp, invalidation khi revision/base/head/policy đổi.
- Integration Service: branch `agent/<project>/<task>/<attempt>`, PR kèm stable marker chống trùng, merge provenance.
- Outbox at-least-once với `external_intent_key` để reconcile.

### Boss MCP Server

- 22 MCP tools cho Claude Boss: không chứa business rule, không có SQL/shell/đọc secret.
- Không expose `POST /v1/approval-requests/{a}/decisions` (chỉ Owner web session + CSRF + MFA).

### Recovery & Vận hành

- Control epoch: restore backup tạo `control_epoch` mới, vô hiệu credential cũ, `claims_enabled = false` tới khi smoke test G4.
- Runbook RB-01 đến RB-05 (xem trang Vận hành).
- SLO pilot: API availability ≥ 99% giờ vận hành, claim p95 ≤ 2s, 0 kết quả có hai nguồn authoritative.
