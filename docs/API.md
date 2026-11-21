# API

Nguồn: spec v2.9 §3.1, §9. Bộ OpenAPI 3.1 đầy đủ (25 operations, 79 JSON Schema) và contract pack **chưa có trong repo**; bảng dưới chỉ là 4 endpoint trọng yếu đã đặc tả wire contract.

## Nguyên tắc chung

- Mọi request xác định `actor_context` từ credential đã xác thực; không tin `actor_id`, `role`, `project_id` trong payload.
- Mọi endpoint ghi nhận `Idempotency-Key` và `X-Correlation-ID`.
- AuthZ kiểm ở mọi thao tác (`list`, `get`, `download`, `claim`, `review`, `integration`). Tài nguyên trái phép trả `404` hoặc `403` nhất quán để không lộ sự tồn tại cross-project.
- Thay đổi trạng thái dùng `expected_state_version`; lệch trả `409`.

## Endpoint trọng yếu

| Endpoint | Credential | Payload chính | Lỗi |
|---|---|---|---|
| `POST /v1/assignments/{attempt_id}/handoff` | Worker token | `fence` 6-tuple, `head_commit`, `base_commit`, `manifest_upload_id`, `artifact_refs[]` (không cho field lạ) | `409` key conflict / stale generation; `410` lease hết hạn; `422` lệch artifact/hash |
| `POST /v1/projects/{p}/tasks/{t}/reviews` | Boss token | `handoff_id`, `expected_state_version`, `evidence_digest`, `verdict` (`approved` / `changes_requested`), `reason` | `403`; `409` version cũ; `422` digest lệch |
| `POST /v1/approval-requests/{a}/decisions` | Owner session + `X-CSRF-Token` | `nonce`, `subject_digest`, `decision`, `reason` — **không** expose qua Boss MCP | `403`; `409` nonce replay; `410` hết hạn; `422` subject đã đổi |
| `POST /v1/projects/{p}/tasks/{t}/integration` | Actor token | `handoff_id`, `result_digest`, `expected_state_version`, `target_branch` | `409` version conflict; `422` approval bị invalidate |

## Quy tắc claim (nội bộ, không phải endpoint công khai)

Claim là một transaction (spec §6.3). Kết quả: `200` kèm attempt và lease, hoặc `204` khi không có task đạt sau khi thử tối đa 5 project; `503` khi `claims_enabled = false`; `410` khi credential worker thuộc epoch cũ.

## Boss MCP

22 MCP tools cho Claude Boss, không có tool chạy shell, SQL thô hay đọc raw secret. Danh sách tool sẽ được đặc tả trong contract pack ở Phase 3.
