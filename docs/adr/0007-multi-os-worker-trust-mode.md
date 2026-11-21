# ADR-07: Worker đa OS và Trust Mode

- **Trạng thái:** Accepted (sửa ở spec v2.10)
- **Quyết định:** Schema và giao thức hỗ trợ `windows`, `macos`, `linux`. Pilot G2–G5 chỉ chạy Windows. macOS và Linux được bật theo gate từng OS (D21–D23). `isolated-vm` bắt buộc cho code không tin cậy, trên mọi OS.
- **Chi tiết:** xem ADR-10 và `docs/WORKER-OS.md`.
