# ADR-05: LangGraph chỉ dùng cho reasoning

- **Trạng thái:** Accepted (spec v2.9 ADR-05)
- **Quyết định:** LangGraph (hoặc tương đương) chỉ ở phía Boss để suy luận. Không thay thế AuthZ, FSM, lease hay audit trail của Control Plane.
