# Vận hành

**Trạng thái:** chưa có hệ thống chạy được. Tài liệu này ghi các runbook đặc tả trong spec v2.9 §10 để làm khung; các bước cụ thể sẽ được kiểm chứng và cập nhật khi đến Phase 4.

## Khởi động và đối soát

- **Restart thường:** Scheduler khởi động với `readiness = false`, lấy DB advisory lock, đối soát lease và reservation đang active (phân trang), replay outbox chưa `delivered`, rồi mới bật claim.
- **Restore backup (RB-04):** thực hiện trong maintenance window. Operator tạo `control_epochs` (`reason = 'backup_restore'`), cập nhật `system_state` với epoch mới và `claims_enabled = false` **sau restore, trước khi mở API**; thu hồi credential worker của epoch cũ; đối soát PR/merge trên Git phát sinh sau snapshot; chỉ bật claim sau smoke test G4.

## Runbook sự cố

| Mã | Tình huống | Các bước |
|---|---|---|
| RB-01 | Worker stale hoặc quarantined | Revoke model capability → gửi lệnh stop → thu Proof-of-Stop → giữ workspace để điều tra → reconcile slot → unquarantine sau khi kiểm tra |
| RB-02 | Outbox backlog hoặc dead-letter | Giữ payload → kiểm tra natural key trên Git trước khi replay → replay theo `sequence` |
| RB-03 | Approval lệch subject | Chặn merge check → ghi `approval_invalidations` → yêu cầu review hoặc approval Owner mới |
| RB-04 | Restore backup | Restore cô lập → sinh `control_epoch` mới → đối soát Git và artifact inventory → smoke test G4 → mở lại |
| RB-05 | Sự cố egress hoặc secret | Quarantine host → revoke credential → khoanh vùng dữ liệu đã gửi → rotate secret của project → báo cáo Owner |

## Cấu hình và mục tiêu

- SLO pilot: API availability ≥ 99% giờ vận hành; claim p95 ≤ 2s; 0 kết quả có hai nguồn authoritative.
- Retention: audit, decision và revision 365 ngày; evidence artifact 90 ngày sau terminal (không xóa khi `legal_hold`); outbox đã delivered 14 ngày; log vận hành 30 ngày.
- RPO ≤ 24h, RTO ≤ 4h cho pilot (D17).
- Hard budget: cảnh báo 80%, ngắt cứng 100% theo attempt và theo ngày (D16).
- Backup: encrypted daily off-host (D06).
