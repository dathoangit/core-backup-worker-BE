# Lịch backup hiện tại

> **Canonical** cho cron values. Luồng hệ thống: [`luong-he-thong.md`](./luong-he-thong.md). Đĩa/mã hoá: [`bao-mat-va-luu-tru.md`](./bao-mat-va-luu-tru.md).

Cập nhật **2026-11-19**, múi giờ `Asia/Ho_Chi_Minh`. Chiến thuật: **tách đêm theo nhóm** + **LIS incremental thật** (delta theo watermark bảng; archive năm chỉ trong full tuần).

`BACKUP_SCHEDULE_ENABLED` = **`true`**.

Ngưỡng freshness: `BACKUP_FRESHNESS_MAX_AGE_HOURS=48`.

Artifact mặc định: `.csv.zst` trên volume `his` / `emr` / `lis` (ổ backup đã mã hoá ở tầng đĩa).

## Tóm tắt

| Nhóm | Incremental | Full | Logical |
| --- | --- | --- | --- |
| HIS (`produce`) | 23:00 Chủ nhật–thứ Năm | **19:00 thứ Sáu** | 02:00 Chủ nhật |
| EMR (7 database) | mỗi 4 giờ (`00:00`, `04:00`, `08:00`, `12:00`, `16:00`, `20:00`) | **22:00 thứ Bảy** | 06:00 Chủ nhật |
| LIS (4 database) | **04:30 thứ Ba–thứ Bảy** (delta) | **14:00 Chủ nhật** (baseline + archive) | không có |

## LIS — hành vi

- **Incremental**: chỉ bảng có `SELECT`; bỏ archive năm (`*_20xx` năm &lt; năm hiện tại); bảng có PK 1 cột lấy `pk > watermark`; thiếu watermark → bootstrap `MAX(pk)` không export.
- **Full tuần**: dump lại mọi bảng readable (kể cả archive); ghi `tableWatermarks`.
- Artifact: full → `runs/<id>/<db>/full/`; incr → `runs/<id>/<db>/append/`.

## Cuối tuần (full tách đêm)

| Đêm | Giờ | Job | Kỳ vọng |
| --- | --- | --- | --- |
| T6 | 19:00 | HIS full | xong trước 03:00 T7 (~6 giờ) |
| T7 | 22:00 | EMR full | ~22:45 (~45 phút) |
| CN | 02:00 | HIS logical | sau EMR full |
| CN | 06:00 | EMR logical | sau HIS logical |
| CN | 14:00 | LIS full | baseline; cửa sổ đến sáng T2 |

Thứ Sáu không có HIS incremental (trùng cửa sổ HIS full). Sáng thứ Hai và Chủ nhật không có LIS incremental.

## Tuần (incremental)

| Giờ | T2 | T3 | T4 | T5 | T6 | T7 | CN |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 02:00 | | | | | | | HIS logical |
| 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 | EMR incr | EMR incr | EMR incr | EMR incr | EMR incr | EMR incr | EMR incr |
| 04:30 | | LIS incr | LIS incr | LIS incr | LIS incr | LIS incr | |
| 06:00 | | | | | | | EMR logical |
| 14:00 | | | | | | | LIS full |
| 19:00 | | | | | HIS full | | |
| 22:00 | | | | | | EMR full | |
| 23:00 | HIS incr | HIS incr | HIS incr | HIS incr | | | HIS incr |

## Cron trong `app_settings`

| Key | Value |
| --- | --- |
| `BACKUP_TIMEZONE` | `Asia/Ho_Chi_Minh` |
| `BACKUP_SCHEDULE_ENABLED` | `true` |
| `BACKUP_INCREMENTAL_CRON` | `0 23 * * 0-4` |
| `BACKUP_HIS_INCREMENTAL_CRON` | `0 23 * * 0-4` |
| `BACKUP_EMR_INCREMENTAL_CRON` | `0 */4 * * *` |
| `BACKUP_LIS_INCREMENTAL_CRON` | `30 4 * * 2-6` |
| `BACKUP_HIS_FULL_CRON` | `0 19 * * 5` |
| `BACKUP_EMR_FULL_CRON` | `0 22 * * 6` |
| `BACKUP_LIS_FULL_CRON` | `0 14 * * 0` |
| `BACKUP_HIS_LOGICAL_CRON` | `0 2 * * 0` |
| `BACKUP_EMR_LOGICAL_CRON` | `0 6 * * 0` |
| `BACKUP_FRESHNESS_MAX_AGE_HOURS` | `48` |

`BACKUP_INCREMENTAL_CRON_<database>` khớp cron nhóm (EMR = `0 */4 * * *`, LIS = `30 4 * * 2-6`).

## Rủi ro còn lại

- LIS full tuần vẫn nặng (LabconnXP); incr đêm không còn dump lại archive năm.
- Lần incr đầu sau deploy: bootstrap watermark (không export) — delta thật từ đêm sau.
- HIS full ~6 giờ: 22:00 T6 thường xong trước sáng.
