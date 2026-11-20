# Bảo mật & lưu trữ backup

Cập nhật: **2026-11-20**. Tài liệu chuẩn cho giả định vận hành trên server `xp-cntt-server`.

## 1. Giả định ổ dữ liệu đã mã hoá

| Hạng mục | Chuẩn hiện tại |
| --- | --- |
| Ổ dữ liệu backup | **Đã mã hoá ở tầng ổ / hệ thống** (BitLocker, LUKS, hoặc tương đương do hạ tầng quản lý) |
| Worker NestJS | **Không** mã hoá từng file artifact (`.csv.zst`, dump logical, …) |
| Nội dung trên đĩa | Coi là bảo vệ bằng mã hoá đĩa + quyền mount/ACL host |

Worker chỉ ghi/đọc đường dẫn mount. Không yêu cầu thêm bước encrypt-at-rest trong pipeline backup.

Nếu đổi ổ hoặc remount: xác nhận ổ mới vẫn mã hoá trước khi `./deploy.sh` ghi dữ liệu.

## 2. Đĩa & mount (production)

| Thành phần | Giá trị |
| --- | --- |
| Server | `xp-cntt-server` (Ubuntu) |
| Ổ OS | `/dev/sda` — Docker runtime, code, log container |
| Ổ backup | `/dev/sdb1` — mount `/mnt/5AE4E9F5E4E9D375` (~11 TB) |
| Root dữ liệu | `/mnt/5AE4E9F5E4E9D375/backup-storage/` |
| Trong container | `/app/backup-storage/{meta,his,emr,lis}` |

`scripts/deploy-prod.sh` **từ chối chạy** nếu `/mnt/5AE4E9F5E4E9D375` không phải mount point thật — tránh ghi TB lên ổ OS.

## 3. Volume layout

```text
backup-storage/
  meta/          # locks/, manifests điều phối
  his/           # produce + state HIS
  emr/           # EMR DBs + snapshots/
  lis/           # LIS SQL Server DBs
```

| Volume | Nội dung chính |
| --- | --- |
| `meta` | `locks/<database>.lock`, `runs/<runId>/manifest.json` (điều phối) |
| `his` / `emr` / `lis` | `runs/<runId>/<database>/{full,append,cdc,logical}/`, `state/<database>.json`, optional `snapshots/` |

Artifact mới mặc định **`.csv.zst`** (`BACKUP_COMPRESSION=zstd`). File `.csv.gz` cũ vẫn đọc được (lookup / restore).

## 4. Bí mật ứng dụng (không liên quan mã hoá đĩa)

| Lớp | Cơ chế |
| --- | --- |
| Mật khẩu nguồn HIS/EMR/LIS | `app_settings`, mã hoá `enc:v1:…` bằng `SETTINGS_SECRET_KEY` |
| JWT / Redis / `DB_*` app | Chỉ trong `.env` runtime — không ghi vào `app_settings` |
| Seed lần đầu | `.env.settings` → seed khi `app_settings` trống |

Đĩa mã hoá bảo vệ dữ liệu backup khi ổ bị lấy vật lý. `SETTINGS_SECRET_KEY` bảo vệ credential nguồn trong DB app.

## 5. Catalog thư mục (chỉ đọc)

| API / UI | Việc |
| --- | --- |
| `GET /api/v1/admin/backup/folders` | Liệt kê thư mục backup: ngày giờ, nội dung, khối lượng |
| FE `/files` | “Thư mục backup” — không xóa / không checksum trên màn hình này |

Chi tiết API: [`luong-he-thong.md`](./luong-he-thong.md). Deploy: [`backup-runbook.md`](./backup-runbook.md).
