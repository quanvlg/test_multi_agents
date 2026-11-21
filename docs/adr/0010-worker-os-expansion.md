# ADR-10: Mở rộng Worker sang macOS và Linux

- **Trạng thái:** Accepted (D21–D23, duyệt 2026-11-21)
- **Bối cảnh:** Spec v2.9 chỉ cho Windows trong pilot. Yêu cầu của Owner là hỗ trợ cả ba OS.
- **Quyết định:**
  1. `os_type` gồm `windows`, `macos`, `linux`.
  2. Cơ chế cưỡng chế nằm sau `WorkerIsolationPort` và `EgressPort`, có adapter riêng theo OS.
  3. Mỗi OS được bật theo gate G2 của chính nó (`T13`–`T17`, `T49`, `T14`, `T39` trên máy thật).
  4. macOS chỉ nhận `isolated-vm` đến khi spike egress theo user và Proof-of-Stop xong (D22).
  5. Linux làm sau Phase 1b, song song với Windows G2 (D23).
- **Hệ quả:** ma trận test nhân ba; cần máy thật cho từng OS; spec được nâng lên v2.10.
- **Chi tiết:** `docs/WORKER-OS.md`.
