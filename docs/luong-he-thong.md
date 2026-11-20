# Luồng hệ thống — Backend

Cập nhật: **2026-11-20**.

Backend đang làm gì, một lần backup đi qua đâu, queue BullMQ, API, và vận hành.  
Lịch cron cụ thể: [`lich-backup-hien-tai.md`](./lich-backup-hien-tai.md).  
Đĩa / mã hoá: [`bao-mat-va-luu-tru.md`](./bao-mat-va-luu-tru.md).  
Schema HIS chi tiết: [`his-database.md`](./his-database.md).

## Deploy production

Hai process NestJS, cùng image:

| Service | Entry | Vai trò |
| --- | --- | --- |
| `backup-api` | `node dist/main.js` | REST (`/api/v1/...`), SSE, cron (`BackupScheduler`) |
| `backup-worker` | `node dist/worker.js` | Consume BullMQ (dump nặng), `mem_limit` 4g |

Worker OOM/CPU cao không làm chết HTTP API.  
CLI `yarn backup:run` là process thứ ba (không qua Redis).

Global HTTP prefix: `api/v1`. Liveness `/` và Swagger `/documentation` **không** có prefix.

---

## Hệ thống đang làm gì

Worker kéo dữ liệu từ DB nguồn bệnh viện ra đĩa backup (ổ đã mã hoá — xem doc bảo mật), theo dõi tiến độ, cho FE / TV đọc trạng thái.

| Nhóm | Engine | Database | Cách backup |
| --- | --- | --- | --- |
| HIS | Postgres, `adempiere` | `produce` | Full / lần đầu: dump bảng. Incremental: append-only + CDC patch/xóa theo `ad_changelog` |
| EMR | Postgres, `envers` | 7 DB (`signer`, `file_service`, `vital_signs`, `research_management`, `medical_incident`, `html_editor`, `phat_thuoc`) | Có `revinfo` → incremental theo revision; không → snapshot đè |
| LIS | SQL Server, `snapshot` | 4 DB (`LabconnXP`, …) | **Full tuần**: CSV mọi bảng `SELECT` (kể cả archive năm). **Incremental đêm**: delta watermark/PK; bỏ archive `*_20xx` năm cũ |
| BADL | Envers (inventory) | theo `BADL_*` | Mặc định `unreachable`, không enqueue |
| PACS | Chưa có profile | theo `PACS_*` | `unconfigured`, bỏ qua |

**Nén mặc định:** `.csv.zst` (`BACKUP_COMPRESSION=zstd`). Legacy `.csv.gz` vẫn đọc được.  
Watermark: `state/<database>.json`. Lịch sử: `backup_runs` / `backup_database_runs`.

---

## Ba cổng vào cùng một engine

```text
Cron (BackupScheduler, api)  ──┐
HTTP POST /api/v1/admin/backup/runs ──┼── BackupService.triggerRun()
                                      │         │
                                      │         ▼
                                      │   BackupQueueService.enqueue()
                                      │         │  1. INSERT backup_runs status=queued
                                      │         │  2. BullMQ queue-incremental | queue-full
                                      │         ▼
                                      │   Worker processors
                                      │         ▼
                                      │   BackupService.executeQueuedRun()
                                      │         │  locks/<database>.lock
                                      │         ▼
                                      └── BackupRunnerService.run()
                                                │
CLI yarn backup:run ────────────────────────────┘
```

---

## BullMQ

| Queue | Concurrency | Priority | Mode |
| --- | --- | --- | --- |
| `queue-incremental` | 2 | 1 (cao) | `incremental` |
| `queue-full` | 1 | 10 (thấp) | `full` |

`jobId` = `runId`. Redis BullMQ: `REDIS_BULL_DB` (default 1).

### Khóa theo database

Queue path **không** dùng `backup.lock` toàn cục. Mỗi DB: `meta/locks/<database>.lock`.  
DB đang bị run khác giữ → `status=skipped` (`locked by run <id>`); DB khác trong cùng run vẫn chạy.

### Recovery

`BackupQueueRecoveryService` trên **worker** boot: stale `running`, clear lock stale, re-enqueue orphan `queued`. Restart API **không** fail các run đang chạy trên worker.

---

## Cron hot-reload

`BackupScheduler` đăng ký lúc boot và `reload()` khi:

- `POST /api/v1/config` (body settings cron)
- `PUT /api/v1/admin/settings/:key` với key cron/timezone → `BackupScheduleReloadBus`

Validate cron trước; lỗi → giữ lịch cũ, HTTP 400.  
`BACKUP_SCHEDULE_ENABLED=false` vẫn đăng ký job nhưng không enqueue.

**Lịch cụ thể hiện tại** → [`lich-backup-hien-tai.md`](./lich-backup-hien-tai.md) (không copy lại ở đây để tránh lệch).

---

## Hủy triệt để

`POST /api/v1/admin/backup/runs/:runId/cancel`

| Job state | Việc |
| --- | --- |
| waiting / delayed / prioritized | `job.remove()`, status `cancelled` |
| active | Redis `backup:cancel:<runId>` + PubSub → abort + native kill |

- Postgres: `pg_cancel_backend`, sau 10s `pg_terminate_backend`
- SQL Server: `request.cancel()`, fallback `KILL <spid>`

Default `BACKUP_STATEMENT_TIMEOUT_MS=21600000` (6 giờ).

---

## SSE tiến độ

| Endpoint | Auth | Ghi chú |
| --- | --- | --- |
| `GET /api/v1/runs/:id/stream` | JWT (header hoặc `?access_token=`) | Redis PubSub |
| `GET /api/v1/admin/backup/stream?runId=` | JWT | Legacy |
| `GET /api/v1/public/backup/stream` | Public | Wallboard, không log chi tiết |

Worker publish: `percent`, `rowsProcessed`, `bytesProcessed`, rates, ETA, bảng/DB hiện tại, `status`. Snapshot: `backup:progress:last:<runId>`.

---

## HTTP (prefix `api/v1`)

### Backup — `/api/v1/admin/backup`

| Method | Path | Việc |
| --- | --- | --- |
| `POST` | `/runs?...` | Enqueue (`mode`, `groups`, `databases`). `202` |
| `POST` | `/runs/:runId/cancel` | Hủy (giữ checkpoint) |
| `POST` | `/runs/:runId/resume` | Chạy tiếp `cancelled` / `error` / `partial` |
| `GET` | `/queue` | Snapshot BullMQ + DB |
| `POST` | `/queue/cancel-all-queued` | Hủy mọi `queued` |
| `GET` | `/runs`, `/runs/:runId` | Lịch sử |
| `GET` | `/sources`, `/zones`, `/restore-plan` | Metadata |
| `GET` | `/lookup?q=&compareLive=` | Tra HSBA `his_patienthistory` trên backup mới nhất |
| `GET` | `/folders` | Catalog thư mục: ngày giờ, nội dung, khối lượng |
| `GET` | `/files/tree`, `/files` | Cây / danh sách file (chi tiết) |
| `POST` | `/files/checksum` | Tính SHA-256 / MD5 một file |
| `GET` | `/stream?runId=` | SSE admin |

### Config / runs stream

| Method | Path | Việc |
| --- | --- | --- |
| `POST` | `/api/v1/config` | Settings + hot-reload schedule |
| `GET` | `/api/v1/runs/:id/stream` | SSE một run |

### Public

| Method | Path | Việc |
| --- | --- | --- |
| `GET` | `/api/v1/public/backup/overview` | Wallboard aggregate |
| `GET` | `/api/v1/public/backup/stream` | SSE wallboard |

Overview extras: `activeJob`, `databases[].lagMinutes`, `disk.forecast`, `schedule` (next incr/full, TZ `Asia/Ho_Chi_Minh`).

### Khác

| Method | Path | Việc |
| --- | --- | --- |
| `GET` | `/` | Liveness (Docker healthcheck) |
| `GET` | `/api/v1/health` | Process + freshness (có thể 503) |
| `*` | `/api/v1/auth/*`, `/admin/users`, `/admin/settings` | Auth / users / settings |

---

## Docker Compose

```yaml
backup-api:    command node dist/main.js   # port 3000
backup-worker: command node dist/worker.js # mem_limit 4g
```

Cả hai mount `backup-storage`. Scripts: `yarn start:prod`, `yarn start:worker`, `yarn dev`, `yarn dev:worker`.

---

## LIS keyset

Bảng có PK/unique một cột: `SELECT TOP (@chunk) * WHERE pk > @last ORDER BY pk` → `schema.table.000001.csv.zst`.  
Không khóa → stream full + warn. Chunk theo `BACKUP_CHUNK_SIZE` (cap 500000 cho LIS khi cần).

---

## Việc chưa làm / lưu ý

- Archive filesystem / S3 vẫn no-op (`BACKUP_ARCHIVE_TARGET=none`).
- Profile PACS chưa có.
- BADL mặc định unreachable.
- `KILL` SQL Server cần `ALTER ANY CONNECTION`; đường chính là `request.cancel()`.
- Worker **không** encrypt từng file — dựa vào mã hoá đĩa (giả định vận hành).
