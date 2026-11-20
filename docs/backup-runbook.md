# Backup runbook

Cập nhật: **2026-11-20**.

Engine chung trong `src/modules/backup/`. Checkpoint theo id monotonic (`ad_changelog_id` / `rev` / PK), không theo giờ tường kết thúc.

**Liên quan:** [`luong-he-thong.md`](./luong-he-thong.md) · [`lich-backup-hien-tai.md`](./lich-backup-hien-tai.md) · [`bao-mat-va-luu-tru.md`](./bao-mat-va-luu-tru.md)

## RPO / RTO (HIS + EMR CSDL)

| System | RPO | RTO | Lịch (xem chi tiết cron) |
| --- | --- | --- | --- |
| HIS | ≤ 24h vận hành hiện tại (incr đêm) | ≤ 4h mục tiêu khôi phục | HIS incr 23:00 CN–T5; full T6 19:00 |
| EMR | ≤ 4h | ≤ 4h | EMR incr mỗi 4 giờ; full T7 22:00 |
| LIS | Incremental đêm T3–T7; full CN | — | Xem [`lich-backup-hien-tai.md`](./lich-backup-hien-tai.md) |

Retention: **30 ngày** artifact trên primary zone (chain guard giữ baseline `full/` mới nhất + mọi run sau đó).

**Giả định:** ổ `/mnt/5AE4E9F5E4E9D375` đã mã hoá ở tầng đĩa. Worker ghi `.csv.zst` plain trên mount.

PACS / file EMR / DICOM / PDF LIS: ngoài phạm vi DB backup hiện tại.

## Production target — Ubuntu Docker

Server: `xp-cntt-server`.

| Thành phần | Ghi chú |
| --- | --- |
| Ổ backup | `/dev/sdb1` → `/mnt/5AE4E9F5E4E9D375` (~11 TB), **đã mã hoá** (giả định) |
| Ổ OS | `/dev/sda` — Docker + log |
| App DB / Redis | External trên mạng `docker-env_backend` |
| Image | `core-backup-worker:latest` — `backup-api` + `backup-worker` |

```bash
cd /var/www/core-backup-worker-BE
cp .env.example .env                 # NODE_ENV=production, JWT, DB/Redis, SETTINGS_SECRET_KEY
cp .env.settings.example .env.settings  # passwords nguồn + volumes (lần đầu)
./deploy.sh
```

`deploy.sh` / `scripts/deploy-prod.sh`:

1. Từ chối nếu mount backup không thật hoặc `NODE_ENV≠production`
2. Tạo `backup-storage/{meta,his,emr,lis}`, chown uid 1000
3. `docker compose --env-file .env build/up`

| Check | Ý nghĩa |
| --- | --- |
| `GET /` | Liveness container (luôn 200) |
| `GET /health` | Freshness — có thể 503 trước lần backup thành công đầu |

Trong image: `node dist/main.js` / `dist/worker.js`. Không có `yarn backup:run` (thiếu ts-node). Trigger qua cron Nest hoặc admin API.

### Settings trong app DB

`.env` chỉ infrastructure: `NODE_ENV`, `PORT`, JWT, `DB_*`, Redis, `SETTINGS_SECRET_KEY`, `SETTINGS_SEED_FILE`.

Mọi `BACKUP_*`, `HIS_*` / `EMR_*` / `LIS_*`, alerts → `app_settings` (DB first).  
`*_PASSWORD` lưu `enc:v1:…`, **không** fallback env.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/v1/admin/settings?category=backup` | List (secrets masked) |
| `PUT` | `/api/v1/admin/settings/:key` | Upsert; cron/timezone → hot-reload |

```bash
yarn settings:sync-from-env -- --env-file=.env.settings --all --include-paths --dry-run
yarn settings:sync-from-env -- --env-file=.env.settings --all --include-paths --force
```

## Dev / laptop

```env
BACKUP_ROOT=../.backup-dev
BACKUP_VOLUME_META=volumes/meta
BACKUP_VOLUME_HIS=volumes/his
BACKUP_VOLUME_EMR=volumes/emr
BACKUP_VOLUME_LIS=volumes/lis
BACKUP_DEV_ROW_LIMIT=100
BACKUP_SCHEDULE_ENABLED=false
```

```bash
yarn
yarn backup:ensure-volumes
yarn dev          # API
yarn dev:worker   # worker
```

`yarn start` / production **từ chối** `BACKUP_DEV_ROW_LIMIT≠0`.

## Run modes

| Command | Mode |
| --- | --- |
| `yarn dev` / `yarn dev:worker` | Sample dumps (`BACKUP_DEV_ROW_LIMIT` > 0) |
| `yarn start:prod` / `yarn start:worker` | Production Node |
| `yarn backup:run` | CLI cùng engine (host có ts-node; không trong image Docker) |
| `yarn backup:run -- --full` | Force re-baseline |

### CLI trên host (không Docker)

1. Lấy lock per-DB khi chạy qua queue; CLI path vẫn dùng engine chung.
2. Mỗi DB `ready`: capture tip → copy theo mode.
3. Ghi `runs/<runId>/` trên volume nhóm; cập nhật `state/<db>.json` khi DB OK.
4. `manifest.json` trên meta + volume tham gia.
5. Retention 30 ngày + chain guard.

## Admin API (JWT `@Auth()`)

Prefix thực tế: `/api/v1/...`

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/admin/backup/runs?mode=incremental\|full\|logical&groups=&databases=` | `202` |
| `POST` | `/admin/backup/runs/:runId/cancel` | Hủy |
| `POST` | `/admin/backup/runs/:runId/resume` | Resume checkpoint |
| `GET` | `/admin/backup/runs`, `/runs/:runId` | Lịch sử |
| `GET` | `/admin/backup/queue` | BullMQ snapshot |
| `GET` | `/admin/backup/sources` | Inventory + watermarks |
| `GET` | `/admin/backup/zones` | Primary volumes |
| `GET` | `/admin/backup/restore-plan?database=produce` | Thứ tự file restore |
| `GET` | `/admin/backup/lookup?q=&compareLive=` | HSBA trên backup HIS |
| `GET` | `/admin/backup/folders` | Catalog thư mục (ngày giờ, nội dung, size) |
| `GET` | `/admin/backup/files`, `/files/tree` | Chi tiết file |
| `POST` | `/admin/backup/files/checksum` | Hash một file |

FE: `/files` = “Thư mục backup”; `/runs` = lịch sử job; `/config` = settings.

## Schedule

Canonical cron values: [`lich-backup-hien-tai.md`](./lich-backup-hien-tai.md).

Đăng ký lúc boot; đổi expression/timezone → hot-reload qua settings API (không cần restart).  
Bật/tắt: `BACKUP_SCHEDULE_ENABLED` trong `app_settings`.

Độ ưu tiên resolve incr: `BACKUP_INCREMENTAL_CRON_<db>` → `BACKUP_<GROUP>_INCREMENTAL_CRON` → `BACKUP_INCREMENTAL_CRON`.

## Layout trên đĩa

```text
<meta>/
  locks/<database>.lock
  runs/<runId>/manifest.json

<his|emr|lis>/
  state/<database>.json
  snapshots/<database>/          # overwrite mode (EMR không revinfo, …)
  runs/<runId>/<database>/{full,append,cdc,logical}/
  runs/<runId>/manifest.json
```

Nén mặc định: `*.csv.zst` (`BACKUP_COMPRESSION=zstd`, level 3, verify bật).

## Retention

- `BACKUP_RETENTION_DAYS=30`
- Không xóa `state/`
- Giữ baseline `full/` mới nhất + mọi run sau đó (kể cả > 30 ngày)
- Run cũ hơn baseline và quá cutoff → xóa trên từng volume

## Restore (zstd)

```bash
cd /path/to/runs/<runId>/<database>
sha256sum -c SHA256SUMS
zstd -t full/some_table.csv.zst

zstd -dc full/adempiere.ad_user.csv.zst \
  | psql -h localhost -U postgres -d app_db_recovery \
    -c "\copy adempiere.ad_user FROM STDIN WITH (FORMAT csv, HEADER true)"
```

Legacy gzip:

```bash
gzip -dc full/adempiere.ad_user.csv.gz | psql ... -c "\copy ..."
```

Logical dump:

```bash
pg_restore -Fd -j 4 -d app_db_recovery /path/to/runs/<runId>/<database>/logical
```

Schema-only (khi có):

```bash
zstd -dc schema/schema.sql.zst | psql ... -v ON_ERROR_STOP=1
```

### Monthly restore drill

1. Postgres tạm (container).
2. Restore schema + mẫu CSV hoặc logical dump.
3. Ghi RTO + row count bảng lõi.

## Tests

```bash
yarn backup:test
```

## Out of scope

Binary ngoài DB, `isofh_pay`, `produce_old`/`produce_bak`, restore tự động end-to-end, BADL (unreachable), PACS, PDF LIS share, archive S3 thật.

## Windows Task Scheduler (tuỳ chọn / legacy)

Có thể chạy CLI trên Windows với volume tuyệt đối. Production chuẩn hiện tại là **Docker trên Ubuntu** ở trên — đừng lấy path `C:\` / `D:\` làm nguồn sự thật cho server này.
