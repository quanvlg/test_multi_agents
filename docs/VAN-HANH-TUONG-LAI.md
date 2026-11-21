# Hệ thống khi hoàn thành và vận hành

Tài liệu này mô tả **viễn cảnh** khi hệ thống chạy được: ai làm gì, một task đi qua những bước nào, máy nào chạy ở đâu, và bạn sẽ thấy gì trên web master. Đây là bản đọc để hiểu và phối hợp, không phải bằng chứng hệ thống đã chạy.

**Cách đọc nhãn trạng thái:**
- **Đã chốt**: quyết định đã được Owner duyệt (xem `docs/adr/0011-quyet-dinh-chan-g0.md`).
- **Theo spec**: được đặc tả trong spec v2.10, chưa hiện thực.
- **Cần kiểm chứng**: có thể không làm được như mô tả, phải thử trên máy thật.

## 1. Tóm tắt một câu

Bạn (Owner) giao việc cho Claude (Boss). Claude chia việc thành các task nhỏ. Các máy Worker trong Tailscale nhận task, chạy Claude Code trong môi trường cô lập, nộp kết quả dưới dạng pull request. Bạn quyết định merge. Không máy nào được tự merge hay tự đẩy vào nhánh chính.

## 2. Các vai trò

| Vai trò | Là ai | Được làm gì | Không được làm gì |
|---|---|---|---|
| **Owner** | Bạn | Duyệt rủi ro cao (`execution_authorization`), đặt policy, merge cuối, nhận cảnh báo | — |
| **Boss** | Claude, qua MCP | Phân tích yêu cầu, chia task, review kết quả, yêu cầu sửa | Chạy SQL, shell, đọc secret, duyệt rủi ro cao |
| **Operator** | Người vận hành hạ tầng (hiện là bạn) | Cài đặt, backup, restore, xử lý sự cố theo runbook | Sửa dữ liệu điều phối bằng tay ngoài runbook |
| **Worker** | Máy Windows `pci3` (và sau này macOS, Linux) | Nhận task, chạy Claude Code trong sandbox, nộp handoff | Truy cập DB, push nhánh chính, tự đổi trạng thái `done` |
| **Scheduler** | Dịch vụ trên Debian | Cấp task cho Worker, gia hạn lease, thu hồi khi quá hạn | Chạy coding CLI |

## 3. Sơ đồ triển khai

```mermaid
flowchart LR
  subgraph TS["Tailscale tailnet (mã hóa, không mở port vào)"]
    subgraph DEB["Debian - Control Plane (Docker Compose)"]
      API["orchestrator-api"]
      SCH["orchestrator-scheduler"]
      PG[("PostgreSQL 17")]
      ART["Artifact store (volume riêng)"]
      PROXY["Reverse proxy TLS nội bộ"]
    end
    WIN["Windows Worker pci3\nSupervisor + Claude Code"]
    OWN["Owner - trình duyệt\n(session + MFA)"]
    BOSS["Boss - Claude qua MCP"]
  end
  GH["GitHub\nquanvlg/multi-agent-coding\n(nhánh agent/*, PR)"]
  OMNI["OmniRoute\n(gateway model duy nhất)"]

  BOSS --> API
  OWN --> PROXY --> API
  API --> PG
  SCH --> PG
  WIN -->|"outbound HTTPS"| API
  WIN --> GH
  WIN --> OMNI
  API --> ART
```

Điểm quan trọng: Worker chỉ đi ra ngoài (outbound). Không có cổng nào mở vào Worker. Worker không kết nối PostgreSQL.

## 4. Một task đi qua những bước nào

Đây là vòng đời đầy đủ theo spec §5.1. Mỗi chuyển trạng thái đều được ghi vào lịch sử và audit.

```mermaid
flowchart TD
  D["draft\nBoss soạn task"] -->|submit| R["ready"]
  R -->|claim: Worker nhận| E["executing\nWorker chạy Claude Code"]
  E -->|handoff: nộp kết quả| HP["handoff_pending\nkiểm tra bằng chứng"]
  HP -->|bằng chứng đạt| IR["in_review\nBoss review"]
  HP -->|bằng chứng lỗi| B["blocked"]
  IR -->|yêu cầu sửa| CR["changes_requested"]
  CR -->|submit revision mới| R
  IR -->|accept| AP["approved"]
  AP -->|tạo PR| IQ["integration_queued"]
  IQ --> IG["integrating\nPR chờ bạn merge"]
  IG -->|đã merge, CI xanh| DN["done"]
  E -->|lỗi tạm thời| RW["retry_wait"]
  RW -->|hết backoff| R
  E -.->|bạn hủy| CRQ["cancel_requested"] --> CX["cancelled"]
```

Các điều kiện chặn (spec §6.3, §11):
- **Rủi ro cao (`high`)**: không được claim nếu bạn chưa duyệt `execution_authorization`. Duyệt gắn với đúng nội dung task (digest). Nếu task đổi, duyệt cũ mất hiệu lực.
- **Rủi ro nghiêm trọng (`critical`)**: không tự động hóa trong MVP. Database từ chối trạng thái `ready` cho task này.
- **Code không tin cậy**: chỉ chạy trong máy ảo dùng một lần (`isolated-vm`). Pilot cấm loại này.
- **Trần ngân sách**: mỗi attempt có trần token và chi phí. Vượt trần thì ngắt.
- **Không ai tự merge**: PR luôn do bạn merge. Bằng chứng từ CI độc lập (E2) phải xanh trước khi task được `done`.

## 5. Một ngày vận hành điển hình

Đây là mô tả khi hệ thống ổn định (sau G5). Trước đó, nhịp làm việc sẽ chậm và nhiều bước thủ công hơn.

**Buổi sáng (5 phút):**
- Mở web master, xem mục **Tổng quan**: số task theo trạng thái, chi phí hôm qua, cảnh báo.
- Xem **Duyệt chờ** (sẽ có trong Phase 3): các yêu cầu `execution_authorization` và `result_acceptance`.

**Trong ngày:**
- Boss tạo task và gửi bạn yêu cầu duyệt nếu task rủi ro cao. Bạn duyệt hoặc từ chối trên giao diện Owner, có MFA.
- Khi Worker nộp handoff, Boss review. Nếu Boss chấp nhận, PR xuất hiện trên GitHub. Bạn đọc diff và merge.
- Nếu ngân sách tiến gần 80%, bạn nhận cảnh báo qua Control Board và webhook.

**Hằng ngày (tự động):**
- Backup mã hóa chạy mỗi đêm (D06, đích off-host cần chốt).
- Retention dọn log và outbox đã giao (xem bảng dưới).

**Hằng tuần (khuyến nghị):**
- Xem **Vận hành & Log** và xem có attempt nào bị `quarantined` không.
- Kiểm tra Worker: có đang online, phiên bản Claude Code có còn là 2.1.326 không.

## 6. Khi có sự cố

Các runbook dưới đây được đặc tả trong spec §10.2. Chi tiết từng bước sẽ nằm trong trang **Vận hành & Log** khi hệ thống chạy được.

| Mã | Tình huống | Việc phải làm |
|---|---|---|
| RB-01 | Worker mất liên lạc hoặc bị cách ly | Thu hồi quyền model, gửi lệnh dừng, chờ bằng chứng dừng (Proof-of-Stop), giữ workspace để điều tra, mở lại sau kiểm tra |
| RB-02 | Outbox bị tồn đọng hoặc lỗi | Giữ nguyên dữ liệu, kiểm tra trên GitHub trước khi phát lại, phát lại theo thứ tự |
| RB-03 | Approval không khớp nội dung | Chặn merge, ghi lý do vô hiệu hóa, yêu cầu duyệt mới |
| RB-04 | Khôi phục từ backup | Khôi phục vào môi trường cô lập, tạo `control_epoch` mới, **tắt claim** cho tới khi smoke test xong |
| RB-05 | Sự cố mạng hoặc bí mật | Cách ly máy, thu hồi credential, khoanh vùng dữ liệu đã gửi, xoay bí mật, báo cáo bạn |

**Nguyên tắc khi khôi phục:** sau mọi lần restore, các Worker cũ bị từ chối. Điều này là cố ý, để không có hai nơi cùng tưởng mình là người đang làm task (INV11).

## 7. Web master khi hoàn thành

Web master là **trang tĩnh**, sinh từ các file `docs/*.md` và cập nhật khi bạn sửa file. Nó không phải bảng điều khiển trực tiếp. Bảng điều khiển trực tiếp (Control Board, đọc dữ liệu từ DB) thuộc Phase 3.

| Trang | Hiện gì | Khi nào có đầy đủ |
|---|---|---|
| **Tổng quan** | Tiến độ tổng, các phase, mục tiêu | Có ngay |
| **Module & chức năng** | Các thành phần hệ thống và trách nhiệm | Có ngay, cập nhật khi thiết kế đổi |
| **Kế hoạch & tiến độ** | Phase, checkbox, điều kiện xong theo test ID | Có ngay |
| **Cơ sở dữ liệu** | Nhóm bảng, ràng buộc, quyền role | Cập nhật ở Phase 1b |
| **API** | 4 endpoint trọng yếu, quy tắc chung | Đầy đủ ở Phase 3 (25 operations) |
| **Worker đa nền tảng** | Cơ chế theo Windows, macOS, Linux | Cập nhật khi spike và G2 có kết quả |
| **Đề xuất & quyết định** | Quyết định đã chốt và còn chờ | Có ngay |
| **Quy tắc kỹ thuật** | Quy tắc MUST/NEVER cho người và agent | Có ngay |
| **Nhật ký thay đổi** | Việc đã làm và đã kiểm chứng | Ghi sau mỗi bước |
| **Vận hành & Log** | Runbook RB-01..RB-05, SLO, retention | Diễn tập ở Phase 4 |
| **Viễn cảnh vận hành** | Tài liệu này | Có ngay |

**Điều bạn có thể làm trên web master:**
- Đọc tiến độ và điều kiện xong của từng phase.
- Quyết định các mục trong **Đề xuất & quyết định** bằng cách trả lời cho tôi.
- Tra cứu runbook khi có sự cố.

**Điều web master không làm:**
- Không hiển thị trạng thái task đang chạy. Việc đó là Control Board ở Phase 3.
- Không nhận lệnh. Mọi thao tác duyệt diễn ra ở giao diện Owner có MFA, không phải trang tĩnh.

## 8. Hạn mức và chi phí

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Trần ngày | 1 USD | Đã chốt |
| Cảnh báo | 80% (0,80 USD) | Đã chốt |
| Ngắt cứng | 100% theo attempt và theo ngày | Đã chốt |
| Trần theo attempt | 1 USD (tạm) | Cần xác nhận |
| Số token tối đa | Chưa có | Cần xác nhận |
| Số task đồng thời | 1 (toàn hệ thống) | Đã chốt, D08 |

Với 1 USD/ngày, hệ thống chỉ chạy được một lượng nhỏ task mỗi ngày. Đây là chủ ý của giai đoạn pilot để đo chi phí thực trước khi tăng.

## 9. Mục tiêu đo được

| Chỉ số | Mục tiêu | Ghi chú |
|---|---|---|
| Khả dụng API trong giờ làm việc | ≥ 99% | SLO pilot |
| Độ trễ claim (p95) | ≤ 2 giây | SLO pilot |
| Kết quả có hai nguồn đúng | 0 | Bất biến cứng |
| RPO | ≤ 24 giờ | D17 |
| RTO | ≤ 4 giờ | D17 |
| Lưu audit | 365 ngày | D12 |
| Lưu bằng chứng (evidence) | 90 ngày sau khi kết thúc task | D12 |
| Lưu log vận hành | 30 ngày | D12 |
| Outbox đã giao | 14 ngày | §10.2 |

## 10. Lộ trình và điều kiện để tiến tới

| Gate | Nội dung | Điều kiện để qua |
|---|---|---|
| G0 | Quyết định và hạ tầng | Phần lớn đã xong. Còn: D09, D16 (attempt), D06, branch protection |
| G1 | Dữ liệu và Control Plane | Test `T01`–`T12`, `T35`–`T38`, `T41`–`T48`, `T50` xanh trên PG 17 |
| G2 | Worker Windows `pci3` | `T13`–`T17`, `T49` xanh trên máy thật; `T39` (20 case) |
| G3 | Bằng chứng, duyệt, Git | `T18`–`T29` xanh trên GitHub thật |
| G4 | Phục hồi và vận hành | `T30`–`T34`; diễn tập RB-01..05; đo RPO/RTO |
| G5 | Pilot | 30 task liên tiếp trên 2 repo (`T40`); 0 lỗi P0/P1 |

**Vị trí hiện tại:** G0 gần xong, Phase 1a đã có code. Phase 1b là bước tiếp theo.

**Các việc cần bạn tham gia:**
- Duyệt từng gate trước khi chuyển sang gate sau. Tôi không tự đóng gate.
- Chọn repo pilot (D09) trước G5.
- Cài hoặc cho phép tôi cài Worker trên `pci3` trước G2.
- Quyết định đích backup off-host trước khi có dữ liệu thật.

## 11. Cách chúng ta phối hợp

- **Tôi làm**: viết code, test, tài liệu, và báo rõ điều gì đã kiểm chứng, điều gì chưa.
- **Bạn làm**: quyết định các mục thuộc Owner, cung cấp hạ tầng và thông tin còn thiếu, duyệt gate.
- **Khi tôi gặp mâu thuẫn trong spec hoặc quyết định**: tôi sẽ dừng ở chỗ đó, ghi vào trang **Đề xuất & quyết định**, và chờ bạn. Tôi không tự chọn thay bạn cho những việc thuộc Owner.
- **Khi có kết quả thật**: tôi cập nhật **Nhật ký thay đổi** và **Kế hoạch & tiến độ**. Một mục chỉ được đánh dấu xong khi đã có test hoặc bằng chứng.

## 12. Những điều chưa biết

- Claude Code trên Windows qua Supervisor có chạy ổn định và đủ nhanh không. Chưa kiểm chứng.
- Cơ chế cô lập trên Windows (WFP, Job Object, Hyper-V) cần máy thật để kiểm. Spec mô tả nhưng chưa có bằng chứng.
- macOS: chưa biết pf có lọc egress theo user không và cách chứng minh dừng hết process. Phase 2b sẽ trả lời.
- Chi phí thật của một task. Với 1 USD/ngày có thể rất ít task; cần đo.
- Branch protection: chưa bật được trên repo private gói hiện tại. Quyết định của bạn sẽ ảnh hưởng đến cách bảo vệ `main`.
