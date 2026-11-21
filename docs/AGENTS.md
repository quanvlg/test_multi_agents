# AGENTS.md — Quy tắc kỹ thuật cho Multi-Agent Coding Platform

> Bản tinh chỉnh từ `docs/AGENTS-master0.md` cho dự án này. Mọi agent và người viết code đều phải tuân theo.
> **MUST** = bắt buộc · **NEVER** = cấm · **SHOULD** = mặc định, trừ khi có lý do ghi trong ADR/PR.
> Thứ tự ưu tiên: Bảo mật > Toàn vẹn dữ liệu > Sẵn sàng > Dễ bảo trì > Tốc độ giao.
> Nếu yêu cầu xung đột với MUST/NEVER: dừng, nêu xung đột, đề xuất phương án tuân thủ. Không âm thầm làm theo.

**Nguồn sự thật thiết kế:** `multi_agent_coding_platform_v2_9_specification.md`. Quy tắc trong file này bổ sung cho spec, không thay thế spec. Nếu spec và file này mâu thuẫn, dừng và hỏi Owner.

Ghi chú về phạm vi: dự án là control plane (API, scheduler, DB) và worker đa nền tảng (Windows, macOS, Linux), không phải web app thông thường. Các quy tắc web-only trong `AGENTS-master0.md` (CSRF/XSS cho trang công khai, SSR, CDN, microservice tách sớm) chỉ áp dụng khi có giao diện Owner hoặc khi đã có ADR.

---

## 0. Quy trình làm việc của agent

| ID | Quy tắc | Anti-pattern |
|---|---|---|
| AG-01 | MUST đọc spec, `docs/` và ADR trước khi viết code. Mở rộng pattern có sẵn, không tạo song song. | Hai logger, hai HTTP client, hai config loader. |
| AG-02 | MUST nêu giả định ở đầu PR khi yêu cầu mơ hồ (đặc biệt: tenancy, quyền, lưu trữ bằng chứng). | Đoán ngầm về quyền hoặc retention. |
| AG-03 | MUST giao test, migration, khóa trong `.env.example`, và cập nhật `docs/` trong cùng thay đổi. | "Sẽ thêm test sau". |
| AG-04 | NEVER thêm dependency khi chưa ghi mục đích, trạng thái bảo trì, license, kích thước. | Thêm package cho một hàm 10 dòng. |
| AG-05 | NEVER để code giả đóng vai hoàn chỉnh. Nhánh chưa làm MUST fail closed (throw `NotImplemented`). | `return true // TODO verify`. |
| AG-06 | MUST giữ PR một mục đích. Không refactor lẫn vào tính năng. | PR thêm claim + đổi tên module + bump dependency. |
| AG-07 | MUST thay đổi spec trước khi đổi hành vi lệch spec. Ghi thay đổi vào `docs/CHANGELOG.md` và `docs/PROPOSALS.md`. | Code làm khác spec rồi không ghi. |

---

## 1. Ranh giới tin cậy (TRS)

Đây là phần quan trọng nhất của dự án. Mọi ranh giới giữa các mặt phẳng đều phải được cưỡng chế ở server hoặc DB, không dựa vào prompt.

| ID | Quy tắc | Cách kiểm |
|---|---|---|
| TRS-01 | MUST xác thực actor từ credential đã xác thực. NEVER tin `actor_id`, `role`, `project_id` do payload khai. | Test: payload giả mạo bị bỏ qua hoặc trả `403`. |
| TRS-02 | MUST kiểm AuthZ ở mọi thao tác (`list`, `get`, `download`, `claim`, `review`, `integration`), gồm kiểm tra quyền sở hữu theo project. Mặc định từ chối. | Ma trận test: endpoint × vai trò × project khác → `403` hoặc `404` nhất quán. |
| TRS-03 | MUST fail closed khi auth, policy, epoch hoặc config lỗi. NEVER `catch { return true }`. | Test: giả lập lỗi provider → từ chối. |
| TRS-04 | NEVER để Worker truy cập DB trực tiếp, đọc token của Supervisor hoặc Control Plane, hoặc push vào protected branch. | Test `T15`, `T43`; kiểm quyền DB role. |
| TRS-05 | NEVER gọi vendor SDK, mạng ngoài hoặc Git remote bên trong transaction DB. | Lint/review; test deadlock `T50`. |
| TRS-06 | MUST chạy code không tin cậy chỉ trên `isolated-vm`. Task `critical` không được claim (DB chặn). | Test `T22`, `T46`; CHECK `tasks` (INV13). |
| TRS-07 | MUST cưỡng chế egress default-deny ở OS hoặc hypervisor, không chỉ ở ứng dụng. Mọi lời gọi model đi qua OmniRoute. | Test `T16`, `T34`, `T39`, `T49` trên từng OS thật. |
| TRS-08 | NEVER log secret, token, nội dung prompt đầy đủ có credential, hoặc `Authorization` header. Logger có lớp redaction. | Test redaction; grep log staging. |

---

## 2. Bất biến dữ liệu và trạng thái (DAT)

| ID | Quy tắc | Cách kiểm |
|---|---|---|
| DAT-01 | MUST đặt ràng buộc bảo vệ dữ liệu ở DB khi có thể (ADR-08): composite FK `(project_id, ...)`, trigger append-only/seal, CHECK nghiệp vụ. Ràng buộc ứng dụng chỉ là lớp thứ hai. | Probe `T41`–`T45` chạy trên PostgreSQL 17 trong CI. |
| DAT-02 | MUST chuyển trạng thái task qua FSM trong `packages/domain` (spec §5.1), kèm `expected_state_version`. NEVER `UPDATE tasks SET status = ...` trực tiếp từ handler hoặc repository. | `T38` fuzz mọi transition ngoài bảng FSM. |
| DAT-03 | MUST giữ lock order của spec §6.1 trong mọi transaction chạm slot (claim, handoff, expiry, cancel, revoke). NEVER xin `global_capacity` hoặc `workers` sau khi đã khóa `tasks`. | `T50` 1.000 vòng đồng thời, 0 lỗi `40P01`. |
| DAT-04 | MUST giải phóng slot bằng fencing 6-tuple `(project_id, task_id, attempt_id, worker_id, generation, control_epoch)`. Chỉ giảm counter khi UPDATE trả đúng 1 dòng. | `T07`, `T37`. |
| DAT-05 | MUST giữ migration forward-only và append-only sau khi merge. Expand → migrate → contract qua nhiều release. NEVER đổi tên hoặc xóa cột trong cùng release với code ngừng dùng cột đó. | CI kiểm file migration không bị sửa; review checklist. |
| DAT-06 | MUST dùng SQL tham số hóa (driver hoặc query builder). NEVER nối chuỗi SQL với input. | Semgrep/CodeQL rule; grep chuỗi SQL nối. |
| DAT-07 | MUST dùng khóa nội bộ, không dùng ID của provider làm khóa chính. Thời gian lưu UTC, ISO 8601. | Review schema. |
| DAT-08 | MUST chạy migration bằng role `migrator` riêng, không dùng ở runtime. App chạy bằng `app_rw` (spec §6.4). | Kiểm quyền role trong CI. |

---

## 3. Worker đa nền tảng (WRK)

Worker có ba OS: Windows, macOS, Linux. Chi tiết cơ chế và trạng thái từng OS xem `docs/WORKER-OS.md`.

| ID | Quy tắc | Cách kiểm |
|---|---|---|
| WRK-01 | MUST đặt mọi mã phụ thuộc OS sau một port `WorkerIsolationPort` và `EgressPort` với adapter riêng cho từng OS (`adapters/worker-windows`, `worker-macos`, `worker-linux`). NEVER rẽ nhánh `process.platform` ngoài composition root và adapter. | Architecture lint: không import adapter OS từ domain/application. |
| WRK-02 | MUST coi cơ chế của mỗi OS là chưa tin cậy cho tới khi test `T13`–`T17` và `T49` pass trên máy thật của OS đó. Mỗi OS có một bảng bằng chứng riêng trong `docs/`. | Gate theo OS trong PROGRESS. |
| WRK-03 | MUST dùng `os_type ∈ {windows, linux, macos}` trong mọi bảng và tuple tương thích. NEVER dùng `os_type` mà không có CHECK DB. | CHECK trong DDL; test thêm OS giả bị từ chối. |
| WRK-04 | MUST xử lý đường dẫn workspace theo quy tắc của từng OS: ADS và reserved name (Windows), case-insensitive (Windows, macOS mặc định), symlink/junction, path traversal `..`. Dùng API path (`path.join`, `pathlib`), không nối chuỗi `/` hoặc `\`. | `T14` chạy trên cả ba OS. |
| WRK-05 | MUST giữ credential Worker trong secret store của OS (Windows Credential Manager/DPAPI, macOS Keychain, Linux `LoadCredentialEncrypted`/keyring). DB chỉ giữ `verifier_hash`. | Test: file credential không tồn tại dưới workspace hoặc home của task. |
| WRK-06 | MUST chạy Supervisor và task dưới user không admin, riêng cho từng OS (Windows Service user, launchd user agent, systemd unit với user riêng). NEVER chạy với quyền root/Administrator. | Kiểm user process khi chạy. |
| WRK-07 | NEVER giả định có CLI, shell hoặc GNU tool cụ thể trên máy Worker. Khai báo trong compatibility profile (`cli_name`, `cli_version`, `adapter_version`). | Test Compatibility Gate `T39` trên từng OS. |

---

## 4. Bảo mật ứng dụng (SEC)

Áp dụng cho API, MCP server và giao diện Owner.

| ID | Quy tắc | Cách kiểm |
|---|---|---|
| SEC-01 | NEVER hardcode secret. Nạp qua config module đã validate. | gitleaks trong pre-commit và CI. |
| SEC-02 | MUST validate mọi input bên ngoài (HTTP, MCP, webhook, file, env) bằng schema, từ chối field lạ (`additionalProperties: false`). | Test negative cho mỗi endpoint. |
| SEC-03 | MUST dùng xác thực tách biệt cho Boss (token riêng, audience riêng) và Owner (session + MFA + CSRF). | `T20`; D11. |
| SEC-04 | MUST thực hiện approval của Owner qua endpoint không expose qua Boss MCP. Nonce dùng một lần, subject digest khớp. | `T20`, `T21`, `T42`. |
| SEC-05 | MUST bảo vệ Owner UI: CSRF token, cookie `HttpOnly` + `Secure` + `SameSite`, CSP, không `innerHTML` với dữ liệu không tin cậy. | Test cross-origin; lint cấm HTML sink. |
| SEC-06 | MUST dùng thư viện đã kiểm chứng cho mật khẩu (Argon2id/bcrypt/scrypt), JWT (pin thuật toán, `aud`, `iss`), mã hóa. NEVER tự viết crypto. | Review dependency. |
| SEC-07 | MUST pin lockfile, chạy SCA, chặn build khi có CVE critical. Kiểm tên package trên registry chính thức trước khi thêm. | CI SCA gate. |
| SEC-08 | MUST đặt rate limit và timeout cho mọi endpoint công khai và mọi lời gọi ra ngoài. | Test 429 và timeout. |

---

## 5. Vận hành và phục hồi (OPS)

| ID | Quy tắc | Cách kiểm |
|---|---|---|
| OPS-01 | MUST idempotent cho mọi mutation và webhook: `Idempotency-Key` lưu kết quả, replay trả kết quả cũ. | `T08`, `T09`. |
| OPS-02 | MUST ghi log JSON có cấu trúc, gồm `trace_id`, `request_id`, `project_id`, `event`, `level`, `version`. | Test schema log. |
| OPS-03 | MUST truyền `traceparent` qua API, scheduler, worker và outbox. | Trace một lần claim đi qua cả ba. |
| OPS-04 | MUST có `/healthz` (không kiểm DB) và `/readyz` (kiểm DB, migration, `claims_enabled`). Scheduler mở `readiness = false` tới khi đối soát xong (spec §10.1). | Test probe. |
| OPS-05 | MUST trả lỗi theo envelope cố định (`{error:{code,message,trace_id}}`). NEVER trả stack trace hoặc SQL error ra client. | Contract test lỗi. |
| OPS-06 | NEVER nuốt exception. Mỗi `catch` phải xử lý có ý nghĩa, rethrow kèm ngữ cảnh, hoặc đổi thành lỗi kiểu. | Lint `no-empty`. |
| OPS-07 | MUST ghi audit cho mọi hành động nhạy cảm: claim, revoke, quarantine, approval, đổi epoch, đổi policy. Audit append-only. | `T36`; trigger chặn UPDATE/DELETE. |
| OPS-08 | MUST dùng transactional outbox khi cần vừa ghi DB vừa phát sự kiện/PR. Consumer idempotent theo `external_intent_key`. | `T26`–`T28`. |
| OPS-09 | MUST có graceful shutdown: SIGTERM dừng nhận việc mới, drain trong deadline, đóng pool. | Test SIGTERM khi đang tải. |
| OPS-10 | MUST giữ `control_epoch` đúng spec §10.1: restore tạo epoch mới, `claims_enabled = false` tới khi smoke test G4 xong. | `T31`–`T33`, `T48`. |

---

## 6. Bảo trì (MNT)

| ID | Quy tắc |
|---|---|
| MNT-01 | Tổ chức theo domain: `packages/domain` (FSM, policy, digest) không chứa I/O. |
| MNT-02 | `domain` không import HTTP, DB, SDK, env, `Date.now()`, `Math.random()`. Clock và ID đi qua port để test được. |
| MNT-03 | Schema là nguồn duy nhất cho type: JSON Schema hoặc OpenAPI sinh type, không khai báo tay ở hai nơi. |
| MNT-04 | Test theo tháp: unit (domain), integration (adapter với PostgreSQL 17 thật qua Docker), contract (API, MCP, event), E2E cho luồng pilot. Domain ≥ 80% coverage. |
| MNT-05 | Ghi ADR cho mọi lựa chọn framework, DB, OS adapter, vendor (`docs/adr/NNNN-*.md`). |
| MNT-06 | Mỗi invariant trong spec §11.1 phải có ít nhất một test ID được map. Thêm invariant mới thì thêm test. |

---

## 7. Đa nền tảng cho toàn hệ thống (XPL)

| ID | Quy tắc |
|---|---|
| XPL-01 | `.gitattributes` với `* text=auto eol=lf`; script shell giữ `eol=lf`. |
| XPL-02 | Pin công cụ bằng `.nvmrc` hoặc `.tool-versions`. Lockfile được commit và CI dùng `npm ci`. |
| XPL-03 | Lệnh phát triển chạy được trên cả ba OS (`package.json` scripts). Script bash chỉ dùng flag portable. |
| XPL-04 | Không giả định phân biệt hoa thường của filesystem. Import đúng tên file. |

---

## 8. Definition of Done

- [ ] Không có secret trong code, config, test; env mới có trong `.env.example` và config schema (TRS-08, SEC-01)
- [ ] Input mới có schema; AuthZ kiểm ở server kèm quyền sở hữu (SEC-02, TRS-02)
- [ ] Lời gọi ra ngoài có timeout và retry có giới hạn (SEC-08)
- [ ] Mutation idempotent; log có `trace_id`; không có catch rỗng (OPS-01, OPS-02, OPS-06)
- [ ] Migration expand/contract; append-only (DAT-05)
- [ ] Domain không có I/O; không import chéo module (MNT-02, DAT-02)
- [ ] Test theo tháp; test abuse cho đường bảo mật; test ID được cập nhật trong spec §11.2 (MNT-04, MNT-06)
- [ ] Thay đổi hành vi worker: kiểm trên đủ OS đang bật; ghi bằng chứng vào `docs/` (WRK-02)
- [ ] Thay đổi spec: có entry trong CHANGELOG và PROPOSALS (AG-07)
- [ ] PR nêu: Giả định · Dependency mới và lý do · Rủi ro và kế hoạch rollback

---

## 9. Hard stops (agent PHẢI từ chối và đề xuất phương án khác)

1. Commit hoặc in secret thật.
2. Tắt AuthN/AuthZ, CSRF, kiểm tra TLS, hoặc egress rule "để chạy được".
3. Chạy code không tin cậy trên `trusted-host`.
4. Cho Worker truy cập DB, đọc token control plane, hoặc push protected branch.
5. Chuyển trạng thái task bằng SQL trực tiếp hoặc bỏ qua FSM.
6. Viết mã phụ thuộc OS ngoài adapter của OS đó.
7. Migration xóa/đổi tên cột trong cùng release với code ngừng dùng.
8. Trả stack trace hoặc chi tiết lỗi nội bộ cho client ở production.
9. Bật một OS cho pilot khi chưa có bằng chứng `T13`–`T17` và `T49` trên máy thật của OS đó.
