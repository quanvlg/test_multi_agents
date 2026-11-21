# ADR-01: Node.js/TypeScript và PostgreSQL 17

- **Trạng thái:** Accepted (spec v2.9 ADR-01)
- **Bối cảnh:** Cần một nguồn sự thật ACID cho trạng thái điều phối, lease và fencing.
- **Quyết định:** Node.js/TypeScript cho toàn bộ Control Plane và contract types; PostgreSQL 17 là nguồn sự thật duy nhất. Lease và fencing tự triển khai, kèm test concurrency bắt buộc.
- **Hệ quả:** ít thành phần vận hành; transaction rõ ràng; phải tự viết và kiểm thử thuật toán claim (`T01`–`T06`, `T50`).
- **Xem lại khi:** số đo cho thấy PostgreSQL là nút cổ chai không giải được bằng index hoặc partition.
