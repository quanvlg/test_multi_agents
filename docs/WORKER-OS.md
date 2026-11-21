# Worker đa nền tảng: Windows, macOS, Linux

Mục tiêu: một Worker có thể chạy trên Windows, macOS hoặc Linux, dùng cùng giao thức và cùng schema, khác nhau ở cơ chế cưỡng chế cục bộ.

**Trạng thái:** đề xuất (chưa được Owner duyệt). Thay đổi này mở rộng spec v2.9 và đảo một phần D19/ADR-07 (spec: pilot chỉ Windows, Linux sau G5). Nếu không duyệt, giữ nguyên spec.

Ký hiệu trạng thái cơ chế:
- **SPEC** — đã mô tả trong spec v2.9.
- **ĐỀ XUẤT** — tôi đề xuất, chưa kiểm chứng trên máy thật.
- **CẦN SPIKE** — chưa biết có làm được hay không; phải thử trước khi cam kết.

## 1. Ma trận cơ chế theo OS

| Thành phần | Windows | Linux | macOS |
|---|---|---|---|
| Chạy Supervisor | Windows Service, user không admin (SPEC, D02) | systemd unit, user riêng (SPEC, D02) | launchd user agent (LaunchAgent), không dùng LaunchDaemon (ĐỀ XUẤT) |
| Credential Worker | Credential Manager / DPAPI (SPEC) | `LoadCredentialEncrypted` hoặc keyring (SPEC) | Keychain, truy cập giới hạn cho user (ĐỀ XUẤT) |
| Default-deny egress, `trusted-host` | WFP block-all theo User SID, IPv4 và IPv6 (SPEC) | nftables theo cgroup v2 hoặc UID, IPv4 và IPv6 (SPEC) | **CẦN SPIKE**: pf hỗ trợ lọc theo user hay không trên phiên bản macOS mục tiêu. Nếu không, macOS không được bật `trusted-host` |
| Proof-of-Stop, `trusted-host` | Job Object: `TerminateJobObject` + `ActiveProcesses == 0` (SPEC) | cgroup v2: `cgroup.kill` + `populated 0` (SPEC) | **CẦN SPIKE**: không có cgroup/Job Object tương đương. Cần cách chứng minh không còn process nào sau khi kill |
| `isolated-vm` | Hyper-V (SPEC) | KVM hoặc Firecracker (SPEC) | Virtualization.framework (ví dụ qua Tart), cần Apple silicon và macOS hỗ trợ (ĐỀ XUẤT, **CẦN SPIKE**) |
| Cơ chế sandbox của hệ điều hành | — | — | `sandbox-exec` (Seatbelt) bị Apple đánh dấu deprecated, **không dùng làm ranh giới bảo mật** |
| Hệ thống file | NTFS: ADS, reserved name, case-insensitive, junction | ext4: case-sensitive, symlink | APFS: mặc định case-insensitive, symlink (ĐỀ XUẤT: kiểm đúng cấu hình volume) |

**Hệ quả đề xuất cho macOS:** cho đến khi spike xong, macOS chỉ nhận task trên `isolated-vm`. Đây là cùng quy tắc với code không tin cậy ở mọi OS (spec §1 mục 4), nên không cần miễn trừ.

## 2. Thay đổi schema (áp dụng cho spec §6.4)

Thêm `macos` vào mọi CHECK `os_type`:

```sql
-- workers
os_type text NOT NULL CHECK (os_type IN ('windows','linux','macos')),
-- compatibility_profiles
os_type text NOT NULL CHECK (os_type IN ('windows','linux','macos')),
```

Tuple tương thích giữ nguyên `(os_type, cli_name, cli_version, adapter_version)`. Mỗi OS cần profile riêng, vì CLI và adapter có thể khác hành vi giữa các OS. Claim (§6.3 bước 4) không đổi.

Chưa có DB nào chạy ở production, nên sửa trực tiếp DDL, không cần migration expand/contract.

## 3. Quy tắc gate theo OS

- Mỗi OS có gate G2 riêng: `T13`–`T17` và `T49` pass trên máy thật của OS đó (WRK-02).
- `T39` (20/20 case OmniRoute) chạy lại cho từng cặp `(os_type, CLI)`.
- `T14` (đường dẫn) chạy trên cả ba OS, vì mỗi OS có quy tắc đường dẫn riêng.
- Bằng chứng lưu trong `docs/evidence/<os>/` (chưa tạo).
- Không bật một OS trong pilot khi gate của OS đó chưa xanh.

## 4. Thứ tự đề xuất

| Bước | OS | Nội dung | Điều kiện |
|---|---|---|---|
| 1 | Windows | Pilot như spec: `trusted-host` cho repo tin cậy, G2 đầy đủ | Theo D01–D09 |
| 2 | macOS | Spike: pf theo user, Proof-of-Stop, Virtualization.framework. Chỉ bật `isolated-vm` | Spike có kết quả ghi trong `docs/evidence/macos/` |
| 3 | Linux | Đã có cơ chế rõ nhất trong spec. Có thể làm song song với bước 2 | Owner duyệt D23 |

Lý do thứ tự: Windows có cơ chế đã được spec mô tả chi tiết nhất. Linux có cơ chế rõ nhất nhưng spec đã đặt sau G5 để giữ phạm vi pilot nhỏ. macOS có nhiều điểm chưa xác định nhất, nên spike trước khi cam kết. Đây là đề xuất; quyết định ở D21–D23 trong trang Đề xuất.

## 5. Ảnh hưởng đến kế hoạch

- **Test:** ma trận test nhân ba cho nhóm `T13`–`T17`, `T49`, `T14`, `T39`. Cần máy thật cho từng OS. Máy macOS và Linux có thể dùng máy phát triển hiện có; máy Windows vẫn là điều kiện G2 (spec: đang BLOCKED).
- **Vận hành:** ba bộ runbook cài đặt Worker; RB-01 và RB-05 đã dùng chung cho cả ba OS.
- **Chi phí:** không có thay đổi control plane, chỉ thêm adapter theo OS (WRK-01).
- **Rủi ro lớn nhất:** macOS không có tương đương cho Proof-of-Stop và egress theo user. Nếu spike thất bại, macOS chỉ là Worker `isolated-vm` và chi phí VM cao hơn.

## 6. Câu hỏi mở

1. Owner có duyệt mở rộng phạm vi từ "chỉ Windows" sang ba OS không? (D21)
2. Chấp nhận macOS chỉ `isolated-vm` cho đến khi spike xong không? (D22)
3. Linux làm song song với macOS hay chờ sau G5? (D23)
