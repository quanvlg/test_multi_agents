# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Trạng thái

Owner đã duyệt D21–D24 và yêu cầu bắt đầu Phase 0 và 1a (2026-11-21). Phase 1a (khung repo, tooling, health, contract OpenAPI, CI) đã có code; Phase 1b (DDL, thuật toán claim, FSM) chưa bắt đầu. Các quyết định D01–D18 vẫn chờ Owner; khi làm việc liên quan đến chúng, hỏi lại thay vì tự chọn.

## Đọc trước khi làm

1. `multi_agent_coding_platform_v2_9_specification.md`: đặc tả. Tên bảng, cột, trạng thái FSM, mã lỗi và test ID (`T01`–`T50`, `INV01`–`INV13`) phải khớp spec. Muốn đổi thì sửa spec trước.
2. `docs/AGENTS.md`: quy tắc kỹ thuật bắt buộc (MUST/NEVER). Có mục Hard stops ở cuối. Bản gốc chung là `docs/AGENTS-master0.md`, không dùng trực tiếp.
3. `docs/WORKER-OS.md`: cơ chế Worker theo từng OS. Phân biệt rõ SPEC, ĐỀ XUẤT và CẦN SPIKE; không khẳng định cơ chế chưa thử.

## Lệnh

```bash
npm ci
docker compose -f docker-compose.dev.yml up -d                 # PostgreSQL 17 tại 127.0.0.1:55432
npm run check                                                  # format + lint + typecheck + kiến trúc + unit test
npm run audit                                                  # npm audit (high trở lên)
DATABASE_URL=postgres://app:devonly@127.0.0.1:55432/platform npm run test:integration
npm test -- <tên-file-hoặc-test>                               # ví dụ: npm test -- task-status
npm run arch                                                   # chỉ kiểm ranh giới kiến trúc
npm run docs:build                                             # dựng web master vào site/
WEB_MASTER_PORT=8090 docker compose -f docker-compose.web-master.yml up -d   # http://127.0.0.1:8090
```

Cổng 8080 trên máy này đã dùng cho dự án khác (`crm-docs`); web master dùng 8090.
Chưa có entrypoint chạy được cho API hay scheduler; sẽ thêm ở Phase 1b.
Lưu ý `npm run arch`: rule nằm trong `.dependency-cruiser.cjs`. Nếu sửa file này, chạy lại kiểm tra bằng một vi phạm có chủ đích, vì file rỗng vẫn cho kết quả "pass".

## Kiến trúc lớn

Ba mặt phẳng, mỗi mặt có nguồn sự thật riêng:

- **Control Plane** (Debian, Docker Compose): `orchestrator-api` và `orchestrator-scheduler` dùng chung một domain core (`packages/domain`: FSM, policy, digest). PostgreSQL 17 là nguồn sự thật duy nhất cho trạng thái điều phối.
- **Execution Plane** (Worker trên Windows, macOS hoặc Linux): kết nối outbound-only, không truy cập DB. Lõi Supervisor dùng chung; cơ chế isolation, egress, Proof-of-Stop và credential nằm trong adapter theo OS (`WorkerIsolationPort`, `EgressPort`).
- **Model Plane**: OmniRoute là gateway duy nhất. Profile chưa qua Compatibility Gate không được nhận task.

Claude (Boss) và Owner nằm ngoài, giao tiếp qua REST API và MCP server. Boss không có quyền SQL, shell hay đọc secret. Approval của Owner không đi qua MCP.

### Những điểm dễ sai

- **Ràng buộc nằm ở DB trước.** Composite FK `(project_id, ...)`, trigger append-only, CHECK nghiệp vụ là lớp chính; kiểm trong ứng dụng chỉ là lớp thứ hai (ADR-08).
- **Lock order trong claim và release là bắt buộc** (spec §6.1): `idempotency_keys` → `system_state` → `global_capacity` → `workers` → `projects` → `project_budgets` → `tasks` → attempt/lease/reservation. Đảo thứ tự gây deadlock.
- **Giải phóng slot dùng fencing 6-tuple** `(project_id, task_id, attempt_id, worker_id, generation, control_epoch)`. Chỉ giảm counter khi UPDATE trả đúng 1 dòng.
- **Không gọi mạng ngoài trong transaction DB.** Git fetch và resolve `base_commit` nằm ngoài transaction.
- **Task `critical` không được claim** (DB chặn). Task `high` cần `execution_authorization` của Owner với subject digest khớp. Code không tin cậy chỉ chạy trên `isolated-vm`.
- **Restore backup tạo `control_epoch` mới** và giữ `claims_enabled = false` tới khi smoke test G4 xong.

## Cấu trúc code

Một package npm, không dùng workspaces. `packages/domain` (FSM, lỗi, không I/O), `packages/platform` (config, logger, DB, health), `apps/*` (mỗi app là một thư mục). Import giữa các package dùng alias `@mac/domain` và `@mac/platform` (khai báo ở `tsconfig.json` và `vitest.config.ts`). Test tích hợp đặt tên `*.int.test.ts` và bị loại khỏi `npm test`.

## Kế hoạch

`docs/PROGRESS.md` chia phase theo gate G0–G5 của spec §13. Điều kiện xong của mỗi phase là danh sách test ID của gate, không phải số checkbox. Khi xếp lại việc, giữ đúng gate của từng test ID (ví dụ `T36` thuộc G1). Phase 3 dùng mock worker, không chờ Worker Windows thật.

## Trạng thái bằng chứng

Spec §14.1 phân biệt SPECIFIED, SCHEMA-CHECKED, BLOCKED, NOT-RUN. Không gọi một miền là PASS khi chưa chạy trên môi trường thật. DDL đã nạp được vào PostgreSQL 17.12 (31 bảng, 8 trigger), nhưng 30 probe §6.5 chưa chạy lại trên PG 17.

## Ngôn ngữ

Spec, tài liệu và giao tiếp với Owner viết bằng tiếng Việt. Tên bảng, cột, mã lỗi và thuật ngữ kỹ thuật giữ nguyên tiếng Anh như trong spec.

## Bí mật

Không đưa mật khẩu, token, khóa hay dữ liệu cá nhân vào `docs/` hoặc spec. Credential Worker lưu trong secret store của OS; DB chỉ giữ `verifier_hash`.
