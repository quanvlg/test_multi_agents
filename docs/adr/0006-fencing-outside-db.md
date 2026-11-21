# ADR-06: Fencing ngoài DB (Git và process)

- **Trạng thái:** Accepted (spec v2.9 ADR-06)
- **Bối cảnh:** Git không hiểu `generation`. Một branch cũ có thể tồn tại.
- **Quyết định:** Chấp nhận branch cũ tồn tại; server chỉ công nhận immutable commit SHA gắn với fence hợp lệ.
