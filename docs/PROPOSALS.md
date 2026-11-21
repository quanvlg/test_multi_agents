# Đề xuất và quyết định chờ duyệt

Trang này liệt kê những điểm Owner cần quyết định trước khi viết code, và những bổ sung đề xuất so với spec v2.9. Mục 1 là quyết định **chặn G0**; mục 2 là đề xuất kỹ thuật; mục 3 là lỗ hổng tài liệu tôi phát hiện khi đọc spec.

## 1. Quyết định chặn G0 cần Owner chốt

Spec §12 đề xuất giá trị mặc định cho từng mục. Cột "Đề xuất" là giá trị tôi khuyên giữ nếu không có lý do khác.

> **Cập nhật 2026-11-21:** đã chốt phần lớn D01–D20 theo đề xuất; các mục còn chờ giá trị cụ thể được ghi trong `docs/adr/0011-quyet-dinh-chan-g0.md`.

| ID | Quyết định | Người chốt | Đề xuất |
|---|---|---|---|
| D01 | CLI coding đầu tiên và version pin | Owner + Tech Lead | Một CLI duy nhất đạt Compatibility Gate (chưa chỉ định CLI cụ thể) |
| D02 | Runtime Worker Service và user không admin | Operator | Windows Service chạy user riêng + Supervisor broker |
| D03 | Mạng riêng và TLS | Operator | Tailscale/WireGuard + reverse proxy TLS nội bộ |
| D04 | Git credential theo repo và branch protection | Owner | Fine-grained token chỉ push `agent/*` |
| D05 | PR-first và required checks | Owner | Manual merge; bắt buộc E2 CI và Boss verdict |
| D06 | Artifact store và backup off-host | Operator | Volume riêng trên Debian + backup mã hóa hằng ngày |
| D07 | Trust mode cho pilot | Owner | `trusted-host` cho 2 repo nội bộ tin cậy; cấm code không tin cậy |
| D08 | Giới hạn đồng thời khởi điểm | Owner | 1 task/Worker, `global_capacity = 1` |
| D09 | Danh sách 2–3 repo pilot | Owner | **Cần tên repo cụ thể** |
| D11 | Tách xác thực Boss và Owner | Owner | Token riêng cho Boss MCP; Owner web session + MFA |
| D13 | Egress proxy và luật WFP/nftables | Operator | Local HTTP/DNS broker + block-all IPv4/IPv6 |
| D15 | Chính sách digest | Owner | JCS RFC 8785 cho mọi plan, result và approval |
| D16 | Trần ngân sách | Owner | Cảnh báo 80%, ngắt cứng 100% theo attempt và theo ngày — **cần số tiền/token cụ thể** |
| D17 | RPO/RTO | Operator | RPO ≤ 24h, RTO ≤ 4h; diễn tập trước G0 |
| D18 | CI verifier được bảo vệ | Owner | Workflow do Owner quản lý, Worker không sửa được |
| D19 | OS Worker cho pilot | Owner | Pilot G5 vẫn chạy trên Windows. Việc mở macOS/Linux xem D21–D23 (thay cho "Linux sau G5" của spec) |

Quyết định mới do yêu cầu mở rộng Worker đa nền tảng (xem [WORKER-OS.md](worker-os.html)):

| ID | Quyết định | Đề xuất | Ghi chú |
|---|---|---|---|
| D21 | **Đã duyệt theo đề xuất (2026-11-21).** Mở rộng Worker sang macOS và Linux trong phạm vi dự án | Đồng ý, nhưng bật theo gate từng OS. Windows vẫn là pilot | Đảo một phần D19 và ADR-07 của spec. Cần cập nhật spec thành v2.10 |
| D22 | **Đã duyệt theo đề xuất (2026-11-21).** macOS khi chưa qua spike | Chỉ nhận task `isolated-vm`; không bật `trusted-host` cho đến khi egress theo user và Proof-of-Stop được chứng minh | Vì pf theo user và Proof-of-Stop trên macOS đều chưa xác minh |
| D23 | **Đã duyệt theo đề xuất (2026-11-21).** Thời điểm Linux | Làm sau Phase 1b, song song với Phase 2 và 2b | Spec đặt Linux sau G5; cần Owner chấp nhận thay đổi này |
| D24 | **Đã duyệt theo đề xuất (2026-11-21).** Định nghĩa lại G0 | G0 = quyết định + hạ tầng + spike. Chuyển "Worker enrollment" sang G2, "Compatibility Gate" (`T39`) sang G2 của từng OS, "diễn tập restore `control_epoch`" sang G4 | Spec §13 yêu cầu ba việc này **trước G1**, nhưng cả ba cần code chỉ có sau G1 (xem mục 3) |

Lưu ý về D08 khi có nhiều Worker: `global_capacity = 1` nghĩa là toàn hệ thống chỉ chạy 1 task một lúc, dù có bao nhiêu Worker. Nếu bật song song Worker Windows và macOS/Linux để test, cần nâng `global_capacity` lên bằng số Worker đang bật, còn mỗi Worker vẫn giữ 1 task.

Các mục không chặn G0 nhưng cần chốt sớm: D10 (kênh cảnh báo), D12 (retention theo project), D14 (hiệu lực tuple 30 ngày), D20 (tham số claim: N=10, P=5, aging +1/10 phút, trần +50).

## 2. Đề xuất bổ sung

1. **Thư mục `db/`:** `db/migrations/` (DDL §6.4), `db/probes/` (probe §6.5), chạy trong CI bằng PostgreSQL 17 qua Docker. Đây là cách biến "30/30 PASS" thành kiểm chứng lặp lại được.
2. **Thư mục `contracts/`:** OpenAPI 3.1, JSON Schema và định nghĩa 22 MCP tools. Spec tham chiếu contract pack `564db8e7...` nhưng bản đó không có trong repo và đã lỗi thời (§14.1).
3. **Chọn stack chi tiết (cần quyết định):**
   - HTTP framework: Fastify (đề xuất, schema-first, hợp OpenAPI) hoặc Hono.
   - Truy cập DB: `postgres` (postgres.js) hoặc `pg` với SQL thủ công. Đề xuất **không** dùng ORM nặng, vì thuật toán claim cần `FOR UPDATE SKIP LOCKED` và lock order chính xác.
   - Migration: node-pg-migrate hoặc dbmate (đề xuất dbmate, chạy file SQL nguyên bản).
   - Test: Vitest cho unit/integration; test concurrency là script riêng chạy với nhiều kết nối.
4. **Monorepo nhẹ:** `apps/orchestrator-api`, `apps/orchestrator-scheduler`, `apps/worker-supervisor`, `apps/boss-mcp`, `packages/domain` (FSM, policy, digest), để domain core dùng chung như spec yêu cầu.
5. **Test harness giả lập Worker:** để chạy `T01`–`T12` và `T30`–`T40` không cần Windows thật; `T13`–`T17` và `T49` vẫn bắt buộc Worker thật.
6. **Trạng thái "blocked" hiển thị trên web:** Phase 2 đang bị chặn bởi hạ tầng; nên có mục "Phụ thuộc hạ tầng" trong PROGRESS để Owner thấy việc cần chuẩn bị.

## 3. Lỗ hổng và mâu thuẫn trong spec v2.9

- **PG 17 — đã kiểm một phần (2026-11-21):** DDL §6.4 nạp vào PostgreSQL 17.12 không lỗi, ra đúng 31 bảng và 8 trigger. 30 probe §6.5 **chưa** chạy lại trên PG 17, vì file probe không có trong repo.
- **G0 không thể đạt theo đúng chữ của spec:** §13 yêu cầu G0 có Worker enrollment, Compatibility Gate cho CLI đầu tiên và diễn tập restore `control_epoch`. Cả ba cần API enrollment, bảng `control_epochs` đang chạy và test harness `T39`, tức là code của G1 trở đi. Đề xuất sửa ở D24.
- **`T39` không thuộc gate nào trong G1–G5:** §13 chỉ nhắc "Compatibility Gate" ở G0. Kế hoạch đặt `T39` vào G2 của từng OS.
- **File hỗ trợ bị thiếu:** spec nhắc `v29_ddl.sql`, `probe_v29.sql`, `probe_v29.out` nhưng không có trong repo.
- **Contract pack lỗi thời:** §14.1 ghi OpenAPI/JSON Schema chưa có các trường mới (`repository_id`, `required_trust_mode`, `control_epoch` trong credential, phiên bản runtime worker).
- **Điểm tự chấm:** §14.2 do chính tác giả v2.9 chấm và spec tự thừa nhận có thiên lệch. Không dùng điểm này làm tiêu chí nghiệm thu.
- **Phụ thuộc chưa có lời giải:** `isolated-vm` yêu cầu Hyper-V/KVM/Firecracker, nhưng spec không nói Worker pilot Windows sẽ chạy VM ở đâu. Cần quyết định trước khi có task `untrusted`.
- **Thuật toán claim chưa được kiểm chứng:** §14.1 ghi "chưa được hiện thực và chạy".

## 4. Việc tôi cần từ Owner

1. Duyệt kế hoạch Phase 0–5 trong trang Kế hoạch.
2. Trả lời các quyết định D01–D19 (đặc biệt D01, D07, D08, D09, D16).
3. Chọn stack chi tiết (mục 2.3) và có đồng ý với cấu trúc monorepo (mục 2.4) không.
4. Cho biết tên 2–3 repo pilot và máy Windows Worker có sẵn không.
5. Trả lời D21–D24.

Sau khi nhận các câu trả lời trên, tôi sẽ làm Phase 1a (khung repo) rồi Phase 1b (DDL và claim). Spike macOS (Phase 2b) có thể chạy song song ngay sau khi D21, D22 được duyệt.
