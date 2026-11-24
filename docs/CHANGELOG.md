# Nhật ký thay đổi

## 2026-11-24 - Phase 3, lượt 8: guard cấu hình CI (T23, hướng 2)
- `src/ci-config-guard.ts`: `guardCiConfig` chặn file thuộc `.github/` ở đường dẫn hiện tại hoặc cũ (đổi tên). Chuẩn hóa `./`, `\`, hoa thường để không lách. Chặn `diff_unavailable` khi diff bị cắt cụt hoặc đủ 300 file.
- `github-port.ts`: `compareFiles(baseRef, headSha)` dùng `/compare/{base}...{head}` (ba chấm, từ điểm chung).
- `merge-flow.ts`: guard chạy sau kiểm head và trước cổng workflow, vì workflow có thể bị sửa để luôn xanh. Lý do mới: `ci_config_modified`, `diff_unavailable`.
- Quyết định: bảo vệ toàn bộ `.github/`, không chỉ `workflows/`, để fail-closed. Có thể nới sau nếu cần.
- Test: `ci-config-guard.test.ts` 7, flow thêm 2, github-port thêm 1 (fetch giả). Live thêm 2 (`test/github-live.int.test.ts`): PR sửa `.github/actions/...` bị chặn không merge, `main` không đổi; PR file thường không bị guard chặn.
- Kết quả: `check` xanh, `tsc` sạch, integration 112/112 (live bỏ qua khi không có token trong phiên), đồng thời 21/21. Live 5/5 khi có token.
- Chưa làm: E2 độc lập (workflow do Owner quản lý, D18), nên chưa đặt `merged`.

## 2026-11-24 - Phase 3, lượt 7: provenance khi merge (T25)
- `src/merge-provenance.ts`: `recordMergeProvenance` ghi `merge_method`, `resulting_commit` vào `integration_runs` và audit `integration_merge_recorded` (actor `integration_service`). Từ chối khi PR head gốc không khớp `head_commit` của run (`head_mismatch`) hoặc run không còn mở.
- Quyết định: không đặt `state = merged`. CHECK của DB bắt buộc `e2_check_run_ref`, mà E2 độc lập (T23) chưa có. Dùng một workflow thường làm E2 giả sẽ sai INV12, nên em không làm.
- Test (`integration-outbox.conc.test.ts`, 3 test trên `platform_conc`): ghi provenance và giữ `pr_opened`; head không khớp không ghi; DB chặn `merged` thiếu E2 (23514).
- Chưa làm: squash merge live (cần check xanh, chậm), kiểm base đổi khi squash, đặt `merged`, T27.
- Kết quả: `check` xanh, `tsc` sạch, integration 112/112, đồng thời 21/21 (11 đồng thời cũ, 7 outbox, 3 mới). Integration 112/112 với 3 test live bỏ qua vì phiên này không có token.

## 2026-11-24 - Phase 3, lượt 6: cổng merge T24 bằng actions/runs
- `src/merge-gate.ts`: `mergeGate` thuần. Chặn `head_changed`, `required_run_missing`, `required_run_not_successful`. Dùng run mới nhất của mỗi workflow bắt buộc, khớp đúng head.
- `src/merge-flow.ts`: `mergeWhenGreen` lấy ref nhánh làm nguồn sự thật (PR head có thể trễ, lệch thì chặn). Merge với khóa SHA (`PUT pulls/{n}/merge` kèm `sha`), GitHub 409 thì trả `blocked`.
- `src/github-port.ts`: thêm `getPr` (kèm `headRef`), `getRefSha`, `listRunsForSha` (quyền Actions: read), `mergePr`.
- Test: `merge-gate.test.ts` 7, `merge-flow.test.ts` 6, `github-port.test.ts` 12 (fetch giả). `github-live.int.test.ts` 3 test live trên repo thật: đọc `actions/runs` của `main`, đối soát, và T24 với head đổi sau khi duyệt (bị chặn, không merge, `main` không đổi). Dọn PR và nhánh trong `finally`.
- Phát hiện khi chạy live: PR head trễ so với ref vài giây sau khi đẩy commit. Đây là lý do cổng dùng ref. Lần đầu test đọc PR head và ref ngay nên lỗi, em đã sửa.
- Quyết định: không cần quyền Checks. Dùng `actions/runs` theo lựa chọn đã thống nhất.
- Kết quả: `check` 78 unit test, `tsc` sạch, integration 112/112 (3 live bỏ qua khi không có token trong phiên đó), đồng thời 18/18. Live 3/3 khi có token.
- Chưa làm: T25 (provenance khi merge), T27, ghi `integration_runs` khi merge, E2 (T23).

## 2026-11-24 - Phase 3, lượt 5: kiểm adapter GitHub trên repo thật
- `test/github-live.int.test.ts` chạy khi có `GITHUB_TOKEN` (từ `~/.zshrc`, không ghi vào repo). Luồng: đối soát rỗng, tạo nhánh `agent/live-*` từ `main`, tạo commit thử qua Contents API, tạo PR, tìm lại bằng marker, gọi lại `ensureBranch` với SHA hiện tại, rồi đóng PR và xóa nhánh trong `finally`.
- Kết quả: đạt. Repo không còn PR mở và không còn nhánh thử.
- Phát hiện từ provider thật: GitHub trả 422 khi PR không có commit khác base. Adapter chưa xử lý; luồng thật cần Supervisor đẩy commit trước.
- Token cần quyền Contents và Pull requests read/write trên repo test. Phiên bản đầu thiếu quyền ghi, nên bước tạo nhánh bị 403.
- Kết quả chung: `check` 61 unit test, integration 112/112 (1 live bỏ qua khi không có token; có token thì chạy), đồng thời 18/18.

## 2026-11-24 - Phase 3, lượt 4: adapter GitHub và tiến độ Integration
- `src/github-port.ts`: `GitHubGitPort` gọi REST qua `fetch` được tiêm vào. `ensureBranch` fail-closed khi nhánh trỏ sai SHA (không ghi đè). `findPr` lọc theo `owner:branch` và khớp marker. `createPr` POST `/pulls`. Lỗi không đưa token hay nội dung phản hồi vào thông báo.
- `src/integration.ts`: `GitPort` đổi thành `ensureBranch`, `findPr`, `createPr`. `branchFor` xác định nhánh `agent/<khóa 16 ký tự>`. Đối soát trước khi tạo PR.
- Test: `test/github-port.test.ts` 8 test (fetch giả). `test/github-live.int.test.ts` chỉ chạy khi có `GITHUB_TOKEN`, hiện bị bỏ qua.
- Kết quả: `check` 61 unit test xanh, `tsc` sạch, integration 112/112 (1 bỏ qua), đồng thời 18/18.
- Blocker: không có token GitHub và `gh` chưa cài, nên chưa chạy được T24 và chưa kiểm PR thật trên `test_multi_agents`.
- Chưa làm: merge và provenance (T25, T27), E2 verifier (T23).

## 2026-11-24 - Phase 3, lượt 3: Outbox và Git Integration (T26, T28, T29)
- `src/outbox.ts`: `appendDomainEvent` (sequence khóa theo task), `leaseDue` (visibility timeout, `for update skip locked`), `ackDelivered` và `nackFailed` có fencing theo attempt, `purgeDeliveredOutbox` chỉ xóa delivered quá hạn. Dead letter sau 8 lần (`OUTBOX_MAX_ATTEMPTS`), backoff 30 giây nhân đôi, tối đa 1 giờ.
- `src/integration.ts`: `queueIntegration` dedupe bằng `external_intent_key` (UNIQUE), `consumeOnce` tách DB khỏi lệnh gọi Git. Đối soát bằng marker trước khi tạo PR. Tên nhánh `agent/<khóa>` xác định trước.
- Test `test/integration-outbox.conc.test.ts` chạy trên `platform_conc` với giao dịch commit thật: 7 test. T26 (timeout sau khi tạo PR), T28 (crash trước ack, lease hết hạn, không tạo PR thứ hai), T29 (pending không bị xóa), dedupe, fencing, dead letter.
- Kết quả: integration 112/112, đồng thời 18/18 (11 cũ + 7 mới), `npm run check` xanh, `tsc` sạch.
- Quyết định tự chủ: consumer không nack khi crash (mô phỏng tiến trình chết, để lease hết hạn). Đây là cách hiểu của em về "crash", cần xác nhận lại.
- Chưa làm: Git provider thật, merge và provenance (T24, T25, T27), E2 verifier (T23).

## 2026-11-24 - Phase 3, lượt 2: Approval (T20–T22)
- `apps/orchestrator-scheduler/src/approval.ts`: `createApprovalRequest`, `decideApproval` (AuthZ theo vai trò và `approve_risk`, nonce HMAC, hết hạn, subject, replay), `invalidateApprovalsForTask` (idempotent).
- Nonce là HMAC-SHA256(khóa server, request|subject|actor). Không thêm bảng nonce, vì spec không có. Khóa server chưa đưa vào config (truyền qua tham số).
- `test/fixtures.ts`: thêm tùy chọn `risk` (mặc định `low`, hành vi cũ không đổi).
- `test/approval.int.test.ts`: 12 test (T20 7, hết hạn/cross-project 2, T21 1, T22 2). Tích hợp 112/112, đồng thời 11/11, `npm run check` xanh.
- Quyết định tự chủ: nonce không lưu trạng thái đã phát hành, nên một nonce hợp lệ vẫn dùng được cho đến khi actor quyết định (UNIQUE của DB chặn lần thứ hai). Cần xác nhận với đặc tả "nonce một lần".

## 2026-11-24 - Phase 3, lượt 1: JCS, evidence_digest và Artifact Store (T18, T19)
- `packages/domain/src/jcs.ts`: canonicalize RFC 8785, `parseStrictJson` (từ chối key trùng lặp, NaN/Infinity, số đứng đầu 0), `canonicalManifestCore` (sắp xếp theo `artifact_id`, từ chối trùng).
- `packages/domain/src/artifact-verify.ts`: `verifyArtifact` phân loại finalized/quarantined với lý do `sha256_mismatch`, `size_mismatch`.
- `packages/platform/src/digest.ts`: `sha256Hex`. Đặt ở platform vì domain không được import `node:crypto` (`domain-is-pure`).
- `apps/orchestrator-scheduler/src/artifact-store.ts`: `registerArtifact` băm nội dung thật, ghi artifact và audit trong cùng transaction.
- `apps/orchestrator-scheduler/src/evidence.ts`: `evidenceDigest = SHA256(JCS(manifest_core))`.
- Test: domain 27/27; `evidence.test.ts`; `artifact-store.int.test.ts` 3/3. Tích hợp 100/100, đồng thời 11/11, `npm run check` xanh, audit 0, `tsc` sạch, PG 17.12.
- Thay đổi tooling: `scripts/` vào `tsconfig.json`; ESLint báo lỗi `no-loss-of-precision` ở vector số, đã dùng `Number("...")`.
- Chưa làm trong lượt này: approval nonce và invalidation (T20, T21, T22), Boss MCP, Integration Service, outbox (T26–T29), Owner UI, E2 verifier (T23). Chưa commit.

## 2026-11-24 - Phase 1b bước 13: đóng cổng G1 và spike macOS (lần 1)
- Nguyên nhân đỏ hàng loạt: container PG 17 mới không có schema, và repo không có bước nạp migration. Thêm `scripts/db-migrate.ts` (định dạng dbmate, bảng `schema_migrations`), chạy trước `test:integration` qua hook `pretest:integration`. Đây là lỗ hổng cả CI lẫn môi trường mới.
- Gắn ID cho probe: `T05`/`T41` (chéo project), `T42` (approval), `T43` (append-only, handoff seal), `T45` (trạng thái task). Không đổi nội dung probe.
- Ánh xạ đầy đủ test ID G1 → file đã ghi trong PROGRESS. Kết quả: integration 97/97, đồng thời 11/11, `npm run check` xanh, `npm run audit` 0 lỗ hổng, `npm run arch` pass. Chạy trên PostgreSQL 17.12.
- Thêm `scripts/` vào `tsconfig.json` để lint và typecheck được script.
- Spike macOS lần 1 (`docs/evidence/macos/spike-2026-11-24.md`): spike 1 BLOCKED (cần root), spike 2 thí nghiệm cho thấy kill theo PGID không diệt tiến trình đã `setsid`, spike 3 NOT-RUN (chưa cài Tart).
- Chưa làm (theo kế hoạch Phase 3): digest JCS RFC 8785. Chưa commit.

## 2026-11-21 - Phase 1b, bước 12: cấu hình ngân sách và mở lại project
- Cấu hình: `DAILY_COST_CAP_USD` (mặc định 2), `ATTEMPT_COST_CAP_USD` (mặc định 0,25), `DAILY_TOKEN_CAP` (không đặt = không giới hạn token).
- `src/budget-window.ts`: mở cửa sổ ngân sách theo UTC, idempotent.
- `src/project-admin.ts`: mở lại project tạm dừng, chỉ Owner, bắt buộc lý do, ghi audit.
- Test: cửa sổ ngân sách, mở lại (Boss và người ngoài bị từ chối), cấu hình mặc định. Tích hợp 97/97; đồng thời 11/11; npm run check đạt.

## 2026-11-21 - Phase 1b, bước 11: vượt ngân sách và trần token theo vai trò
- Owner quyết định: vượt ngân sách attempt thì khóa project đến khi xem xét; trần token theo bảng vai trò agent.
- `packages/domain/src/agent-roles.ts`: bảng trần theo vai trò, giữ chỗ theo cận trên.
- Migration `20261121040000_agent_role.sql`: cột `tasks.agent_role` (mặc định coder).
- Claim: trần token lấy theo vai trò; tham số `maxTokensAttempt` thành ghi đè tùy chọn.
- Quyết toán: usage vượt phần giữ chỗ attempt thì project status = paused và ghi audit `budget_overrun`. Chi tiêu chỉ cộng trong phần còn lại của cửa sổ.
- Test: 7/7 ngân sách (thêm vượt ngân sách, trần vượt cửa sổ, trần theo vai trò). Tổng: 93/93 tích hợp, 11/11 đồng thời, npm run check đạt.
- Lỗi test đã sửa: test dùng attempt để tạo chi tiêu nên tự kích hoạt tạm dừng; nay đặt chi tiêu trực tiếp. Fixture còn ghi đè trần token nên trần theo vai trò không áp dụng; đã bỏ.
- Còn mở: trần token ngày (hiện chỉ có USD).

## 2026-11-21 - Phase 1b, bước 10: ngân sách ngày 2 USD cộng dồn
- Chủ sở hữu xác nhận trần ngày 2 USD (cộng dồn qua attempt). Trần attempt 0,25 USD giữ nguyên.
- Migration `20261121030000_budget_spent.sql`: thêm `spent_tokens`, `spent_cost_micros` vào `project_budgets`; ràng buộc DB `reserved + spent ≤ max`.
- Claim kiểm trần có tính chi tiêu đã quyết toán. Quyết toán cộng chi tiêu thực tế và trả phần giữ chỗ.
- 4 test trong `test/budget.int.test.ts`. Kết quả: 90/90 tích hợp; 11/11 đồng thời; npm run check đạt.
- Lỗi trong test đã sửa: helper cũ đưa task thứ hai về draft nên test chặn đạt một cách tầm thường. Thêm khẳng định task còn ready.
- Còn mở: usage thực tế có thể vượt trần attempt (provider vượt giới hạn); hiện chưa chặn ở quyết toán, cần quyết định.

## 2026-11-21 - Phase 1b, bước 9: vai trò DB
- Migration `20261121020000_db_roles.sql`: vai trò NOLOGIN `migrator` (sở hữu mọi bảng), `app_rw`, `retention_job`.
- app_rw: SELECT/INSERT/UPDATE; bỏ UPDATE trên 7 bảng append-only; không DELETE, TRUNCATE, ALTER, CREATE.
- retention_job: SELECT và DELETE trên outbox_events và artifacts; RLS giới hạn dòng (delivered, không legal_hold).
- 9 test quyền (`test/db-roles.int.test.ts`) chuyển vai trò bằng SET LOCAL ROLE.
- Phát hiện khi viết down: vai trò là đối tượng cấp cụm, không xóa được khi database khác còn dùng. Down chỉ hoàn tác quyền trong database hiện tại.
- Kết quả: 86/86 test tích hợp; 11/11 test đồng thời; npm run check đạt; down rồi up đã thử thành công trên platform_conc.

## 2026-11-21 - Phase 1b, bước 8: mock Worker và kịch bản giao thức
- `renewLease` (heartbeat, lease 90 giây) và `retryDue` (retry_wait → ready) trong `lifecycle.ts`.
- `test/harness/mock-worker.ts`: giả lập Worker qua các thao tác control plane, đồng hồ tiêm vào.
- `test/committed-fixtures.ts`: tách fixture commit dùng chung cho test đồng thời và test giao thức.
- `test/worker-protocol.conc.test.ts`: 6 kịch bản (zombie, quarantine, epoch, hủy với Proof-of-Stop, heartbeat sau hết hạn, đường đi bình thường).
- `test:concurrency` chạy tuần tự (`--no-file-parallelism`): hai file cùng TRUNCATE một database gây deadlock khi chạy song song.
- Kết quả: 11/11 test trên platform_conc (2 lần liên tiếp); 77/77 test tích hợp; `npm run check` đạt.
- Giới hạn: mô phỏng trong tiến trình, chưa có kênh HTTP và lỗi mạng thật.

## 2026-11-21 - Phase 1b, bước 7: test đồng thời và sửa deadlock
- Thêm `src/dag.ts` (thêm cạnh phụ thuộc, khóa project trước khi kiểm chu trình) và `test/concurrency.conc.test.ts`: T01, T02, T03, T06, T50.
- Chạy trên database riêng `platform_conc` (dữ liệu commit thật; script `npm run test:concurrency`).
- **Deadlock 40P01 thật** (T50): `expireLease` khóa `task_leases` trước `global_capacity`, đảo lock order §6.1. Đã sửa: chỉ đọc ứng viên không khóa, rồi khóa theo đúng thứ tự và kiểm lại. Sau sửa, 3/3 lần chạy T50 không có deadlock.
- **Lỗi logic thật** (T50): lease hết hạn lúc task ở `cancel_requested` làm FSM từ chối. Đã sửa theo §5.2/§7.3: lease chuyển expired, giữ slot và task tới khi có Proof-of-Stop; `confirmCancel` chấp nhận lease hết hạn khi có bằng chứng.
- Kết quả: 5/5 test đồng thời đạt; 77/77 test tích hợp; `npm run check` đạt.

## 2026-11-21 - Phase 1b, bước 6: idempotency, AuthZ, retention
- `src/idempotency.ts`: giữ chỗ key cùng transaction, lưu kết quả 2xx, gỡ key khi lỗi nghiệp vụ.
- `src/operations.ts`: handoff có idempotency (T09: retry không tạo handoff thứ hai).
- `src/authz.ts`: ma trận quyền theo project; khác project trả 404, thiếu quyền trả 403.
- `src/retention.ts`: dọn artifact, bỏ qua artifact có legal_hold (T36).
- 7 test trong `test/ops.int.test.ts` (T08, T09, T35, T36, T37). Test tích hợp 77/77; `npm run check` đạt.
- Chưa làm: vai trò DB `app_rw`, `retention_job`, `migrator` (cần bổ sung migration và test quyền).

## 2026-11-21 - Phase 1b, bước 5: vòng đời attempt
- `apps/orchestrator-scheduler/src/lifecycle.ts`: handoff, advanceAttempt, expireLease, requestCancel, confirmCancel, revokeAttempt. Giải phóng slot một lần, đối chiếu 6-tuple, khóa theo §6.1.
- `packages/domain`: thêm cạnh `lease_expired` (executing → retry_wait), theo §5.1.
- 14 test vòng đời: T04, T07, T10, T11, T12, và các trường hợp biên. Test tích hợp 70/70 đạt; `npm run check` đạt.
- Giả định đưa vào code: backoff retry 60 giây; handoff chuyển attempt sang succeeded.
- Lỗ hổng phát hiện: `project_budgets` không có cột chi tiêu đã quyết toán. Sau khi quyết toán, trần ngân sách không cộng dồn được. Cần Owner duyệt thay đổi DDL.

## 2026-11-21 - Phase 1b, bước 4: thuật toán claim §6.3
- `apps/orchestrator-scheduler/src/claim.ts`: claim 13 bước, idempotency, lock order §6.1, SKIP LOCKED, aging, kiểm rủi ro cao, ngân sách, trust mode, epoch.
- Test: 18 test trong `apps/orchestrator-scheduler/test/claim.int.test.ts`, gồm T44, T46, T47, T48 và các điều kiện chặn.
- Trạng thái: `npm run check` đạt; test tích hợp 56/56 đạt trên PostgreSQL 17.12.
- Chưa làm: test đồng thời T02, T03 (bước 7), ánh xạ HTTP 200/204/410/503/409 (bước 6), lấy epoch từ credential thật.

## 2026-11-21 - Phase 1b, bước 3: FSM và sửa lỗ hổng approval
- Migration `20261121010000_approval_role_guard.sql`: trigger chặn quyết định có vai trò khác `required_role` (SQLSTATE 23514). Sửa probe không đạt ở bước 2.
- `packages/domain`: FSM task (§5.1) và attempt (§5.2), test T38 bao phủ 196 cặp trạng thái. Giả định `claimed`/`starting` → `expired` được ghi rõ trong code, cần xác nhận.
- Kết quả: 36/36 probe đạt; 34 unit test đạt; `npm run check` đạt.

## 2026-11-21 - Phase 1b, bước 2: probe DDL
- Thêm `packages/platform/test/db-probes.int.test.ts`: 36 probe, mỗi probe chạy trong transaction và ROLLBACK.
- Kết quả trên PostgreSQL 17.12: 35 đạt, 1 không đạt.
- Probe không đạt: Boss quyết định approval `execution_authorization`. DDL cho phép, khác với spec §6.5. Đây là lỗ hổng thật của thiết kế, chưa sửa vì cần Owner duyệt.
- `npm run check` đạt sau khi format file test.

## 2026-11-21 - Phase 1b, bước 1: lược đồ lõi
- Thêm `db/migrations/20261121000000_core_schema.sql`: DDL §6.4 spec v2.10 (có `macos`), kèm phần down xóa theo thứ tự ngược.
- Áp dụng lên PostgreSQL 17.12 (dev, cổng 55432): 31 bảng, 8 trigger. Rollback và áp dụng lại đều thành công.
- Dùng dbmate 2.38.2 qua image Docker (chưa ghim digest).

## 2026-11-21 - Repo pilot và ngân sách test
- Tạo repo private `quanvlg/mac-pilot-app` (commit `c6bae44`): thư viện slugify tiếng Việt, 6 test, CI lint + test.
- D16 giai đoạn test: trần ngày 2 USD, trần attempt 0,25 USD. Backup tạm trên host, ghi rõ không đạt RPO/RTO.

## 2026-11-21 - Owner cung cấp D01, D03, D04, D16 và hạ tầng
- D01: Claude Code 2.1.326. D03: Tailscale (thay cho WireGuard đã đề xuất). D04: GitHub `quanvlg/multi-agent-coding` (private, trống).
- D16: trần ngày 1 USD; trần theo attempt chưa có, tạm bằng 1 USD, chờ xác nhận.
- Máy Windows `pci3` nằm trong tailnet. Backup hiện nằm trên cùng Debian nên chưa đạt D06.

## 2026-11-21 - Chốt D01–D20 và bổ sung Prettier, npm audit
- Chốt phần lớn D01–D20 (ADR-11). Còn chờ Owner: D01, D04 (provider, repo), D06 (backup off-host), D09, D16, máy Windows, xác nhận tạo remote GitHub.
- Thêm Prettier (`format`, `format:check` trong `check`). Không format `docs/`, `tools/`, `infrastructure/`, `contracts/`, `*.md`, và file do skill web-master sinh.
- Thêm `npm run audit` (high trở lên) vào CI. Audit báo 2 critical và 1 moderate do vitest v3 kéo `tinypool` cũ; nâng vitest lên v5 để sửa. Đã chạy lại toàn bộ kiểm tra sau nâng cấp: `npm run check` và test tích hợp PG 17 đều pass.
- Sự cố: `prettier --write` ban đầu đổi định dạng `tools/docs-builder/build.ts` và `docker-compose.web-master.yml`. Đã khôi phục từ bản gốc trong skill web-master và loại hai file khỏi Prettier.

## 2026-11-21 - Phase 0 và Phase 1a (triển khai)
- Owner duyệt D21–D24 theo đề xuất. Tạo `multi_agent_coding_platform_v2_10_specification.md` (v2.9 giữ nguyên): thêm `macos` vào `os_type`, sửa D19 và ADR-07, thêm D21–D24, sửa G0/G4 theo D24.
- Tách ADR-01..08 và thêm ADR-09 (stack), ADR-10 (Worker đa OS) vào `docs/adr/`. `git init`, chưa commit.
- Phase 1a: monorepo một package với `apps/*`, `packages/*`; TypeScript strict; ESLint strict; Vitest; dependency-cruiser; config fail-fast; logger có redaction; `/healthz` và `/readyz` cho API và scheduler; port `WorkerIsolationPort` với ba adapter fail closed; `docker-compose.dev.yml` (PG 17); `contracts/openapi.yaml`; CI workflow; README.
- Kiểm chứng: `npm run check` xanh (25 unit test); `npm run test:integration` xanh trên PostgreSQL 17.12 (2 test); rule kiến trúc đã được bắt vi phạm có chủ đích.
- Sửa lỗi: `.dependency-cruiser.cjs` bị rỗng do một lệnh ghi file sai (đã viết lại; trước đó kiểm tra kiến trúc "pass" là giả). Rule `domain-is-pure` đã giới hạn ở `src/` để không báo sai file test.
- Chưa làm: format, SCA, kiểm migration trong CI, trace ID tự động, entrypoint chạy được, validate OpenAPI, CI chưa chạy trên remote.

## 2026-11-21 - Phase 0 (review kế hoạch)
- Nạp DDL §6.4 vào PostgreSQL 17.12 trong container tạm: không lỗi, 31 bảng, 8 trigger. Chưa chạy probe.
- Viết lại PROGRESS: thêm Phase 1a (khung repo và tooling); mỗi phase có phụ thuộc và điều kiện xong theo test ID của gate; thêm sơ đồ phụ thuộc và rủi ro chính.
- Sửa lỗi kế hoạch: `T36` thuộc G1 (trước đây đặt ở Phase 4); Phase 3 không còn chờ Phase 2 (dùng mock worker); spike macOS tách khỏi control plane, làm được sớm.
- Bổ sung Phase 3: giao diện Owner (MFA, CSRF), contract pack đầy đủ, Control Board.
- PROPOSALS: thêm D24 (G0 trong spec yêu cầu việc cần code của G1); sửa dòng D19 mâu thuẫn với D21–D23; ghi chú `global_capacity` khi có nhiều Worker.
- Web master chạy ở cổng 8090 (cổng 8080 đã dùng cho dự án khác).

## 2026-11-21 - Phase 0
- Khởi tạo web master (`tools/docs-builder/`, `infrastructure/docs/`, `docker-compose.web-master.yml`); cài `markdown-it`, `mermaid`; dựng thử thành công 8 trang.
- Điền tài liệu kế hoạch từ spec v2.9: DESIGN, PROGRESS (Phase 0–5 theo gate G0–G5), DATABASE, API, RUNBOOK.
- Thêm trang Đề xuất & quyết định để Owner duyệt trước khi viết code.
- Chưa có code ứng dụng; chưa chạy DDL trên PostgreSQL 17.
- Thêm `docs/AGENTS.md`: bản tinh chỉnh từ `AGENTS-master0.md` cho dự án (ranh giới tin cậy, bất biến DB, worker đa nền tảng, bỏ quy tắc web-only).
- Thêm `docs/WORKER-OS.md`: mở rộng Worker sang macOS và Linux, ma trận cơ chế theo OS, thay đổi CHECK `os_type`, thứ tự đề xuất. Đây là đề xuất, chờ D21–D23.
- Cập nhật PROGRESS: tách Phase 2 thành Windows (pilot), Phase 2b (spike và macOS), Phase 2c (Linux).
- Cập nhật CLAUDE.md để trỏ đến AGENTS.md và WORKER-OS.md.
