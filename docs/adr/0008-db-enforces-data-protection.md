# ADR-08: Ràng buộc bảo vệ dữ liệu đặt ở DB khi có thể

- **Trạng thái:** Accepted (spec v2.9 ADR-08)
- **Bối cảnh:** v2.8 tuyên bố composite FK toàn diện nhưng DB vẫn nhận bản ghi chéo project khi chạy thật (spec §6.5).
- **Quyết định:** Composite FK `(project_id, ...)` cho mọi bảng con; FK digest cho approval; trigger append-only và seal; CHECK nghiệp vụ. Ràng buộc ứng dụng là lớp thứ hai.
- **Hệ quả:** mỗi bất biến phải có probe hoặc test ánh xạ (`T41`–`T45`, `T48`).
