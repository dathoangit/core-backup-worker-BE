# BE docs index

Cập nhật: **2026-11-20**.

Entry agent/dev: [`../README.md`](../README.md).

**Giả định vận hành:** ổ dữ liệu backup đã mã hoá ở tầng đĩa — xem [`bao-mat-va-luu-tru.md`](./bao-mat-va-luu-tru.md).

## Canonical (đọc trước)

| Doc | Nội dung |
| --- | --- |
| [bao-mat-va-luu-tru.md](./bao-mat-va-luu-tru.md) | Đĩa mã hoá (giả định), mount, volume, secrets app, catalog `/files` |
| [luong-he-thong.md](./luong-he-thong.md) | Luồng BE: BullMQ, cron hot-reload, dump, API, SSE, CLI |
| [backup-runbook.md](./backup-runbook.md) | Deploy Docker prod, settings, CLI, restore, retention |
| [lich-backup-hien-tai.md](./lich-backup-hien-tai.md) | **Lịch cron hiện tại** (tách đêm + LIS incremental) |
| [pham-vi-truy-cap-va-dung-luong.md](./pham-vi-truy-cap-va-dung-luong.md) | Quyền SELECT / dung lượng nguồn (survey live) |
| [backup-databases.md](./backup-databases.md) | Inventory profile, watermark, layout artifact |

## Nguồn & nền tảng

| Doc | Nội dung |
| --- | --- |
| [his-database.md](./his-database.md) | Survey HIS (sizes, change feeds) |
| [his-database-giai-thich.md](./his-database-giai-thich.md) | Giải thích tiếng Việt, không chuyên |
| [auth.md](./auth.md) | JWT, session, Google, email, reset |
| [roles.md](./roles.md) | `StaffRole`, `@Auth`, guards |
| [cache.md](./cache.md) | Redis session/user cache |
| [platform.md](./platform.md) | Bootstrap, health, filters, migrations |

## Lịch sử (không dùng làm lịch / config hiện tại)

| Doc | Ghi chú |
| --- | --- |
| [backup-he-thong-va-hien-trang.md](./backup-he-thong-va-hien-trang.md) | Snapshot vận hành **2026-10-26** (ETA, full error) |
| [backup-phan-tich-hieu-qua-2026-10-25.md](./backup-phan-tich-hieu-qua-2026-10-25.md) | Phân tích hiệu quả 25–26/10 |

## Bản gửi ngoài

| File | Nội dung |
| --- | --- |
| [pham-vi-truy-cap-va-dung-luong.docx](./pham-vi-truy-cap-va-dung-luong.docx) | Word cùng nội dung phạm vi / dung lượng |
