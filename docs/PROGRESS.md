# Kế hoạch và tiến độ

Mỗi phase là một mục `## Phase ...`. Dòng comment đặt trạng thái: `status` = todo | in-progress | done | blocked. Task là các dòng `- [ ]` / `- [x]`. Phần trăm tiến độ tính tự động.

Các phase bám theo cổng G0–G5 của spec §13. Điều kiện xong của mỗi phase là danh sách test ID của gate tương ứng, không phải số task đã tick. Chưa có code ứng dụng; mọi việc triển khai chờ Owner duyệt (xem trang Đề xuất & quyết định).

Sơ đồ phụ thuộc và rủi ro chính ở cuối trang.

## Phase 0 - Quyết định và chuẩn bị (G0)
<!-- status=in-progress start=2026-11-21 end= owner= -->
Chốt các quyết định chặn G0, chuẩn bị repo và hạ tầng. Điều kiện xong: mọi quyết định "Chặn G0" có giá trị; Owner duyệt kế hoạch; hạ tầng ở mục cuối sẵn sàng hoặc có ngày dự kiến.

- [x] Dựng web master và bộ tài liệu `docs/`
- [x] Tóm tắt spec v2.9 vào DESIGN, DATABASE, API, RUNBOOK
- [x] Viết CLAUDE.md và `docs/AGENTS.md` tinh chỉnh từ `AGENTS-master0.md`
- [x] Đề xuất và được duyệt mở rộng Worker sang macOS và Linux (D21–D23, 2026-11-21)
- [x] Được duyệt định nghĩa lại G0 (D24, 2026-11-21)
- [x] Nạp DDL §6.4 vào PostgreSQL 17.12: 31 bảng, 8 trigger, không lỗi (chỉ nạp schema, chưa chạy probe)
- [x] Owner duyệt kế hoạch và yêu cầu bắt đầu Phase 0 và 1a (2026-11-21)
- [x] Cập nhật spec thành v2.10 (`multi_agent_coding_platform_v2_10_specification.md`); v2.9 giữ nguyên
- [x] Tách ADR-01..08 của spec, thêm ADR-09 (stack) và ADR-10 (Worker đa OS) vào `docs/adr/`
- [x] `git init` (chưa commit, chưa có remote)
- [x] Chốt D02, D03, D05, D07, D08, D10–D15, D17–D20 (chi tiết và trạng thái trong `docs/adr/0011-quyet-dinh-chan-g0.md`)
- [x] Chốt D01 (Claude Code 2.1.326), D03 (Tailscale), D04 (GitHub `quanvlg/multi-agent-coding`, private)
- [x] Máy Windows `pci3` có trong tailnet (xác nhận từ Owner)
- [x] D09 (giai đoạn test): repo mới `quanvlg/mac-pilot-app` (private) đã tạo và đẩy commit `c6bae44`, có 6 test và CI
- [ ] Repo pilot thứ hai (chọn sau, chặn G5)
- [x] D16 (giai đoạn test): trần ngày 2 USD, trần attempt 0,25 USD
- [x] D16 giai đoạn test: trần ngày 2 USD cộng dồn (migration `20261121030000_budget_spent.sql`, test `test/budget.int.test.ts`), trần attempt 0,25 USD
- [x] Số token tối đa theo attempt theo vai trò agent (Owner duyệt): planner 8k–16k, architect 12k–20k, coder 8k–16k, reviewer 6k–12k, tester 4k–8k, debugger 8k–16k. Giữ chỗ theo cận trên. Migration `20261121040000_agent_role.sql`.
- [x] Usage vượt trần attempt: quyết toán tạm dừng project (status paused) và ghi audit `budget_overrun`; chờ Owner xem xét rồi mới mở lại. Chi tiêu chỉ cộng trong phần còn lại của cửa sổ.
- [x] Trần token ngày: không đặt (Owner), nhưng cấu hình được qua `DAILY_TOKEN_CAP`. Trần USD ngày 2 USD và trần attempt 0,25 USD là mặc định trong cấu hình.
- [x] Mở lại project vượt ngân sách: chỉ Owner (quyền approve_risk), bắt buộc có lý do, ghi audit `project_resumed` (`src/project-admin.ts`).
- [ ] CHỜ Owner: D06 đích backup off-host (backup hiện trên cùng Debian, chưa đạt)
- [x] Đã đẩy commit đầu tiên `1a31b86` lên `origin/main`
- [ ] BLOCKED: branch protection cho `main`. GitHub trả 403: repo private trên gói hiện tại không hỗ trợ. Chọn: nâng lên GitHub Pro, hoặc đổi sang public, hoặc chấp nhận không có protection và dựa vào quy trình PR + CODEOWNERS
- [ ] Cài Worker Windows trên `pci3` và chạy T13–T17 (G2)
- [ ] Cài reverse proxy TLS nội bộ trên Debian theo D03

## Phase 1a - Khung repo và tooling
<!-- status=in-progress start=2026-11-21 end= owner= -->
Phụ thuộc: stack đã duyệt (ADR-09). Điều kiện xong: `npm run check` xanh; ít nhất một test chạy trên PostgreSQL 17 xanh; ranh giới kiến trúc được cưỡng chế và đã được kiểm bằng vi phạm có chủ đích.

- [x] Cấu trúc: `apps/orchestrator-api`, `apps/orchestrator-scheduler`, `apps/worker-supervisor`, `apps/boss-mcp`, `packages/domain`, `packages/platform` (một package npm, path alias `@mac/*`; không dùng npm workspaces)
- [x] TypeScript strict, `.nvmrc` (26), lockfile, `.gitattributes`, `.editorconfig`
- [x] Lint (ESLint + typescript-eslint strict), typecheck, unit test (Vitest), một lệnh `npm run check`
- [x] Kiến trúc: dependency-cruiser cưỡng chế 4 rule (domain thuần, không import chéo app, adapter OS chỉ qua composition root, platform không phụ thuộc app); đã kiểm bằng vi phạm có chủ đích
- [x] Docker Compose dev: PostgreSQL 17 (`docker-compose.dev.yml`, cổng 55432)
- [x] Config module validate env khi khởi động, không in giá trị khi lỗi; `.env.example`
- [x] Logger JSON (pino) với redaction credential và Authorization
- [x] `/healthz` và `/readyz` cho API và scheduler; readiness scheduler = false tới khi reconcile xong
- [x] Port cơ chế Worker `WorkerIsolationPort` với adapter windows, macos (chỉ `isolated-vm`, D22), linux; chưa hiện thực đều fail closed
- [x] Test tích hợp PostgreSQL 17.12 (`npm run test:integration`) xanh cục bộ
- [x] `contracts/openapi.yaml`: 4 endpoint §9, error envelope, schema từ chối field lạ (đã kiểm cú pháp YAML; chưa validate schema bằng công cụ)
- [x] CI: `.github/workflows/ci.yml` (chạy check, test tích hợp trên PG 17, gitleaks)
- [ ] CI chưa chạy được vì chưa có remote; mới kiểm cục bộ
- [x] Format: Prettier (`npm run format:check` nằm trong `npm run check`)
- [x] SCA: `npm run audit` (high trở lên) chạy trong CI; hiện 0 lỗ hổng
- [ ] Kiểm migration append-only trong CI (chưa có migration nào; thêm ở Phase 1b)
- [ ] Trace ID tự động gắn vào log (OPS-02) và truyền `traceparent` (OPS-03): chưa làm
- [ ] Entrypoint chạy được (`main.ts` cho API và scheduler, bước đóng gói): chưa làm, thuộc Phase 1b
- [ ] Validate `contracts/openapi.yaml` bằng công cụ OpenAPI

## Phase 1b - Dữ liệu và Control Plane (G1)
<!-- status=done start=2026-11-21 end=2026-11-24 owner= -->
Phụ thuộc: Phase 1a. Điều kiện xong (đúng danh sách G1 của spec §13): `T01`–`T12`, `T35`–`T38`, `T41`–`T48`, `T50` xanh trên PostgreSQL 17.

- [x] Đưa DDL §6.4 (v2.10, có `macos`) vào `db/migrations/20261121000000_core_schema.sql` bằng dbmate. Đã áp dụng lên PostgreSQL 17.12: 31 bảng, 8 trigger, ràng buộc `os_type` có `macos`. Đã thử rollback và áp dụng lại: đạt. Chờ Owner duyệt bước này.
- [x] Viết probe §6.5 thành test tự động: `packages/platform/test/db-probes.int.test.ts`, 36 probe, 36/36 đạt trên PG 17.12 (chạy lại 2026-11-24). Không dùng con số 30 của spec vì spec không liệt kê đủ. File `probe_v29.sql` gốc không có trong repo. Các probe đã gắn ID: T05/T41 (chéo project), T42 (approval), T43 (append-only, handoff seal), T45 (trạng thái task).
- [x] Probe Boss quyết định `execution_authorization` đã được sửa bằng migration `20261121010000_approval_role_guard.sql` (trigger chặn quyết định sai vai trò, theo phương án (a) đã duyệt). Kết quả: 36/36 probe đạt.
- [x] FSM task (§5.1, 24 dòng → cạnh) và attempt (§5.2) trong `packages/domain`, có test T38: 196 cặp trạng thái, trạng thái kết thúc, không nhảy cóc. 34 unit test đạt.
- [ ] Giả định cần xác nhận: attempt `claimed`/`starting` → `expired` khi quá hạn start (spec §5.2 không ghi rõ cạnh này).
- [x] Nạp migration tự động: `scripts/db-migrate.ts` (định dạng dbmate, bảng `schema_migrations`), chạy trước `test:integration` qua hook `pretest:integration`. Trước đó CI và môi trường mới không có bước nạp schema nên mọi test tích hợp đỏ (2026-11-24).
- [ ] Digest JCS RFC 8785: chuyển sang Phase 3 (T19, G3). Không thuộc gate G1.
- [x] Idempotency key (`src/idempotency.ts`, dùng cho handoff và claim), AuthZ theo project (`src/authz.ts`: 404 khi không có membership, 403 khi thiếu quyền, membership bị tắt coi như không có), giữ chỗ pháp lý khi dọn dẹp (`src/retention.ts`). Test: T08, T09, T35, T36, T37 trong `test/ops.int.test.ts`, 7/7 đạt.
- [ ] Actor context từ credential thật (chưa có API layer; tạm truyền actorId)
- [x] Vai trò DB `app_rw`, `retention_job`, `migrator` (migration `20261121020000_db_roles.sql`): migrator sở hữu mọi bảng; app_rw không DELETE/TRUNCATE/ALTER/CREATE và chỉ SELECT/INSERT trên 7 bảng append-only; retention_job chỉ xóa outbox đã delivered và artifact không legal_hold (RLS). 9 test quyền trong `apps/orchestrator-scheduler/test/db-roles.int.test.ts`. Vai trò là NOLOGIN; tài khoản đăng nhập do Operator tạo.
- [x] Atomic Claim §6.3 (13 bước, idempotency, lock order §6.1) trong `apps/orchestrator-scheduler/src/claim.ts`. Test: 18 test trong `test/claim.int.test.ts` gồm T44, T46, T47, T48 và các điều kiện chặn (critical, dependency, max_attempts, ngân sách, rủi ro cao, vô hiệu hóa approval, idempotency). Chưa có test đồng thời T02, T03 (bước 7).
- [x] Handoff, expiry, cancel, revoke với fencing 6-tuple trong `apps/orchestrator-scheduler/src/lifecycle.ts`. 14 test trong `test/lifecycle.int.test.ts`: T04, T07, T10, T11, T12 và handoff, thu hồi, không giải phóng hai lần. Kiểm tra fence theo thứ tự: epoch (410), khớp 6-tuple (409), lease và attempt còn sống (410).
- [x] Dependency DAG, drain và control epoch: đã có test G1 (`src/dag.ts` với T06; drain T10 trong `lifecycle.int.test.ts`; epoch T48). Stop/pause đầy đủ là phạm vi Phase 4 (RB-xx).
- [x] Mock worker harness (bước 8): `test/harness/mock-worker.ts` giả lập giao thức qua các thao tác control plane, đồng hồ tiêm vào. 6 kịch bản trong `test/worker-protocol.conc.test.ts`: đường đi bình thường, zombie (generation cũ bị từ chối, handoff không tạo bản ghi), quarantine khi process còn sống, heartbeat sau hết hạn, rotate epoch, hủy khi mất kết nối với Proof-of-Stop. Giới hạn: giả lập trong tiến trình, chưa có kênh HTTP và lỗi mạng thật.
- [x] Test đồng thời T01, T02, T03, T06, T50 (`apps/orchestrator-scheduler/test/concurrency.conc.test.ts`, chạy trên database riêng `platform_conc`): 5/5 đạt. T50 chạy 1000 vòng và đã phát hiện một deadlock thật (đã sửa, xem CHANGELOG). T05 (composite FK cross-project) đã được kiểm bởi probe DDL, không chạy lại ở đây.
- [x] Bộ test cổng G1 (bước 13, 2026-11-24): integration 97/97, đồng thời 11/11 trên PG 17.12. Ánh xạ ID → file: T01, T02, T03, T06, T50 (`concurrency.conc.test.ts`); T04, T07, T10–T12 (`lifecycle.int.test.ts`); T08, T09, T35–T37 (`ops.int.test.ts`); T38 (`packages/domain/test/fsm-task.test.ts`); T44, T46–T48 (`claim.int.test.ts`); T05, T41–T43, T45 (`db-probes.int.test.ts`, 36/36).
- [ ] Cập nhật DATABASE.md và API.md theo những gì đã chạy được
- [ ] Giả định cạnh `expired` (attempt `claimed`/`starting`) và các mục còn lại của 1b không chặn G1; cần Owner xác nhận cạnh `expired` trước khi đóng spec.

## Phase 2 - Worker Windows (G2, pilot)
<!-- status=blocked start= end= owner= -->
Phụ thuộc: Phase 1b và máy Windows thật (đang thiếu). Điều kiện xong: `T13`–`T17`, `T49` xanh trên Windows thật; `T39` 20/20 cho cặp `(windows, CLI đầu tiên)`.

- [ ] Port `WorkerIsolationPort`, `EgressPort` và adapter `worker-windows` (WRK-01)
- [ ] Windows Service user riêng; enrollment bằng bootstrap token; credential trong Credential Manager/DPAPI
- [ ] Local journal nguyên tử; Proof-of-Stop bằng Job Object
- [ ] Quét workspace: path traversal, symlink/junction, ADS, case-collision, protected paths
- [ ] WFP block-all IPv4/IPv6; Local DNS/HTTP Broker; ghim IP chống DNS rebinding; fail-closed
- [ ] OmniRoute Compatibility Gate 20 case (`T39`)
- [ ] Test `T13`–`T17`, `T49` trên Windows thật; lưu bằng chứng vào `docs/evidence/windows/`

## Phase 2b - Worker macOS (spike, rồi G2-macOS)
<!-- status=in-progress start=2026-11-24 end= owner= -->
Phụ thuộc: D21, D22. Phần spike không cần control plane, nên làm được ngay sau Phase 0 trên máy macOS hiện có. Phần adapter cần Phase 1b. Điều kiện xong: kết quả spike được ghi lại; nếu bật macOS thì `T13`–`T17`, `T49`, `T14`, `T39` xanh trên macOS thật.

- [ ] Spike 1: pf có lọc egress theo user trên phiên bản macOS mục tiêu không. BLOCKED: cần root để đọc `/dev/pf`.
- [ ] Spike 2 (đã chạy thí nghiệm một phần): cách chứng minh dừng hết process khi không có cgroup hoặc Job Object. Thí nghiệm PGID: kill theo nhóm KHÔNG diệt tiến trình đã `setsid`. Cần cơ chế khác, chưa chọn.
- [ ] Spike 3: Virtualization.framework (qua Tart hoặc tương đương). NOT-RUN: chưa cài Tart, cần Owner duyệt.
- [x] Ghi kết quả vào `docs/evidence/macos/spike-2026-11-24.md`. Cập nhật WORKER-OS: còn lại.
- [ ] Adapter `worker-macos`: launchd user agent, Keychain, `isolated-vm`
- [ ] Test `T13`–`T17`, `T49`, `T14`, `T39` trên macOS thật
- [ ] Quyết định `trusted-host` trên macOS theo kết quả spike 1 và 2

## Phase 2c - Worker Linux (G2-Linux)
<!-- status=todo start= end= owner= -->
Phụ thuộc: Phase 1b và D23. Điều kiện xong: `T13`–`T17`, `T49`, `T14`, `T39` xanh trên Linux thật.

- [ ] Adapter `worker-linux`: systemd unit user riêng, `LoadCredentialEncrypted`/keyring
- [ ] nftables theo cgroup v2 hoặc UID, IPv4 và IPv6
- [ ] Proof-of-Stop: `cgroup.kill`, `cgroup.events populated 0`, kiểm `/proc`
- [ ] `isolated-vm`: KVM hoặc Firecracker
- [ ] Test trên Linux thật; lưu bằng chứng vào `docs/evidence/linux/`

## Phase 3 - Bằng chứng, Approval và Git (G3)
<!-- status=in-progress start=2026-11-24 end= owner= -->
Phụ thuộc: Phase 1b (dùng mock worker, không chờ Phase 2) và Git test repo. Điều kiện xong: `T18`–`T29` xanh trên Git provider thật.

- [x] Private Artifact Store, phần hash và size (`T18`): `apps/orchestrator-scheduler/src/artifact-store.ts` băm nội dung, so với khai báo, ghi `finalized` hoặc `quarantined` kèm audit `artifact_finalized`/`artifact_quarantined`. 3 test (`test/artifact-store.int.test.ts`). Còn mở: provenance (chưa có nguồn chuẩn để so) và ghi nội dung vào object store thật (hiện nhận `Uint8Array` do caller cung cấp). Handoff chưa đổi `validation_state` khi quarantine: đây là quyết định cần xác nhận.
- [x] Manifest JCS RFC 8785 (`packages/domain/src/jcs.ts`): canonicalize, parser nghiêm ngặt từ chối key trùng và NaN/Infinity, manifest sắp xếp theo `artifact_id`. `evidence_digest` trong `apps/orchestrator-scheduler/src/evidence.ts`. Test `T19`: 27 test domain và test evidence. Vector số lấy từ RFC 8785 §3.2.2.3. Chưa nối digest vào luồng handoff/review (Boss MCP, Phase 3 sau).
- [x] Approval Owner (T20–T22), phần lõi nghiệp vụ: `apps/orchestrator-scheduler/src/approval.ts`. `decideApproval` kiểm vai trò (Boss bị 403 khi request cần Owner), quyền `approve_risk` trong `project_memberships`, nonce HMAC gắn với request/subject/actor, hết hạn (410), subject đổi (422), replay (409), UNIQUE nonce ở DB. `invalidateApprovalsForTask` vô hiệu hóa approval khi revision/digest đổi (T21, idempotent). T22 đã có test end-to-end với claim. 12 test (`test/approval.int.test.ts`). Còn mở: endpoint HTTP (chưa có API layer), khóa HMAC đưa vào config, và nonce phát hành qua Approval UI.
- [ ] Giao diện Owner: đăng nhập + MFA, CSRF, xem và duyệt approval request
- [ ] Boss MCP Server: 22 tools, per-tool AuthZ, không SQL/shell/secret
- [ ] Hoàn thiện contract pack: 25 operations, 79 JSON Schema, 22 MCP tools (spec §9, §14.1)
- [ ] Integration Service: branch `agent/*`, PR có stable marker, merge provenance. Đã có: mở PR và đối soát bằng marker (`src/integration.ts`); adapter GitHub REST (`src/github-port.ts`), gồm đảm bảo nhánh, tìm PR, tạo PR, đọc PR và ref, đọc `actions/runs`, merge có khóa SHA; cổng merge T24 (`src/merge-gate.ts`, `src/merge-flow.ts`): ref nhánh là nguồn sự thật, head lệch thì chặn, workflow bắt buộc phải xanh trên đúng head, run mới nhất được dùng. Đã kiểm trên GitHub thật (quyền Actions đọc, không cần Checks): đối soát bằng marker, tạo và đóng PR thử, head đổi sau khi duyệt bị chặn mà không merge. Phát hiện: PR head trễ vài giây so với ref sau khi đẩy commit; GitHub trả 422 khi PR không có commit khác base. T25 (phần DB và provenance): `src/merge-provenance.ts` ghi `merge_method`, `resulting_commit`, kiểm PR head gốc khớp run; trạng thái giữ `pr_opened`, DB chặn `merged` thiếu `e2_check_run_ref` (test trên `platform_conc`, 3 test). Chưa có: đặt `merged` (cần E2 thật, T23), kiểm base đổi khi squash, squash merge live (cần check xanh, chậm), race cancel và merge (T27). T23 (phần kiểm cấu hình CI): `src/ci-config-guard.ts` chặn PR đụng `.github/` (kể cả đổi tên từ hoặc sang thư mục này, sau khi chuẩn hóa `./`, `\`, hoa thường) và chặn khi diff bị cắt cụt (300 file). Được gọi trong `mergeWhenGreen` trước cổng workflow. Test: 7 unit, 2 live trên repo thật (PR sửa `.github/actions` bị chặn; PR file thường không bị guard chặn). Chưa có: E2 độc lập (workflow do Owner quản lý, D18) để đặt `merged`.
- [x] Transactional outbox, `external_intent_key`, consumer dedupe (`src/outbox.ts`, `src/integration.ts`): lease có visibility, ack/nack có fencing theo attempt, dead letter sau 8 lần, `queueIntegration` dedupe bằng UNIQUE. Test: `test/integration-outbox.conc.test.ts`, 7 test gồm T26 (timeout sau khi tạo PR), T28 (crash trước ack), T29 (retention không xóa pending). Git ở đây là FakeGit; cần kiểm lại trên Git thật.
- [ ] CI verifier E2 do Owner quản lý (D18)
- [ ] Control Board và kênh cảnh báo (D10)

## Phase 4 - Phục hồi và Vận hành (G4)
<!-- status=todo start= end= owner= -->
Phụ thuộc: Phase 2 và Phase 3. Điều kiện xong: `T30`–`T34` xanh; runbook RB-01..RB-05 đã diễn tập; RPO/RTO đo được.

- [ ] Restore với `control_epoch` mới và `claims_enabled = false`
- [ ] Test `T30`–`T34`
- [ ] Diễn tập RB-01 đến RB-05, ghi kết quả vào RUNBOOK
- [ ] Đo RPO/RTO thực tế (mục tiêu RPO ≤ 24h, RTO ≤ 4h)
- [ ] Retention job theo spec §10.2

## Phase 5 - Pilot (G5)
<!-- status=todo start= end= owner= -->
Phụ thuộc: Phase 4. Điều kiện xong: `T40` (30 task liên tiếp trên 2 repo), 100% audit/evidence coverage, 0 lỗi P0/P1 mở.

- [ ] Cấu hình 2 repo pilot (D09) trên Worker Windows
- [ ] Chạy 30 task liên tiếp (`T40`)
- [ ] Rà soát audit và evidence coverage
- [ ] Owner ký nghiệm thu G5
- [ ] Quyết định bật macOS/Linux cho pilot mở rộng theo gate từng OS

## Phụ thuộc và rủi ro

**Phụ thuộc giữa các phase.** Đường găng là 0 → 1a → 1b → 3 → 4 → 5. Phase 2 (Windows) chỉ bị chặn bởi máy Windows thật, nên chạy song song với Phase 3. Phase 3 dùng mock worker để không phải chờ Phase 2.

```mermaid
flowchart LR
  P0["Phase 0<br/>Quyết định (G0)"] --> P1a["Phase 1a<br/>Khung repo"]
  P1a --> P1b["Phase 1b<br/>DB + Control Plane (G1)"]
  P0 --> S["Phase 2b<br/>Spike macOS"]
  P1b --> P2["Phase 2<br/>Worker Windows (G2)"]
  P1b --> P3["Phase 3<br/>Evidence + Git (G3)"]
  P1b --> P2c["Phase 2c<br/>Worker Linux"]
  S --> P2b["Worker macOS"]
  P1b --> P2b
  P2 --> P4["Phase 4<br/>Phục hồi (G4)"]
  P3 --> P4
  P4 --> P5["Phase 5<br/>Pilot (G5)"]
  HW["Máy Windows thật"] -.chặn.-> P2
```

**Rủi ro chính:**
1. Không có máy Windows Worker thì G2 và G5 không thể đóng. Đây là phụ thuộc hạ tầng duy nhất nằm trên đường tới pilot.
2. Thuật toán claim chưa từng được hiện thực (spec §14.1). Phase 1b là nơi phát hiện lỗi thiết kế muộn nhất có thể chấp nhận.
3. macOS có thể không có cơ chế egress theo user và Proof-of-Stop tương đương. Spike sớm để biết trước khi đầu tư adapter.
