# ADR-09: Stack cho Phase 1a

- **Trạng thái:** Accepted (đề xuất trong trang Đề xuất, được Owner duyệt chung cùng D21–D24 ngày 2026-11-21)
- **Bối cảnh:** Spec không chốt framework, driver, migration tool, test runner. Phase 1a cần chọn trước.
- **Quyết định và lý do từng thư viện (AG-04):**

| Thành phần | Chọn | Lý do | Giấy phép |
|---|---|---|---|
| Runtime | Node.js (pin trong `.nvmrc`) | Stack đã chốt (ADR-01, ADR-04) | MIT |
| HTTP | Fastify | Schema-first, hợp OpenAPI; hook vòng đời rõ | MIT |
| DB driver | `postgres` (postgres.js) | SQL thuần, `FOR UPDATE SKIP LOCKED` và lock order tường minh; không ORM | Unlicense |
| Migration | dbmate (image Docker) | Chạy file SQL nguyên bản; không thêm dependency Node | MIT |
| Schema | Zod | Validate input và config; từ chối field lạ (SEC-02, DEP-02) | MIT |
| Logger | pino | JSON có sẵn, redaction có sẵn (SEC-13, OPS-02) | MIT |
| Test | Vitest v5 | TypeScript native; test tích hợp chạy được với PostgreSQL thật. Dùng v5 vì v3 kéo `tinypool` có lỗ hổng critical (npm audit) | MIT |
| Lint | ESLint + typescript-eslint | Chuẩn cho TypeScript | MIT |
| Format | Prettier | Bổ sung sau, theo quyết định ngày 2026-11-21 (MNT-08). Không format `docs/`, `tools/`, `contracts/`, `*.md`, file do skill sinh | MIT |
| Audit | `npm audit --audit-level=high` trong CI | Chặn build khi có lỗ hổng high trở lên (SEC-07) | (npm) |
| Kiến trúc | dependency-cruiser | Cưỡng chế ranh giới domain và module (MNT-02, MSR-02, WRK-01) | MIT |

- **Hệ quả:** giấy phép phải được SCA kiểm lại trong CI (SEC-07). Không thêm thư viện nào khác nếu chưa có ADR.
- **Xem lại khi:** một thư viện không còn được bảo trì hoặc có CVE không vá được.
