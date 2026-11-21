# Multi-Agent Coding Platform

Nền tảng điều phối nhiều coding agent. Đặc tả: `multi_agent_coding_platform_v2_10_specification.md`. Quy tắc kỹ thuật: `docs/AGENTS.md`. Kế hoạch và tiến độ: `docs/PROGRESS.md`.

## Chạy local

```bash
nvm use                                  # Node theo .nvmrc (26)
npm ci
docker compose -f docker-compose.dev.yml up -d   # PostgreSQL 17 tại 127.0.0.1:55432
cp .env.example .env                     # rồi sửa nếu cần
npm run check && DATABASE_URL=postgres://app:devonly@127.0.0.1:55432/platform npm run test:integration
```

## Lệnh thường dùng

| Lệnh | Việc làm |
|---|---|
| `npm run check` | lint, typecheck, kiểm tra ranh giới kiến trúc, unit test |
| `npm test -- <đường dẫn hoặc tên>` | chạy một file hoặc một test (ví dụ `npm test -- task-status`) |
| `npm run test:integration` | test trên PostgreSQL thật (cần `DATABASE_URL`) |
| `npm run docs:build` | dựng web master vào `site/` |

Hiện chưa có tiến trình API hay scheduler chạy được ngoài test; entrypoint và đóng gói sẽ thêm ở Phase 1b.
