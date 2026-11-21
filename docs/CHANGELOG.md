# Nhật ký thay đổi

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
