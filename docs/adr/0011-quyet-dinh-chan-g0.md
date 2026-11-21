# ADR-11: Quyết định chặn G0 (D01–D20)

- **Trạng thái:** Một phần. Quyết định ghi "CHỐT" có hiệu lực ngay; mục ghi "CHỜ" cần giá trị cụ thể từ Owner trước khi dùng.
- **Ngày:** 2026-11-21
- **Cập nhật:** 2026-11-21 (Owner cung cấp D01, D03, D04, D16, máy Windows, remote)
- **Nguồn:** trang Đề xuất (`docs/PROPOSALS.md`) và spec v2.10 §12.

## Quyết định

| ID | Nội dung | Trạng thái | Giá trị đã chốt hoặc lý do chờ |
|---|---|---|---|
| D01 | CLI coding đầu tiên và version pin | **CHỐT** | Claude Code, version pin **2.1.326**. Máy phát triển hiện có 2.1.330; không tự cập nhật, pin theo 2.1.326 khi cấu hình Worker. |
| D02 | Worker Service và user không admin | **CHỐT** | Windows Service user riêng; Supervisor là broker duy nhất. |
| D03 | Mạng riêng và TLS | **CHỐT** | **Tailscale** (Owner chọn) + reverse proxy TLS nội bộ. Ghi chú: Tailscale là control plane bên thứ ba; rủi ro này được Owner chấp nhận. |
| D04 | Git credential theo repo | **CHỐT** | Provider GitHub, repo `quanvlg/multi-agent-coding` (private, đang trống). Fine-grained token theo repo, chỉ push `agent/*`. |
| D05 | PR-first và required checks | **CHỐT** | Manual merge; bắt buộc E2 CI và Boss verdict. |
| D06 | Artifact store và backup | **CHỜ** | Artifact store trên Debian (đã chốt). Backup hiện đang nằm **trên cùng máy Debian** nên **chưa đạt** yêu cầu off-host của D06. Cần một đích backup khác máy. |
| D07 | Trust mode pilot | **CHỐT** | `trusted-host` chỉ cho repo nội bộ được Owner tin cậy; cấm code không tin cậy ngoài `isolated-vm`. |
| D08 | Đồng thời khởi điểm | **CHỐT** | 1 task/Worker; `global_capacity = 1`. Nâng khi bật nhiều Worker (xem PROPOSALS). |
| D09 | Repo pilot | **CHỐT (giai đoạn test)** | Repo mới `quanvlg/mac-pilot-app` (private), thư viện nhỏ có test và CI. Repo thứ hai sẽ chọn sau. |
| D10 | Kênh cảnh báo | **CHỐT một phần** | Control Board + webhook cho cảnh báo Critical. Telegram chưa chốt vì cần token bí mật. |
| D11 | Xác thực Boss tách Owner | **CHỐT** | Boss MCP dùng token riêng; Owner dùng web session + MFA. |
| D12 | Retention | **CHỐT** | Theo spec §10.2: audit 365 ngày, evidence 90 ngày, log 30 ngày. |
| D13 | Egress broker và luật WFP/nftables | **CHỐT** | Local HTTP/DNS broker; block-all IPv4 và IPv6. |
| D14 | Hiệu lực tuple tương thích | **CHỐT** | 30 ngày, hoặc vô hiệu ngay khi đổi version thành phần. |
| D15 | Digest | **CHỐT** | JCS RFC 8785 cho mọi plan, result và approval. |
| D16 | Trần ngân sách | **CHỐT (giai đoạn test)** | Trần ngày **2 USD**; trần attempt **0,25 USD**; cảnh báo 80%, ngắt cứng 100%. Số token tối đa theo attempt chờ giá model đã chọn. Khi vận hành chính thức, cấu hình lại. |
| D17 | RPO/RTO | **CHỐT** | RPO ≤ 24h, RTO ≤ 4h. |
| D18 | CI verifier | **CHỐT** | Workflow E2 do Owner quản lý; Worker không sửa được `.github/workflows/**`. Cần thêm CODEOWNERS khi có remote. |
| D19 | OS Worker pilot | **CHỐT** | Pilot G2–G5 chỉ Windows (theo v2.10). |
| D20 | Tham số claim | **CHỐT** | N = 10, P = 5, aging +1 mỗi 10 phút, trần +50. |

## Hạ tầng

| Mục | Trạng thái |
|---|---|
| VPN | Tailscale (theo D03). Máy Windows `pci3` đã có trong tailnet (xác nhận từ Owner, chưa kiểm từ máy phát triển). |
| Máy Windows Worker | **CHỐT**: `pci3` (Tailscale). Chưa cài Worker. Chặn G2 cho đến khi có bằng chứng T13–T17. |
| Remote Git | **CHỐT**: https://github.com/quanvlg/multi-agent-coding.git (private, branch `main`, đã push commit `1a31b86`). Branch protection **chưa bật được**: GitHub trả 403 cho repo private trên gói hiện tại. Cần nâng gói, đổi public, hoặc chấp nhận không có protection (D05 và D18 phụ thuộc vào protection). |
| Backup | **CHỜ**: hiện trên cùng Debian với Docker; cần đích off-host (D06). |

## Hệ quả
- Phase 1b không bị chặn bởi mục CHỜ nào.
- Phase 2 (G2) bị chặn bởi D01 và máy Windows.
- Phase 5 (G5) bị chặn bởi D09 (repo pilot) và D16 (ngân sách).
