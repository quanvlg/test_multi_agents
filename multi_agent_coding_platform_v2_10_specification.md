# Multi-Agent Coding Platform — Đặc tả kiến trúc và hợp đồng triển khai v2.9

**Phiên bản:** 2.10 (v2.9 + mở rộng Worker sang macOS, D21–D24; xem §15)  
**Kế thừa:** v2.9 (toàn bộ nội dung) + danh sách sửa P0/P1/S1/S2 của v2.6 (Phần R, S) — xem changelog §15  
**Trạng thái:** Baseline thiết kế cho G0/G1 (KHÔNG phải runtime acceptance)  
**Ngày biên soạn:** 21/11/2026  
**Stack kiến trúc cố định:** OmniRoute · Node.js/TypeScript Modular Monolith · PostgreSQL 17 · Debian Control Plane · Worker Windows (pilot) / Worker macOS & Linux (mở theo gate từng OS, D21–D23) · Claude Boss (MCP)

> **Ba nguyên tắc thẩm định của v2.9:**
> 1. **Nhất quán Kiến trúc – Transaction – DDL được kiểm bằng máy, không chỉ bằng đọc:** DDL §6.4 đã được nạp vào PostgreSQL thật và chạy bộ probe §6.5 (30/30 PASS). Mọi tuyên bố "DB chặn X" trong tài liệu phải có probe tương ứng.
> 2. **Invariants có cơ chế cưỡng chế & test ánh xạ:** 13 bất biến (`INV01`–`INV13`) chỉ rõ lớp thực thi và test (`T01`–`T50`). Lớp nào chỉ cưỡng chế ở ứng dụng thì ghi rõ là ứng dụng, không gọi là DB constraint.
> 3. **Trung thực về bằng chứng:** Không tự nhận `RUNTIME-PASSED` cho miền chưa chạy trên môi trường thật. Điểm số là đánh giá thiết kế, ghi rõ ai chấm và có thiên lệch gì (§14).

---

## 1. Quyết định kiến trúc cốt lõi và phạm vi MVP

1. **Giữ nguyên stack kiến trúc đã thống nhất:**
   - **Control Plane:** Debian 13 (Docker Compose) chạy **Node.js/TypeScript Modular Monolith** (tách process `orchestrator-api` và `orchestrator-scheduler` dùng chung domain core) + **PostgreSQL 17** làm nguồn sự thật duy nhất của trạng thái điều phối.
   - **Execution Plane:** **Windows Worker** kết nối outbound-only qua TLS/VPN, không mở inbound port, không truy cập trực tiếp PostgreSQL. Giới hạn 1 task đồng thời/Worker ở MVP; pilot trên 2–3 repository rủi ro thấp/trung bình. **Worker macOS và Linux** dùng cùng giao thức và cùng schema (`os_type` ∈ `windows`, `macos`, `linux`). Pilot G2–G5 vẫn chạy trên Windows; mỗi OS được bật theo gate riêng (G2 của OS đó: `T13`–`T17`, `T49`, `T14`, `T39` pass trên máy thật của OS đó). macOS chỉ nhận `isolated-vm` cho đến khi spike egress và Proof-of-Stop xong (D22); Linux làm sau Phase 1b, song song với Windows G2 (D23). Quyết định D21–D23 (v2.10).
   - **Model Plane:** **OmniRoute** là model gateway duy nhất cho toàn bộ coding CLI. Adapter/profile chưa qua Compatibility Gate (§8) `MUST NOT` nhận task; không có ngoại lệ gọi direct provider trong MVP.
   - **Human & Boss Plane:** **Claude Boss** phân tích, phân rã task và review qua MCP; **Owner** phê duyệt rủi ro cao, policy và merge cuối.
2. **Tách bạch nguồn sự thật:** PostgreSQL 17 giữ trạng thái điều phối; Git remote giữ mã nguồn; Private Artifact Store giữ bằng chứng (evidence). Không thành phần nào thay thế vai trò thành phần khác.
3. **PR-first, Manual Merge:** Worker không có quyền push vào protected branch hoặc merge. Auto-merge và production deployment nằm ngoài phạm vi MVP.
4. **Trust Mode minh bạch cho cả Windows & Linux Worker:**
   - `isolated-vm`: Bắt buộc cho task chứa mã nguồn không tin cậy (untrusted) — chạy trong disposable VM (Hyper-V/KVM/Firecracker) có vSwitch/firewall cô lập hoàn toàn. Yêu cầu này được lưu ở `repositories.required_trust_mode` và **được claim kiểm tra** (§6.3 bước 6) — v2.8 chỉ nêu nguyên tắc mà không có cột hay bước kiểm tra nào.
   - `trusted-host`: Chỉ áp dụng cho repository/maintainer/task được Owner tin cậy (Windows Service + Job Object + WFP/ACL hoặc Linux systemd unit + cgroups v2/namespaces + nftables); ghi nhận rõ là residual risk.
5. **Risk Gate nghiêm ngặt:** Task `high` bắt buộc có `execution_authorization` của Owner trước khi claim/spawn (DB: `approval_requests` với purpose này bắt buộc `required_role = 'owner'`); tác vụ `critical` hoặc deploy production nằm ngoài tự động hóa MVP (DB: task `critical` chỉ được ở `draft`/`blocked`/`cancelled`).
6. **Immutable Execution Input:** Dependency chỉ nằm trong cùng project. Khi mọi predecessor đạt `done` sau integration, server resolve và pin `base_commit` vào bản ghi `execution_inputs` bất biến trước khi task kế tiếp đủ điều kiện claim.
7. **Server-enforced Policy:** Không dùng prompt làm cơ chế bảo mật. Mọi kiểm tra AuthZ, FSM transition, quota, lease fencing và approval đều do server thực thi trong transaction.

### 1.1. Architecture Decision Records (ADR)

| ADR | Quyết định | Trạng thái | Lý do & Điều kiện xem xét lại |
|---|---|---|---|
| **ADR-01** | Node.js/TypeScript + PostgreSQL 17 | Accepted | Giữ nguyên stack đã thống nhất; ít thành phần vận hành, ACID transaction rõ ràng; tự triển khai lease/fencing kèm test concurrency bắt buộc. |
| **ADR-02** | Hoãn Redis | Accepted | Chỉ bổ sung khi có số liệu đo đạc bottleneck; Redis không thay thế PostgreSQL làm source of truth. |
| **ADR-03** | Hoãn Temporal | Accepted | Chỉ xem xét nếu workflow dài/phức tạp vượt khả năng state machine trong monolith. |
| **ADR-04** | Không dùng Python orchestration | Accepted | Giữ thống nhất một stack TypeScript cho Control Plane và contract types. |
| **ADR-05** | LangGraph chỉ cho reasoning | Accepted | Không thay thế AuthZ, FSM, lease hoặc audit trail của Control Plane. |
| **ADR-06** | Fencing ngoài DB (Git/Process) | Accepted | Git không hiểu `generation`; chấp nhận stale branch có thể tồn tại, nhưng server chỉ công nhận immutable commit SHA gắn với fence hợp lệ. |
| **ADR-07** | Multi-OS Worker (`windows`, `macos` & `linux`) + Trust Mode | Accepted (sửa ở v2.10) | Schema và giao thức hỗ trợ ba OS; **pilot chỉ Windows**. macOS và Linux bật theo gate từng OS (D21–D23, v2.10); không bật OS nào khi gate của OS đó chưa xanh trên máy thật. `isolated-vm` bắt buộc cho code untrusted. |
| **ADR-08** | Ràng buộc bảo vệ dữ liệu đặt ở DB khi có thể | Accepted (mới ở v2.9) | Composite FK cho mọi bảng con, FK digest cho approval, trigger append-only/seal. Lý do: v2.8 tuyên bố "composite FK toàn diện" nhưng chạy thật thì DB vẫn nhận bản ghi chéo project (§6.5). Ràng buộc ở ứng dụng là lớp thứ hai, không phải lớp duy nhất. |

---

## 2. Kiến trúc tổng thể, Plane và Module Boundary

### 2.1. Sơ đồ kiến trúc logic và luồng tin cậy

```mermaid
flowchart TB
  OWNER["OWNER (Identity riêng + MFA)"] -->|Approval UI / HTTPS + CSRF| API
  BOSS["CLAUDE BOSS"] <--> MCP["MCP Server (No SQL/Shell/Secret)"]
  MCP <--> API["Orchestrator REST API (AuthN/AuthZ)"]

  subgraph CP["DEBIAN 13 CONTROL PLANE (Docker Compose)"]
    API --> CORE["Domain Core (Node.js/TS: FSM / Policy / Claim / Review)"]
    SCHED["Scheduler & Reconciler"] --> CORE
    CORE <--> DB[("PostgreSQL 17\nSource of Truth")]
    CORE <--> ART["Private Artifact Store"]
    CORE --> OUT["Transactional Outbox Dispatcher"]
    CORE --> INT["Integration Coordinator"]
  end

  subgraph EP["WORKER EXECUTION PLANE (Windows / macOS / Linux Worker)"]
    SUP["Trusted Supervisor & Credential Broker"]
    VM["Execution Environment\n(trusted-host OR isolated-vm)"]
    SUP --> VM
    VM --> CLI["Coding CLI + Build/Test Runner"]
  end

  SUP <-->|Outbound HTTPS over VPN| API
  SUP <-->|Scoped Git Broker| GIT["Git Remote / PR / CI"]
  CLI --> EG["Default-Deny Egress Enforcement\n(WFP/nftables + vSwitch + Local Broker)"]
  EG --> OMNI["OmniRoute Gateway"]
  EG --> MIRROR["Approved Dependency Mirror (Read-only)"]
  OMNI --> PROV["Allowlisted Model Providers"]
  INT <--> GIT
  OUT --> NOTIFY["Control Board / Alerts"]
```

### 2.2. Ma trận kết nối và cưỡng chế biên

| Nguồn | Đích | Identity & Quyền | Cơ chế cưỡng chế (Enforcement) |
|---|---|---|---|
| Boss MCP Client | MCP Server | Boss principal, project scopes | TLS, token audience riêng, per-tool AuthZ |
| Owner Browser | Approval UI/API | Owner session riêng, MFA | CSRF token (`X-CSRF-Token`), one-time nonce, explicit confirmation |
| Worker Supervisor | Worker API | Worker credential riêng, rotate/revoke | HTTPS/VPN, assignment ownership + 6-tuple fence |
| Task Runtime | Local Model Broker / OmniRoute | Attempt-scoped ephemeral capability | TTL ngắn hạn, allowlisted profile, token/cost ceiling |
| Supervisor Git Broker | Git Remote | Repo-scoped Git credential | Cho phép push nhánh `agent/*`, cấm push protected branch |
| Task Runtime | Dependency Mirror | Read-only / minimal auth | Project egress allowlist |
| API / Dispatcher | PostgreSQL / Artifact Store | Service DB role riêng | Private Docker network, không publish public port |
| Integration Service | Git Provider | PR/status read-write tối thiểu | Không tự merge trong MVP |

**Bất biến ranh giới module:**
- MCP Server không chứa business rule, không có tool chạy shell, SQL thô hay đọc raw secret.
- Scheduler không chạy coding CLI; Worker không truy cập DB trực tiếp; Worker không tự chuyển task sang `approved` hay `done`.
- Evidence Service xác minh hash/provenance/scope, không tự kết luận logic nghiệp vụ đúng.

---

## 3. Identity, Multi-Project và Secret Boundary

### 3.1. Actor Context và phân quyền
- Các actor chuẩn: `owner`, `boss`, `worker`, `integration_service`, `scheduler`.
- Mọi request xác định `actor_context` từ credential đã xác thực; `MUST NOT` tin trường `actor_id`, `role` hay `project_id` do payload tự khai.
- Project có trạng thái `active`, `paused`, `archived`. Quyền thành viên theo project: `read`, `plan`, `review`, `manage_policy`, `approve_risk`.
- AuthZ kiểm tra ở mọi thao tác (`list`, `get`, `download`, `claim`, `review`, `integration`), không chỉ ở bước `claim`. Tài nguyên trái phép trả `404` hoặc `403` nhất quán theo API policy để tránh lộ sự tồn tại cross-project.

### 3.2. Worker Enrollment và Secret Isolation
- **Bootstrap:** Owner phát one-time bootstrap token (TTL 10 phút) gắn định danh Worker (`os_type`: `windows`, `macos` hoặc `linux`). Worker đăng ký nhận credential riêng lưu trong OS secret store (Windows Credential Manager / DPAPI hoặc Linux systemd `LoadCredentialEncrypted` / keyring); DB chỉ lưu `verifier_hash`.
- **Tách biệt Credential:** Credential của Worker API, Git Broker và Model Gateway hoàn toàn tách biệt. Task runtime không được đọc token của Supervisor/Control Plane.
- **Revocation:**
  - *Soft revoke / Drain:* Chặn claim mới; attempt đang chạy tiếp tục tới khi xong hoặc hết lease.
  - *Hard revoke:* Thu hồi ngay lease/token, phát lệnh stop qua control channel và thu hồi model capability tại broker.

---

## 4. Task, Revision, Execution Input và Dependency DAG

### 4.1. Bất biến dữ liệu đầu vào
- Một task bắt buộc gắn `project_id`, `repository_id`, `goal`, `scope_paths`, `protected_paths`, `acceptance_criteria`, `risk_level`, `priority`, các phiên bản profile (`execution`, `model`, `test`, `egress`), `policy_version` và `timeout/retry budget`.
- **Task Revision:** Bất biến sau khi submit. Mọi chỉnh sửa nội dung tạo `revision` mới; attempt cũ luôn trỏ về `revision` tại thời điểm claim. Tạo batch task được thực hiện atomic trong một transaction.
- **Immutable Execution Input (`execution_inputs`):** Trước khi task chuyển sang đủ điều kiện claim, sau khi mọi predecessor đạt `done`, server thực hiện Git fetch/ancestry check ngoài transaction để resolve `base_commit` chứa kết quả dependency, rồi ghi bản ghi `execution_inputs` bất biến (`input_digest = SHA256(JCS(...))`). Worker `MUST` checkout đúng `base_commit` này; nếu `base_commit` thay đổi, mọi `execution_authorization` cũ tự động vô hiệu.

### 4.2. Quản lý Dependency DAG và Project Pause
- Mọi thao tác thêm/xóa cạnh phụ thuộc (`task_dependencies`) khóa project graph trước khi kiểm tra chu trình (DAG); `CHECK` chặn self-edge (`task_id <> depends_on_task_id`), composite FK chặn cross-project dependency.
- Không được sửa dependency khi task đã từ trạng thái `executing` trở đi.
- `Project pause` hỗ trợ hai chế độ có audit: `drain` (mặc định: chặn claim mới, giữ attempt đang chạy) hoặc `stop` (thu hồi lease và phát lệnh dừng attempt hiện tại).

---

## 5. Hai State Machine: Task và Attempt/Process

### 5.1. Task Workflow (14 trạng thái — ánh xạ 1-1 với `tasks.status` DDL)

Trạng thái hợp lệ: `draft`, `ready`, `executing`, `handoff_pending`, `in_review`, `changes_requested`, `approved`, `integration_queued`, `integrating`, `retry_wait`, `blocked`, `cancel_requested`, `cancelled`, `done`.

| From → To | Command / Actor | Guard & Side Effects bắt buộc (khớp §6 DDL & Transaction) |
|---|---|---|
| `draft → ready` | `submit` / Boss, Owner | `current_revision IS NOT NULL`, project `active` |
| `ready → executing` | `claim` / Scheduler (via API) | Đạt đủ eligibility §6.3; tạo `attempt`, `lease`, `capacity_reservation`, `budget_reservation` |
| `executing → handoff_pending` | `handoff` / Owning Worker | 6-tuple fence hợp lệ; seal canonical handoff; đóng lease `completed`; release slot CAS |
| `handoff_pending → in_review` | `validate_evidence` / Evidence Service | Hash, size, provenance, scope và test evidence đạt policy |
| `handoff_pending → blocked` | `reject_evidence` / Evidence Service | Ghi mã lỗi; giữ nguyên evidence đã seal để điều tra |
| `executing → retry_wait` | `fail_transient` hoặc `lease_expired` / Service | Đóng attempt, release capacity CAS 1 lần; còn retry budget |
| `executing → blocked` | `fail_fatal` / Service | Đóng/revoke attempt; quarantine Worker nếu vi phạm security/egress |
| `retry_wait → ready` | `retry_due` / Scheduler | Đã qua backoff window, chưa vượt `max_attempts` |
| `in_review → changes_requested` | `request_changes` / Boss | Kèm feedback hành động được, gắn đúng `handoff_id` |
| `changes_requested → ready` | `submit_revision` / Boss, Owner | Tạo `revision` mới; vô hiệu hóa approval của subject cũ |
| `in_review → approved` | `accept_result` / Boss | Verdict hợp lệ trên `result_digest` hiện tại + E2 CI pass (nếu `is_code_task = true`) |
| `approved → integration_queued` | `queue_integration` / Service | `is_code_task = true` cần tạo/cập nhật PR; approval còn hiệu lực |
| `approved → done` | `complete_noncode` / Service | `is_code_task = false` theo policy, output đã xác minh |
| `integration_queued → integrating` | `prepare_pr` / Integration Service | PR head SHA khớp `result_digest`; dùng credential tối thiểu |
| `integrating → done` | `verify_merge` / Integration Service | Git provider xác nhận merged đúng head/candidate + checks/approvals hợp lệ |
| `integrating → blocked` | `integration_failure` / Integration Service | Merge conflict, candidate thay đổi hoặc vi phạm branch protection |
| `blocked → ready` | `resolve_execution` / Boss, Owner | Chỉ lỗi execution có thể khắc phục; không bỏ qua review/integration |
| `blocked → in_review` | `resolve_evidence` / Evidence Service | Xác minh lại handoff bất biến thành công |
| `blocked → integration_queued` | `resolve_integration` / Integration Service | Giữ nguyên subject & approval hợp lệ; đổi subject phải review lại |
| `approved / integration_queued / integrating → in_review` | `invalidate_subject` / Service | Head/base/policy/approval bị vô hiệu; hủy reservation integration |
| `ready / retry_wait / blocked / in_review / changes_requested / approved / integration_queued → cancelled` | `cancel` / Boss (theo quyền), Owner | Không có active execution; kiểm tra PR chưa merge và đóng PR nếu có |
| `executing / handoff_pending / integrating → cancel_requested` | `cancel` / Boss (theo quyền), Owner | Thu hồi authority, phát stop command / close PR intent |
| `cancel_requested → cancelled` | `confirm_cancel` / Service | Nhận **Proof-of-Stop** (§7.3) hoặc xác nhận VM teardown; PR chưa merge |
| `cancel_requested → done` | `reconcile_merge` / Integration Service | PR đã merge trước khi kịp đóng; ghi sự kiện `cancel_too_late` và cảnh báo Owner |

**Quy tắc chung cho mọi transition:**
1. Thứ tự xử lý: `AuthZ → Reserve Idempotency Key → Lock Aggregates → Check expected_state_version → Update State → Append Transition Event + Audit + Outbox → Commit`.
2. Mỗi lệnh thay đổi trạng thái tăng `state_version` đúng 1 đơn vị; `sequence` của transition event trong `domain_events` khớp `state_version` (các event tiến độ/audit không đổi trạng thái dùng bảng/stream riêng để không tạo khoảng trống sequence).
3. Không gọi mạng bên ngoài trong DB transaction. `done` và `cancelled` là trạng thái kết thúc (terminal), không reopen.

### 5.2. Attempt, Lease và Process Observation
- **Attempt states:** `claimed → starting → running → succeeded | failed | revoked | expired`.
- **Process observation states:** `not_started`, `alive`, `stop_requested`, `stopped`, `unknown`.
- **Start deadline:** Worker phải gửi `/start` trong vòng 60 giây sau claim (không vượt quá `lease_expires_at`).
- **Tách bạch lease expiry và process death:** Khi lease hết hạn, server đánh dấu lease `expired`, thu hồi quyền API/model và phát lệnh stop. Nếu `process_state` vẫn là `alive` hoặc `unknown`, Worker bị chuyển sang `quarantined` và `MUST NOT` nhận task mới cho đến khi có **Proof-of-Stop** (§7.3).

---

## 6. PostgreSQL 17: Transaction Boundary, Fencing & DDL Nhất Quán Tuyệt Đối

### 6.1. Lock Order & Anti-Deadlock
Mọi transaction liên quan đến execution slot (`claim`, `handoff`, `expiry`, `cancel`, `revoke`) `MUST` tuân thủ nghiêm ngặt thứ tự khóa từ ngoài vào trong:
1. `idempotency_keys` (reserve trước khi khóa aggregate; cleanup expiry không giữ khóa aggregate).
2. `system_state` (`FOR SHARE`; đọc `current_epoch`, `claims_enabled`).
3. `global_capacity` (row `id = 1`).
4. `workers` (sắp xếp theo `id ASC`).
5. `projects` (sắp xếp theo `id ASC` khi chờ khóa; xem ngoại lệ SKIP LOCKED bên dưới).
6. `project_budgets`.
7. `tasks`.
8. `task_attempts` → `task_leases` → `capacity_reservations` → `budget_reservations`.

> **Sửa ở v2.9:** v2.8 ghi `projects` (3) trước `workers` (4) ở §6.1, nhưng thuật toán claim §6.3 lại khóa `workers` (bước 3) trước `projects` (bước 4). Hai thứ tự ngược nhau giữa claim và các transaction release là đúng điều kiện tạo deadlock. v2.9 chọn `workers` trước `projects` vì claim — transaction nóng nhất — biết `worker_id` trước tiên.

**Ngoại lệ an toàn:** Khóa lấy bằng `FOR UPDATE SKIP LOCKED` không bao giờ chờ, nên không thể tham gia chu trình deadlock; claim được duyệt `projects` theo thứ tự công bằng (`last_claimed_at`) thay vì `id ASC`.

**Transaction biết `task_id` trước (handoff, expiry, cancel, revoke):** (a) đọc không khóa `tasks`/`task_attempts` để lấy `worker_id`, `project_id`; (b) khóa theo đúng thứ tự trên; (c) đọc lại và so 6-tuple fence; nếu khác so với (a) thì `ROLLBACK` và retry. Không bao giờ khóa `tasks` rồi mới xin khóa `workers`.

Transaction không cần thay đổi capacity có thể khóa từ bước 5 trở đi nhưng `MUST NOT` quay ngược xin khóa `global_capacity` hoặc `workers`. Lỗi deadlock (`40P01`) hoặc serialization (`40001`) retry tối đa 3 lần với jitter và giữ nguyên `idempotency_key`. Test `T50` chạy đồng thời claim/handoff/expiry/cancel để chứng minh không có `40P01`.

### 6.2. Đối soát nhất quán Kiến trúc – Transaction – DDL (Tiêu chí #1)

1. **Release Fencing 6-Tuple (`P0-1`):** Mọi thao tác giải phóng slot (`handoff`, `failure`, `expiry`, `cancel`) `MUST` đối chiếu trọn bộ `(project_id, task_id, attempt_id, worker_id, generation, control_epoch)` — khớp 1-1 với khóa ngoại tổng hợp trên bảng `capacity_reservations`:
   ```sql
   UPDATE capacity_reservations
   SET released_at = clock_timestamp(), release_reason = $7
   WHERE attempt_id = $1
     AND project_id = $2
     AND task_id = $3
     AND worker_id = $4
     AND generation = $5
     AND control_epoch = $6
     AND released_at IS NULL
   RETURNING attempt_id;
   ```
   Chỉ decrement `active_count` ở `global_capacity`, `projects` và `workers` khi câu lệnh trên trả về đúng 1 dòng.
2. **Độc lập kiểm chứng Active Lease Uniqueness (`P0-2`):** Ràng buộc `UNIQUE (task_id, generation)` bảo vệ lịch sử generation, còn partial unique index `one_active_lease_per_task ON task_leases(task_id) WHERE state = 'active'` bảo vệ tính duy nhất của lease đang hoạt động. Fixture kiểm thử dùng `generation` khác nhau cho cùng `task_id` để chứng minh partial unique index trực tiếp chặn lease active thứ hai mà không bị che lấp.
3. **Chống Head-of-Line Blocking & Starvation khi Claim (`P0-4`):** Có hai mức starvation và v2.8 chỉ xử lý một:
   - *Trong một project:* lấy lô tối đa `N = 10` ứng viên bằng `FOR UPDATE OF t SKIP LOCKED`, duyệt tuần tự để kiểm điều kiện sâu. **Aging thật** (v2.8 gọi `priority DESC, created_at ASC` là aging nhưng đó chỉ là FIFO trong cùng priority — task priority thấp vẫn có thể chờ vô hạn): `effective_priority = priority + LEAST(50, floor(extract(epoch FROM now() - ready_at) / 600))`, tức +1 mỗi 10 phút chờ, trần +50.
   - *Giữa các project (mới ở v2.9):* v2.8 chọn **một** project ở bước 4 rồi trả `204` nếu project đó không có task đạt — project khác có task sẵn sàng vẫn bị bỏ đói. v2.9 duyệt tối đa `P = 5` project theo `last_claimed_at ASC NULLS FIRST` và chỉ trả `204` khi đã thử hết.
4. **Ràng buộc đồng nhất giữa `tasks` và `task_attempts`:** `tasks.current_input_fk` trong v2.9 là FK **4 cột** `(project_id, id, current_revision, current_input_id) → execution_inputs(project_id, task_id, revision, id)` — nên `current_input_id` không thể trỏ tới input của revision cũ (v2.8 chỉ dùng 3 cột, bỏ `revision`). `task_attempts` giữ FK 4 cột như v2.8.
5. **Composite FK cho mọi bảng con (`S1-2`, mới ở v2.9):** `artifacts`, `budget_reservations`, `model_invocations`, `approval_invalidations` và `tasks.repository_id` đều dùng FK tổng hợp có `project_id`. v2.8 dùng hai FK đơn tách rời (`project_id → projects`, `handoff_id → handoffs`), nên DB chấp nhận artifact của project B trỏ handoff của project A — đã tái hiện bằng chạy thật (§6.5).

### 6.3. Thuật toán Atomic Claim (Normative)

```text
BEGIN READ COMMITTED
  1. Reserve idempotency_key (actor_id, 'claim', key) với status=102; nếu đã tồn tại thì kiểm tra
     request_hash và trả response đã lưu.
  2. SELECT current_epoch, claims_enabled FROM system_state WHERE id = 1 FOR SHARE;
     nếu claims_enabled = false → 503; nếu credential của worker gắn epoch khác current_epoch → 410.
  3. SELECT ... FROM global_capacity WHERE id = 1 FOR UPDATE; kiểm tra active_count < capacity_limit.
  4. SELECT ... FROM workers WHERE id = $worker_id FOR UPDATE;
     kiểm tra status = 'active' AND active_count < concurrency_limit.
     Tính E = tập model_profile_id có compatibility_profiles khớp ĐẦY ĐỦ tuple
       (os_type, cli_name, cli_version, adapter_version) của worker, status = 'eligible',
       valid_from <= now() < valid_until, và omniroute_version/config_digest = cấu hình OmniRoute đang chạy.
     Nếu E rỗng → ghi 204; COMMIT.        -- v2.8 chỉ so (os_type, model_profile_id), bỏ qua version CLI thực tế
  5. FOR mỗi project p IN (
         SELECT p.* FROM projects p JOIN project_worker_grants g
           ON g.project_id = p.id AND g.worker_id = $worker_id AND g.enabled
         WHERE p.status = 'active' AND p.active_count < p.concurrency_limit
         ORDER BY p.last_claimed_at ASC NULLS FIRST, p.id
         LIMIT 5 FOR UPDATE OF p SKIP LOCKED):            -- grant kiểm trong cùng transaction (S1-3)
  6.   SELECT tối đa 10 candidate t WHERE t.project_id = p.id AND t.status = 'ready'
         AND t.risk_level <> 'critical'
         AND t.model_profile_id = ANY(E)
         AND (repo.required_trust_mode = 'trusted-host' OR worker.trust_mode = 'isolated-vm')
         AND NOT EXISTS (dependency chưa 'done')
       ORDER BY (t.priority + LEAST(50, floor(extract(epoch FROM now() - t.ready_at) / 600))) DESC,
                t.ready_at ASC, t.id ASC
       FOR UPDATE OF t SKIP LOCKED;
  7.   Duyệt từng candidate:
         - execution_inputs khớp (project_id, task_id, current_revision, current_input_id), base_commit đã pin.
         - Nếu risk_level = 'high': có approval_decisions 'approved' của owner, purpose = 'execution_authorization',
           subject_digest = input_digest, request chưa hết hạn, KHÔNG có approval_invalidations.
         - SELECT project_budgets cửa sổ hiện hành FOR UPDATE; reserved + max_tokens_attempt <= max_tokens.
         - Nếu đạt: chọn task, thoát cả hai vòng lặp.
  8. Nếu đã duyệt hết mà không có task đạt: ghi response 204 vào idempotency_keys; COMMIT; trả 204.
  9. UPDATE tasks SET status = 'executing', generation = generation + 1, state_version = state_version + 1,
       attempt_count = attempt_count + 1, current_attempt_id = $new_attempt RETURNING generation, state_version.
 10. INSERT task_attempts (control_epoch = current_epoch), task_leases (state='active'),
       capacity_reservations (released_at=NULL), budget_reservations (status='reserved').
 11. UPDATE global_capacity, workers, projects SET active_count = active_count + 1;
       UPDATE projects SET last_claimed_at = clock_timestamp(); UPDATE project_budgets SET reserved_* += ...
 12. INSERT domain_events (sequence = new state_version), audit_logs, outbox_events.
 13. Cập nhật idempotency_keys với response 200 và envelope JSON; COMMIT.
```

### 6.4. DDL PostgreSQL 17 (Core + Extended, v2.9)

Các dòng đánh dấu `-- v2.9` là thay đổi so với v2.8. Bảng mới: `control_epochs`, `system_state`, `repositories`, `project_budgets`. Trigger mới: append-only cho 7 bảng và seal cho `handoffs`.

```sql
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
```

**Quyền DB role (`S2-1`):** `app_rw` có `SELECT, INSERT, UPDATE` trên bảng trạng thái; chỉ `SELECT, INSERT` trên 7 bảng append-only; không có `DELETE` ở bất kỳ bảng nào; không có `TRUNCATE`, `ALTER`. Retention chạy bằng role `retention_job` riêng, chỉ `DELETE` trên `outbox_events` (state `delivered`) và `artifacts` (không `legal_hold`). Migration chạy bằng role `migrator` không dùng ở runtime. Trigger append-only vẫn chặn kể cả khi role bị cấp nhầm quyền.

### 6.5. Kết quả kiểm chứng DDL trong phiên biên soạn v2.9

Môi trường: **PostgreSQL 16.15** (bản có sẵn trong môi trường biên soạn — **không phải PG 17**), cluster tạm, dữ liệu synthetic. Không có OmniRoute, Windows, Git provider. Đây là kiểm chứng **schema-level**, không phải kiểm chứng thuật toán claim hay concurrency.

| Kiểm tra | v2.8 | v2.9 |
|---|---|---|
| Nạp toàn bộ DDL không lỗi | Đạt (27 bảng) | Đạt (31 bảng, 8 trigger) |
| Artifact project B trỏ handoff project A | **DB chấp nhận** | Bị chặn (`23503`) |
| Budget reservation project B trỏ attempt project A | **DB chấp nhận** | Bị chặn (`23503`) |
| Model invocation project B trỏ attempt project A | **DB chấp nhận** | Bị chặn (`23503`) |
| Approval invalidation chéo project | Không có FK tổng hợp | Bị chặn (`23503`) |
| Task dùng repository của project khác | Không có bảng `repositories` | Bị chặn (`23503`) |
| Decision ký digest khác request | Chỉ kiểm ở ứng dụng | Bị chặn (`23503`) |
| UPDATE/DELETE bảng append-only, sửa handoff đã seal | Chỉ dựa vào role | Bị chặn (`42501`) |
| Boss có `approve_risk`; Boss duyệt `execution_authorization` | Không chặn | Bị chặn (`23514`) |
| Task `critical` vào `ready`; `retry_wait` thiếu `next_retry_at`; vượt `max_attempts` | Không có cột/CHECK | Bị chặn (`23514`) |
| `process_state = 'stopped'` khi chưa có Proof-of-Stop | Không chặn | Bị chặn (`23514`) |
| Integration `merged` thiếu provenance/E2 | Không chặn | Bị chặn (`23514`) |
| Compatibility `eligible` khi < 20 case, hoặc hiệu lực > 30 ngày | Không chặn | Bị chặn (`23514`) |
| Budget vượt trần cửa sổ | Không có bảng hạn mức | Bị chặn (`23514`) |
| 5 ca đối chứng dương (cùng bản ghi, đúng project) | — | Được chấp nhận |

**Tổng v2.9: 30/30 PASS, 0 FAIL.** Script: `v29_ddl.sql`, `probe_v29.sql`; kết quả: `probe_v29.out`. Trước G1 vẫn phải chạy lại trên **PostgreSQL 17** và bổ sung test concurrency của thuật toán claim (`T01`–`T06`, `T44`, `T47`, `T50`).

---

## 7. Worker Protocol (Windows, macOS & Linux), Proof-of-Stop và Egress Enforcement

### 7.1. Timing, Monotonic Clock & Local Journal
- **Heartbeat:** 15s ± jitter (chỉ báo health; không tự gia hạn lease).
- **Lease TTL:** 90s; Worker renew mỗi 15s. Worker tính `monotonic_stop_deadline = request_sent_monotonic + granted_ttl - 15s_safety_margin`. Nếu response đến muộn khiến deadline đã qua, Supervisor `MUST` tự dừng process ngay lập tức.
- **Atomic Local Journal:** Supervisor ghi nguyên tử `(attempt_id, generation, control_epoch, job_or_cgroup_id / vm_id, workspace_path)` trước khi spawn. Nếu Supervisor restart và mất journal hoặc không xác minh được ownership của process cũ, host tự chuyển `quarantined`.

### 7.2. Workspace & Scope Validation
- Vô hiệu hóa Git hooks từ repo, không tự kích hoạt `.mcp.json`, CLI plugins hoặc `postinstall` script ngoài allowlist.
- Trước khi chạy test và trước khi handoff, Supervisor quét toàn bộ file thay đổi để chặn path traversal (`..`), symlink/junction/reparse point thoát workspace, NTFS Alternate Data Streams (ADS trên Windows), case-folding collision và sửa đổi `protected_paths`.
- Supervisor dừng Coding CLI trước khi chạy Test Runner trên exact snapshot; nếu có thay đổi file sau khi test xong, kết quả test tự động vô hiệu.

### 7.3. Đặc tả Proof-of-Stop (Windows, macOS & Linux)
Một attempt chỉ được chuyển `process_state = 'stopped'` và cho phép `unquarantine` / tái cấp phát tài nguyên trên host khi Supervisor (hoặc Hypervisor controller) gửi về endpoint `/assignments/{attempt}/stop-ack` gói **Proof-of-Stop** thỏa mãn đồng thời:
1. **Identity binding:** Khớp chính xác `(project_id, task_id, attempt_id, worker_id, generation, control_epoch, command_id)`.
2. **Termination evidence theo OS & Trust Mode:**
   - *Windows `trusted-host`:* Gọi `TerminateJobObject` trên Job Object handle + xác nhận `ActiveProcesses == 0` từ `QueryInformationJobObject(JobObjectBasicAccountingInformation)` + kiểm tra không còn handle mở trên `workspace_path`.
   - *Linux `trusted-host`:* Ghi `1` vào `cgroup.kill` (cgroups v2) + xác nhận `cgroup.events` báo `populated 0` + kiểm tra `/proc` không còn process giữ file descriptor mở trên `workspace_path`.
   - *`isolated-vm` (Hyper-V / KVM / Firecracker):* Hypervisor xác nhận trạng thái VM là `Off` / `Destroyed` và snapshot đã rollback xong (`vm_teardown_event_id` + timestamp).
3. **Network authority revocation:** Ephemeral model token tại local broker đã chuyển trạng thái `revoked` (hoặc đã qua `expires_at` của broker clock).
4. Nếu Worker token bị hard-revoked khiến Worker không thể gọi `/stop-ack`, Operator hoặc Out-of-band VM Controller cung cấp `stop_proof_ref` trực tiếp qua Admin API để đóng `cancel_requested → cancelled`.

### 7.4. Kiến trúc cưỡng chế Egress & Anti-Bypass (Windows, macOS & Linux)

> **v2.10:** macOS chưa có cơ chế tương đương WFP/nftables đã xác minh; cột `trusted-host` áp dụng cho Windows và Linux. macOS chỉ dùng `isolated-vm` đến khi spike xong (xem `docs/WORKER-OS.md`).

| Lớp kiểm soát | `trusted-host` (Windows WFP / Linux nftables) | `isolated-vm` (Bắt buộc cho Untrusted) |
|---|---|---|
| **Default-Deny Firewall** | **Windows:** WFP outbound block-all theo User SID của task identity cho cả IPv4 và IPv6.<br>**Linux:** `nftables` cgroupv2/UID outbound drop-all cho cả IPv4 và IPv6. | Virtual Switch / Host Firewall ngoài guest VM chặn 100% traffic outbound của NIC guest, chỉ mở route tới Local Proxy/Broker IP trên host-only network. |
| **DNS & Encrypted DNS** | Chặn outbound UDP/TCP port 53, DoT (port 853), QUIC/HTTP3 (UDP 443) từ task identity; ép phân giải tên miền qua Local DNS Forwarder chỉ trả lời allowlist. | Guest VM chỉ nhận DNS server là Local DNS Proxy; mọi traffic UDP/TCP 53, 853, UDP 443 ra ngoài proxy bị drop tại vSwitch. |
| **HTTP/HTTPS & CONNECT** | Task runtime chỉ được phép kết nối tới `127.0.0.1:<broker_port>` và `127.0.0.1:<mirror_port>`. Local Broker xác thực attempt token, kiểm tra SNI/Host allowlist, chặn HTTP `301/302` redirect sang domain ngoài allowlist và chặn `CONNECT` tunnel tới IP literal/private CIDR (`10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`). | Tương tự qua Host Broker trên host-only interface; guest không có quyền cấu hình firewall hoặc đổi route table. |
| **DNS Rebinding & Resolved-IP check** (mới ở v2.9) | Local Broker tự phân giải tên miền allowlist, **ghim IP** cho cả kết nối, và từ chối nếu IP phân giải thuộc loopback/private/link-local/`fc00::/7`/`::ffff:0:0/96` (trừ IP mirror đã khai báo). Chặn này áp dụng cho cả request thường, không chỉ `CONNECT` tới IP literal như v2.8. | Host Broker áp dụng cùng quy tắc; guest không tự phân giải ra ngoài. |
| **Fail-Closed Behavior** | Nếu Local Broker hoặc firewall rule gặp lỗi/crash, service watchdog lập tức terminate Job Object / cgroup; không bao giờ fallback sang kết nối trực tiếp. | Nếu vSwitch/Host Proxy ngừng hoạt động, traffic guest bị drop mặc định tại hypervisor. |

---

## 8. OmniRoute Compatibility Gate, Evidence & Git Integration

### 8.1. OmniRoute Compatibility Gate
Mỗi cặp `(os_type, CLI, adapter, OmniRoute version/config, model_profile)` phải có bản ghi `compatibility_profiles` trạng thái `eligible` (hiệu lực tối đa 30 ngày) trước khi nhận task. Bộ test bắt buộc gồm 20 case: auth hợp lệ/không hợp lệ, custom base URL, model naming, plain completion, streaming, truncated stream, fragmented tool-call arguments, multi-tool calls, context overflow handling, Unicode/CRLF, request cancellation, HTTP `429 Retry-After`, `5xx/timeout` bounded retry, denied provider fallback, no direct-provider egress, usage telemetry mapping, API key redaction và hard budget cutoff.

### 8.2. Canonical Manifest (JCS RFC 8785) & Phân cấp Evidence
- `evidence_digest = SHA256(JCS(manifest_core))` theo chuẩn canonical JSON RFC 8785 (sắp xếp key theo UTF-16 code units, từ chối `NaN`/`Infinity`/duplicate keys, artifact list sắp xếp tăng dần theo `artifact_id`).
- **E1 (Worker Evidence):** Kết quả test/lint/build chạy bởi Worker Supervisor trên exact `head_commit`.
- **E2 (Independent CI Evidence):** Kết quả workflow chạy độc lập trên Git provider đối với exact `head_commit` (Worker không có quyền sửa `.github/workflows/**` hay CI runner). Mọi code task bắt buộc có E2 pass trước khi `done`.

### 8.3. Git Integration & Chống Race Merge/Cancel
- Branch mỗi attempt: `agent/<project>/<task>/<attempt>`, không force-push.
- Integration Service tạo PR kèm stable marker chứa `(project_id, task_id, result_digest)`. Nếu gọi API Git bị timeout, reconciler tìm PR theo marker trước khi tạo mới để tránh duplicate PR.
- **Merge Provenance:** Hỗ trợ `merge`, `squash`, `rebase`. Khi provider báo merged, Integration Service lưu đủ `original_pr_head`, `merge_method`, `resulting_commit` vào `integration_runs` và xác minh required checks/approvals tại thời điểm merge khớp `result_digest`.

---

## 9. Wire Contract Chuẩn Hóa cho Luồng Nhạy Cảm

Bổ sung chi tiết hợp đồng JSON/HTTP cho 4 endpoint trọng yếu trong bộ OpenAPI 3.1 (25 operations, 79 JSON Schemas, 22 MCP tools):

| Endpoint & Method | Headers bắt buộc | Payload cốt lõi & Ràng buộc Schema | Guard & Mã lỗi chuẩn |
|---|---|---|---|
| `POST /v1/assignments/{attempt_id}/handoff` | `Authorization: Bearer <worker_token>`, `Idempotency-Key`, `X-Correlation-ID` | `{ fence: {project_id, task_id, attempt_id, worker_id, generation, control_epoch}, head_commit, base_commit, manifest_upload_id, artifact_refs[] }` (`additionalProperties: false`, hash 64 hex exact) | Resolve idempotency replay trước; kiểm 6-tuple fence + lease active + whole-object hash khớp. Lỗi: `409` (key conflict / stale generation), `410` (lease expired), `422` (artifact/hash mismatch). |
| `POST /v1/projects/{p}/tasks/{t}/reviews` | `Authorization: Bearer <boss_token>`, `Idempotency-Key`, `X-Correlation-ID` | `{ handoff_id, expected_state_version, evidence_digest, verdict: "approved" \| "changes_requested", reason }` | Task phải ở `in_review`, `evidence_digest` khớp `handoffs.evidence_digest` hiện hành, `expected_state_version` khớp DB. Lỗi: `403`, `409` (stale version), `422` (digest mismatch). |
| `POST /v1/approval-requests/{a}/decisions` | `Authorization: Bearer <owner_session>`, `X-CSRF-Token`, `Idempotency-Key`, `X-Correlation-ID` | `{ nonce, subject_digest, decision: "approved" \| "rejected", reason }` (Endpoint này **không** expose qua Boss MCP) | Kiểm Owner session + CSRF + `nonce` chưa dùng + request chưa hết hạn + `subject_digest` khớp hiện tại. Ghi append-only vào `approval_decisions`. Lỗi: `403`, `409` (nonce replay), `410` (expired), `422` (subject changed). |
| `POST /v1/projects/{p}/tasks/{t}/integration` | `Authorization: Bearer <actor_token>`, `Idempotency-Key`, `X-Correlation-ID` | `{ handoff_id, result_digest, expected_state_version, target_branch }` | Task phải ở `approved`, mọi required approval chưa bị invalidate, `result_digest` khớp handoff. Lỗi: `409` (version conflict), `422` (approval invalidated). |

---

## 10. Recovery, Control Epoch, Observability & Runbooks

### 10.1. Restart & Restore Backup (New Control Epoch)
- **Normal Restart:** Scheduler khởi động với `readiness = false`, lấy DB advisory lock, đối soát paginated active leases/reservations, replay outbox chưa `delivered`, rồi mới bật `claim`.
- **Backup Restore:** Thực hiện trong maintenance window. Operator `INSERT control_epochs (reason='backup_restore')` rồi `UPDATE system_state SET current_epoch = <mới>, claims_enabled = false` **sau khi restore và trước khi mở API**; thu hồi toàn bộ `worker_credentials` gắn epoch cũ; đối soát PR/merge trên Git phát sinh sau thời điểm snapshot; chỉ bật `claims_enabled = true` sau smoke test G4. Mọi request mang `control_epoch` cũ bị từ chối với `409/410`. (v2.8 nói "tạo epoch mới" nhưng không có bảng nào lưu epoch hiện hành để so sánh.)

### 10.2. SLO, Alerting & Retention
- **Pilot SLO:** Control API availability $\ge 99\%$ trong giờ vận hành; Claim latency $p_{95} \le 2\text{s}$; $0$ double-authoritative result.
- **Retention:** Audit/decisions/revisions: 365 ngày; Evidence artifacts: 90 ngày sau terminal (khóa xóa khi `artifacts.legal_hold = true`); Delivered outbox: 14 ngày (pending/dead-letter không tự xóa); Log vận hành (API/Scheduler/Worker): 30 ngày. (v2.8 có "Logs 30d" ở D12 nhưng thiếu ở đây.)
- **Runbooks chuẩn:**
  - `RB-01` (Stale/Quarantined Worker): Revoke model capability → gửi stop command → thu Proof-of-Stop → giữ workspace forensic → reconcile slot → unquarantine sau kiểm tra.
  - `RB-02` (Outbox Backlog/Dead-letter): Giữ payload → kiểm tra natural-key trên Git trước khi replay → replay theo `sequence`.
  - `RB-03` (Approval/Subject Mismatch): Chặn merge check → ghi `approval_invalidations` → yêu cầu review/Owner approval mới.
  - `RB-04` (Backup Restore): Restore cô lập → sinh `control_epoch` mới → đối soát Git & artifact inventory → chạy smoke test G4 → mở lại.
  - `RB-05` (Egress/Secret Incident): Quarantine host → revoke credential → khoanh vùng dữ liệu đã gửi → rotate project secrets → báo cáo Owner.

---

## 11. Invariant Catalogue (INV01–INV13) & Test Matrix (T01–T50)

### 11.1. 13 Bất biến hệ thống bắt buộc

| ID | Bất biến (Invariant) | Cơ chế cưỡng chế (Spec, Transaction & DDL) | Test ánh xạ |
|---|---|---|---|
| **INV01** | Tối đa 1 authoritative execution cho mỗi task tại một thời điểm | `tasks.generation` tăng đơn điệu + partial unique index `one_active_lease_per_task` + atomic claim lock | `T01`, `T04`, `T07` |
| **INV02** | Capacity toàn cục/project/worker không bao giờ âm hoặc vượt trần | Locked counters + `CHECK (active_count <= concurrency_limit)` + 6-tuple release fencing CAS (`capacity_reservations`) | `T02`, `T03`, `T37` |
| **INV03** | Không rò rỉ dữ liệu hay quyền truy cập cross-project | Resource AuthZ + composite FK `(project_id, ...)` trên toàn bộ bảng con (v2.9: thực sự có, đã probe) + OS workspace ACL | `T05`, `T14`, `T35`, `T41` |
| **INV04** | Stale Worker không bao giờ ghi đè kết quả hiện tại | Exact 6-tuple fence `(project_id, task_id, attempt_id, worker_id, generation, control_epoch)` + immutable `head_commit` | `T07`, `T12`, `T32` |
| **INV05** | State transition chỉ xảy ra qua command và actor hợp lệ | Server FSM (§5.1) + `expected_state_version` + RBAC (`project_memberships`) | `T20`, `T22`, `T38` |
| **INV06** | Approval chỉ có hiệu lực cho đúng `purpose` và `subject_digest` | Action-time digest verification + FK digest `approval_decisions → approval_requests` + `approval_invalidations` + Owner one-time `nonce` + CHECK Boss không có `approve_risk` | `T20`, `T21`, `T22`, `T24`, `T42` |
| **INV07** | Evidence không thể bị sửa ngầm sau handoff | Server-computed JCS RFC 8785 digest + immutable `object_version` + trigger seal `handoffs` + trigger append-only | `T18`, `T19`, `T23`, `T43` |
| **INV08** | External side effect (Git PR) an toàn dưới cơ chế at-least-once | Transactional `outbox_events` + consumer dedupe + `external_intent_key` reconcile | `T26`, `T27`, `T28`, `T29` |
| **INV09** | Drain Worker không làm hủy task đang chạy hợp lệ | Tách bạch `workers.status` (`draining`) khỏi `task_leases.state` (`active`) | `T10`, `T11`, `T30` |
| **INV10** | Model call không bao giờ bypass gateway, egress hoặc budget | `compatibility_profiles` khớp đủ tuple worker (CHECK 20/20 case, ≤ 30 ngày) + default-deny WFP/nftables/vSwitch egress + resolved-IP check + `project_budgets` CHECK trần | `T16`, `T34`, `T39`, `T49` |
| **INV11** | Restore backup không hồi sinh authority/worker cũ | `system_state.current_epoch` + `worker_credentials.control_epoch` + `claims_enabled = false` tới khi smoke test xong | `T31`, `T32`, `T33`, `T48` |
| **INV12** | Task code chỉ `done` khi đủ E2 CI, PR protection và merge provenance | Git required checks + CHECK `integration_runs` `merged` bắt buộc `merge_method`, `resulting_commit`, `e2_check_run_ref` | `T23`, `T24`, `T25`, `T27`, `T40` |
| **INV13** (mới) | Claim công bằng và đúng chế độ tin cậy: task untrusted không chạy trên `trusted-host`, `critical` không bao giờ được claim, không project/task nào bị bỏ đói vô hạn | `repositories.required_trust_mode` + claim bước 6 + CHECK `critical` + duyệt nhiều project theo `last_claimed_at` + aging | `T44`, `T45`, `T46`, `T47` |

### 11.2. Ma trận kiểm thử bắt buộc (T01–T50)

| Nhóm | Danh sách Test Case & Tiêu chí Pass tối thiểu | Môi trường yêu cầu |
|---|---|---|
| **Concurrency & DB (`T01`–`T06`)** | `T01` 100 concurrent claims / 1 task; `T02` tranh slot cuối giữa 2 project; `T03` tranh slot Worker; `T04` rollback giữa claim không để lại orphan; `T05` composite FK chặn cross-project; `T06` thêm `A→B` và `B→A` đồng thời chặn cycle. Kèm test độc lập partial index `one_active_lease_per_task` và candidate fallback (`LIMIT 10`). | PostgreSQL 17 thật |
| **Fencing & Idempotency (`T07`–`T12`)** | `T07` handoff từ stale generation/epoch trả `409/410`; `T08` replay idempotency key cùng/khác payload; `T09` handoff timeout retry không tạo attempt mới; `T10` drain giữ task đang chạy; `T11` cancel offline giữ `cancel_requested` tới khi có Proof-of-Stop; `T12` lease expiry trong partition thu hồi quyền broker và quarantine host. | Control Plane + Mock/Real Worker |
| **Worker Isolation & Egress (`T13`–`T17`)** | `T13` child process breakaway & Proof-of-Stop (Job Object / cgroup v2 / VM); `T14` chặn `../`, symlink/junction, ADS, protected path; `T15` chặn đọc token Supervisor từ task; `T16` chặn direct provider, IP literal, IPv6, DoH/DoT/QUIC, HTTP redirect; `T17` chặn repo `.mcp.json`/hooks tự chạy. | Windows Worker / Linux Worker thật (`trusted-host` & `isolated-vm`) |
| **Evidence & Approval (`T18`–`T23`)** | `T18` sai hash/size artifact bị quarantine; `T19` JCS RFC 8785 bất biến với thứ tự key; `T20` Boss giả danh Owner hoặc replay nonce bị chặn `403/409`; `T21` sửa code/revision làm vô hiệu approval cũ; `T22` high-risk chưa có `execution_authorization` không claim được; `T23` Worker sửa CI config không qua được E2 verifier. | Control Plane + Git Test Repo |
| **Git Integration & Outbox (`T24`–`T29`)** | `T24` PR head đổi sau check chặn merge; `T25` base đổi / squash merge ghi đúng provenance; `T26` timeout tạo PR reconcile qua stable marker; `T27` race giữa cancel và manual merge xử lý đúng `cancel_too_late`; `T28` outbox crash trước ACK không tạo duplicate PR; `T29` event pending lâu hơn retention không bị xóa. | Control Plane + Git Provider thật |
| **Recovery, AuthZ & Pilot (`T30`–`T40`)** | `T30` restart API giữ lease hợp lệ; `T31` DB outage dừng task đúng monotonic deadline; `T32` restore snapshot với `control_epoch` mới từ chối Worker cũ; `T33` thiếu artifact/key sau restore báo incomplete; `T34` hard budget cutoff & 429/5xx retry; `T35` cross-project AuthZ matrix; `T36` incident hold chặn cleanup; `T37` hard-revoke policy/grant giữa claim; `T38` fuzz mọi transition ngoài bảng FSM; `T39` 20 case OmniRoute compatibility; `T40` pilot 30 task liên tiếp trên 2 repo. | Full Staging / Pilot Environment |
| **Bổ sung v2.9 — DB constraint (`T41`–`T43`, `T45`)** | `T41` bản ghi con chéo project bị từ chối (artifacts, budget, model_invocations, invalidations, repository); `T42` decision sai digest, Boss có `approve_risk`, Boss duyệt `execution_authorization` bị từ chối; `T43` UPDATE/DELETE bảng append-only và sửa handoff đã seal bị từ chối; `T45` `critical` không vào `ready`, `retry_wait` thiếu `next_retry_at`, vượt `max_attempts`. **Đã chạy schema-level trên PG 16.15 (§6.5); cần chạy lại trên PG 17.** | PostgreSQL 17 thật |
| **Bổ sung v2.9 — Claim & lock (`T44`, `T46`–`T48`, `T50`)** | `T44` project 1 không có task đạt, project 2 có → claim phải trả task của project 2, không `204`; `T46` repo `isolated-vm` không được claim bởi worker `trusted-host`; `T47` task priority 0 chờ đủ lâu được claim trước task priority 10 mới vào; `T48` worker có credential epoch cũ bị `410` sau khi đổi `current_epoch`; `T50` 4 loại transaction (claim/handoff/expiry/cancel) chạy đồng thời 1.000 vòng, 0 lỗi `40P01`, counter khớp reservation. | PostgreSQL 17 thật |
| **Bổ sung v2.9 — Egress (`T49`)** | `T49` tên miền allowlist phân giải ra IP private/loopback (DNS rebinding) bị Broker từ chối. | Windows Worker thật |

---

## 12. Ma trận quyết định chốt trước G0

| ID | Hạng mục quyết định | Phân loại Gate | Người chốt | Giá trị mặc định đề xuất cho Pilot |
|---|---|---|---|---|
| **D01** | Coding CLI đầu tiên & version pin | **Chặn G0** | Owner + Tech Lead | 1 CLI duy nhất đạt Compatibility Gate |
| **D02** | Worker Service runtime & non-admin user (Windows / Linux) | **Chặn G0** | Operator | Windows Service / Linux systemd unit chạy user riêng + Supervisor broker |
| **D03** | Private network & TLS termination | **Chặn G0** | Operator | Tailscale/WireGuard VPN + Reverse Proxy TLS nội bộ |
| **D04** | Repo-scoped Git credential & branch protection | **Chặn G0** | Owner | Fine-grained token/deploy key chỉ push `agent/*` |
| **D05** | PR-first & required checks trên SCM | **Chặn G0** | Owner | Manual merge + bắt buộc E2 CI & Boss verdict check |
| **D06** | Private Artifact Store & off-host backup | **Chặn G0** | Operator | Debian private volume + encrypted daily off-host backup |
| **D07** | Pilot Trust Mode (`trusted-host` vs `isolated-vm`) | **Chặn G0** | Owner | `trusted-host` cho 2 repo nội bộ tin cậy; cấm untrusted code |
| **D08** | Concurrency limit khởi điểm | **Chặn G0** | Owner | 1 task/Worker, `global_capacity = 1` ở tuần đầu pilot |
| **D09** | Danh sách 2–3 repository pilot | **Chặn G0** | Owner | Repo nội bộ rủi ro thấp/trung bình, có sẵn test suite |
| **D10** | Kênh cảnh báo vận hành | Cấu hình theo project | Owner + Operator | Control Board + webhook/Telegram cho alert mức Critical |
| **D11** | AuthN tách biệt Boss vs Owner | **Chặn G0** | Owner | Boss MCP token riêng; Owner web session + MFA |
| **D12** | Chính sách retention & incident hold | Cấu hình theo project | Owner | Theo §10.2 (Audit 365d, Evidence 90d, Logs 30d) |
| **D13** | Egress proxy/mirror & WFP/nftables rules | **Chặn G0** | Operator | Local HTTP/DNS broker + WFP/nftables block-all IPv4/IPv6 |
| **D14** | Thời hạn hiệu lực Compatibility Tuple | Cấu hình hệ thống | Tech Lead | 30 ngày hoặc vô hiệu ngay khi đổi version thành phần |
| **D15** | Digest binding policy | **Chặn G0** | Owner | JCS RFC 8785 cho mọi plan/result/integration approval |
| **D16** | Trần ngân sách token/chi phí (Hard Budget) | **Chặn G0** | Owner | Cảnh báo 80%, ngắt cứng 100% theo attempt và theo ngày |
| **D17** | Mục tiêu RPO/RTO & quy trình `control_epoch` | **Chặn G0** | Operator | RPO $\le 24\text{h}$, RTO $\le 4\text{h}$ cho pilot; diễn tập trước G0 |
| **D18** | Protected CI verifier workflow | **Chặn G0** | Owner | Workflow quản lý bởi Owner ngoài phạm vi sửa của Worker |
| **D19** (v2.9, đã sửa ở v2.10) | OS Worker cho pilot | **Chặn G0** | Owner | Pilot G2–G5 chỉ Windows; macOS/Linux theo D21–D23 |
| **D21** (v2.10) | Mở rộng Worker sang macOS và Linux | **Chặn G0** | Owner | Đồng ý; bật theo gate từng OS |
| **D22** (v2.10) | macOS trước spike | Cấu hình theo OS | Owner | Chỉ `isolated-vm` |
| **D23** (v2.10) | Thời điểm Linux | Cấu hình theo OS | Owner | Sau Phase 1b, song song Windows G2 |
| **D24** (v2.10) | Định nghĩa lại G0 | **Chặn G0** | Owner | Enrollment và Compatibility Gate sang G2; diễn tập restore sang G4 |
| **D20** (mới) | Tham số công bằng claim | Cấu hình hệ thống | Tech Lead | `N = 10` task, `P = 5` project, aging +1/10 phút, trần +50 |

---

## 13. Acceptance Gates (G0–G5) & Definition of Done

- **G0 (Foundation & Decisions):** Chốt toàn bộ quyết định `Chặn G0` ở §12 (D21–D24 ở v2.10); hoàn tất TLS/VPN và các hạ tầng nền (máy Worker, Git test repo, OmniRoute). *v2.10 (D24):* Worker enrollment và Compatibility Gate chuyển sang G2 của từng OS vì cần code của G1 trở đi; diễn tập restore `control_epoch` chuyển sang G4.
- **G1 (Control Plane & DB Correctness):** Chạy thành công toàn bộ DDL §6.4 trên PostgreSQL 17, pass `T01`–`T12`, `T35`–`T38` và `T41`–`T48`, `T50`.
- **G2 (Execution & Egress Security):** Pass `T13`–`T17` và `T49` trên Windows Worker thật; chứng minh Proof-of-Stop và WFP/vSwitch egress block IPv4/IPv6/DoH/redirect/DNS rebinding. (macOS và Linux: lặp lại G2 của OS đó khi bật theo D21–D23.)
- **G3 (Governance & Integration):** Pass `T18`–`T29` trên Git provider thật; chứng minh bất biến digest và fail-closed khi đổi commit/approval.
- **G4 (Recovery & Operations):** Pass `T30`–`T34`, diễn tập restore `control_epoch` (v2.10, D24), xác minh runbook `RB-01..RB-05` và đo RPO/RTO thực tế.
- **G5 (Pilot Sign-off):** Hoàn thành 30 task liên tiếp trên 2 repo pilot (`T40`) với 100% audit/evidence coverage và 0 lỗi P0/P1 mở.

---

## 14. Trạng thái bằng chứng & Đánh giá chất lượng thiết kế v2.9

### 14.1. Phân tách `SPECIFIED` / `SCHEMA-CHECKED` / `BLOCKED` / `NOT-RUN`

Không average các trạng thái thành một PASS duy nhất. Không tự nhận `RUNTIME-PASSED` cho miền chưa có evidence bundle trên môi trường thật.

| Miền hệ thống | Trạng thái | Giải trình & Điều kiện chuyển sang `RUNTIME-PASSED` |
|---|---|---|
| Kiến trúc, FSM, lock order, thuật toán claim | **SPECIFIED** | Đã rà soát chéo §5 ↔ §6.1 ↔ §6.3 ↔ §6.4; đã sửa mâu thuẫn lock order của v2.8. Thuật toán claim **chưa được hiện thực và chạy**. |
| DDL §6.4 và các ràng buộc DB | **SCHEMA-CHECKED (PG 16.15)** | 30/30 probe PASS trong phiên biên soạn (§6.5). Cần chạy lại trên PG 17 trước G1. |
| PostgreSQL concurrency slice (claim/deadlock/serialization) | **Báo cáo của tác giả v2.6, chưa tái lập** | v2.6 báo 31/31 PASS trên PG 17.12 cho core slice cũ. Schema đã đổi ở v2.9 nên kết quả đó **không áp dụng nguyên trạng**; phải chạy lại `T01`–`T06`, `T44`, `T47`, `T50`. |
| OpenAPI 3.1 / JSON Schema / Boss MCP Contract Pack | **STATIC-CHECKED (bản cũ)** | Contract pack `564db8e7...` chưa có các trường mới (`repository_id`, `required_trust_mode`, `control_epoch` trong credential, worker runtime versions). Phải cập nhật và chạy lại schema/fixture test. |
| Windows Worker Isolation & Egress | **BLOCKED (Runtime)** | Chưa có quyền truy cập Worker host. Cần chạy `T13`–`T17`, `T49`. |
| Worker macOS, Linux | **NOT-RUN** | Ngoài pilot; bật theo D21–D23 và gate từng OS. |
| OmniRoute CLI Compatibility Evidence | **BLOCKED (Runtime)** | Chưa chạy CLI thật qua OmniRoute. Cần 20/20 case `T39`. |
| End-to-End Debian–Worker–Git Integration | **NOT-RUN** | Cần `T24`–`T29` và `T40`. |

### 14.2. Bảng điểm đặc tả thiết kế (chấm độc lập, cùng rubric và trọng số với v2.6/v2.8)

**Ai chấm và giới hạn:** Bảng này do người biên soạn v2.9 chấm lại cho cả ba bản theo cùng rubric 10 nhóm. Người chấm cũng là người viết v2.9, nên điểm v2.9 có nguy cơ thiên lệch; điểm v2.6/v2.8 được hạ chủ yếu dựa trên lỗi đã **tái hiện bằng chạy thật** (§6.5) hoặc mâu thuẫn trích dẫn được trong văn bản. Không dùng bảng này thay acceptance gate.

| Nhóm đánh giá | Trọng số | v2.6 | v2.8 | v2.9 | Căn cứ chính |
|---|---:|---:|---:|---:|---|
| Architecture | 10% | 8,0 | 9,0 | 9,2 | v2.6 có sơ đồ tốt nhưng phần lớn chương chỉ ghi "giữ nguyên v2.2". v2.9 thu hẹp pilot còn Windows (ADR-07) và thêm ADR-08. |
| Multi-project / AuthZ | 10% | 6,0 | 7,5 | 9,2 | v2.8 tuyên bố composite FK toàn diện nhưng DB nhận 3 bản ghi chéo project khi chạy thật. v2.9 sửa và probe được. |
| FSM / Approval Workflow | 15% | 6,0 | 8,8 | 9,0 | v2.8 FSM 14 trạng thái tốt. v2.9 thêm FK digest cho decision, CHECK Owner-only cho `execution_authorization`, cột retry. |
| PostgreSQL / Consistency | 15% | 6,5 | 8,0 | 9,1 | v2.8: lock order §6.1 ngược §6.3; thiếu `repositories`, `project_budgets`, epoch hiện hành; FK `current_input` 3 cột. v2.9 sửa hết; claim chưa chạy nên chưa 9,5. |
| Worker Protocol | 10% | 6,0 | 8,8 | 8,9 | v2.9 thêm báo version runtime khi register và CHECK `stopped` cần Proof-of-Stop. |
| Security / Egress | 15% | 5,5 | 8,3 | 8,6 | v2.8 không cưỡng chế `isolated-vm` cho untrusted trong claim; không xử lý DNS rebinding. Giữ dưới 9 vì **chưa có runtime evidence** — đây là trần trung thực của mọi bản thiết kế chưa chạy. |
| Evidence / Integration | 10% | 6,0 | 8,7 | 9,1 | v2.9 seal `handoffs` bằng trigger, CHECK provenance khi `merged`, một integration mở mỗi task. |
| Compatibility | 5% | 6,5 | 8,0 | 9,0 | v2.8 khớp chỉ `(os_type, model_profile_id)`, không biết worker chạy CLI version nào. v2.9 khớp đủ tuple và CHECK 20/20 case. |
| Recovery / DR | 5% | 5,0 | 8,3 | 9,0 | v2.9 có `control_epochs`/`system_state`, credential gắn epoch, `claims_enabled` gate. |
| MVP / Operations | 5% | 7,5 | 8,5 | 9,0 | v2.6 có checklist sửa lỗi trung thực. v2.8 cộng sai điểm tổng (xem dưới). v2.9 thêm D19–D20, T41–T50, bằng chứng §6.5. |
| **Tổng có trọng số** | | **6,25** | **8,41** | **9,00** | |

**Ghi chú về điểm tự chấm cũ:** v2.8 tự chấm 9,51 nhưng chính các số trong bảng của nó cộng ra **9,495** (= 949,5 / 100), tức chưa đạt ngưỡng "≥ 9,5" mà nó tuyên bố. v2.6 tự chấm 9,54 — số học đúng, nhưng chấm cho một tài liệu mà phần lớn nội dung nằm ở v2.2 không đi kèm.

**Vì sao v2.9 không ghi ≥ 9,5:** Hai nhóm nặng nhất (Security 15%, PostgreSQL 15%) đang bị giới hạn bởi việc chưa có runtime evidence — isolation/egress trên Windows thật và concurrency test của thuật toán claim. Viết thêm chữ không nâng được hai nhóm này; chỉ chạy G1/G2 mới nâng được. Đường lên ≥ 9,5 là: chạy G1 trên PG 17 (PostgreSQL → ~9,5) và G2 trên Windows Worker (Security → ~9,3–9,5).

---

## 15. Changelog v2.8 → v2.9 và đối chiếu danh sách sửa của v2.6

| Mục v2.6 (Phần R/S) | Nội dung | v2.8 | v2.9 |
|---|---|---|---|
| P0-1 | Release fencing 6-tuple | Đã có | Giữ; thêm CHECK `release_reason` khớp `released_at` |
| P0-2 | Active-lease uniqueness độc lập | Đã có | Giữ |
| P0-3 | DDL bảng ngoài core | Phần lớn | Thêm `repositories`, `project_budgets`, `control_epochs`, `system_state` |
| P0-4 | Head-of-line / starvation | Một nửa (chỉ trong 1 project, "aging" thực chất là FIFO) | Duyệt nhiều project + aging thật |
| S1-1 | Lock order §6.1 ↔ §6.3 | **Vẫn mâu thuẫn** | Đã đồng bộ, có quy tắc cho transaction biết `task_id` trước |
| S1-2 | Composite FK artifacts / invalidations / budget / model_invocations | **Chưa có** (đã tái hiện lỗi) | Đã có, probe 5/5 chặn + 5/5 đối chứng dương |
| S1-3 | Claim giới hạn theo project có grant, cùng transaction | Đã có | Giữ, gộp vào vòng lặp project |
| S2-1 | Quyền DB role | Chỉ một dòng comment | Mục quyền role + trigger append-only |
| S2-2 | Test bổ sung | Một phần | Thêm `T41`–`T50` |
| S2-3 | Rerun migration | Chưa | Đã chạy schema-level trên PG 16.15; PG 17 vẫn là điều kiện G1 |
| R3-1 | Egress anti-bypass | Có, thiếu DNS rebinding | Thêm resolved-IP check |

**Thay đổi khác:** pilot chỉ Windows (D19); tham số công bằng claim (D20); `task_revisions.specification` bắt buộc có `scope_paths`, `protected_paths`, `acceptance_criteria`; `workers.concurrency_limit` cho phép 1–4 (MVP vẫn đặt 1 qua D08; giữ unique index `one_worker_slot` cho MVP, có ghi chú migration khi tăng); retention log 30 ngày ghi vào §10.2.

**Việc còn mở trước G1:** hiện thực thuật toán claim §6.3 bằng TypeScript + SQL và chạy `T01`–`T06`, `T44`, `T47`, `T50` trên PG 17; cập nhật contract pack OpenAPI/JSON Schema/MCP với các trường mới; chốt các quyết định "Chặn G0" ở §12.

---
### 15.1. Changelog v2.9 → v2.10

| Mục | Thay đổi |
|---|---|
| Phạm vi Worker | Thêm `macos` vào mọi CHECK `os_type` (§6.4: `workers`, `compatibility_profiles`). Mô tả Worker macOS/Linux ở §1, §7.4. |
| D19 | Sửa: pilot G2–G5 chỉ Windows; mở macOS/Linux theo D21–D23 thay cho "Linux sau G5". |
| D21–D24 (mới) | Mở rộng Worker; macOS chỉ `isolated-vm` trước spike; thời điểm Linux; định nghĩa lại G0 (enrollment và Compatibility Gate sang G2, diễn tập restore sang G4). |
| ADR-07 | Sửa theo D21–D23. |
| §14.1 | Linux Worker đổi từ DEFERRED sang NOT-RUN; thêm Worker macOS. |

*Kết thúc bản v2.10.*
