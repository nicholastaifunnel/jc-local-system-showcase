# JC Local System V1 — Operations & Backup

## Install

1. Install **Node.js LTS** (includes npm).
2. Clone or copy project to a **local non-synced path**, e.g. `C:\JC-Local-System`.
3. Run:

```bat
install.bat
```

This runs `npm install`, rebuilds `better-sqlite3`, and `npm run db:migrate`.

## Start / Stop

```bat
start-jc-local.bat   REM opens http://localhost:3847 after health check
stop-jc-local.bat    REM stops the Node process on port 3847
```

Manual dev:

```bash
npm run dev    # port 3847
```

## Data Paths

| Purpose | Path |
|---------|------|
| SQLite DB | `data/jc-local.db` |
| PDFs | `data/files/pdfs/` |
| Product images | `data/files/images/` |
| Shipment Excel | `data/files/shipments/` |
| Export output | `data/exports/<shipment_no>/<timestamp>/` |
| Daily DB backups | `data/backups/db/` |
| Full backups | `data/backups/full/` |
| Logs | `data/logs/app-YYYY-MM-DD.log` |

All `data/` content is gitignored. Database stores **relative** paths only.

## OneDrive / Cloud Sync Warning

**Do not place the project or `data/` folder inside OneDrive, iCloud, Dropbox, or other sync directories.**

SQLite WAL mode and concurrent file access can corrupt the database when sync clients lock files. Keep `C:\JC-Local-System` on a local disk path.

## Backup Strategy

| Type | Trigger | Retention |
|------|---------|-----------|
| Daily DB | First app start each day | 30 files (`lib/backup.ts` prune) |
| Full manual | Settings → 建立完整备份 | Not auto-deleted |
| Export ZIP | Per export run | User-managed under `data/exports/` |

Backups use SQLite `backup()` API (not raw file copy of active DB).

## Image Retention

- Default: **3 natural months** from `product_images.imported_at`
- Settings: 1 / 3 / 6 months or permanent (`0`)
- Runs on first daily startup (non-blocking)
- PDFs are **never** deleted by image cleanup

## Maintenance Buttons (Settings)

- 立即备份数据库
- 建立完整备份
- 运行数据库完整性检查 (`PRAGMA integrity_check`)
- 立即清理过期图片

## Migrations

```bash
npm run db:migrate
```

Runs `scripts/migrate.ts` → `lib/db/runMigrations()`. Failed migrations roll back and do not record version.

## Verify

```bash
npm run verify
```

Runs lint, typecheck, unit tests, integration tests, and production build.

## Single Instance

`start-jc-local.bat` checks port **3847** and `.jc-local.lock` / `.jc-local.pid`. If already running, opens browser only.

## Environment

| Variable | Purpose |
|----------|---------|
| `JC_LOCAL_DATA_ROOT` | Override data directory (used by tests) |
| `PLAYWRIGHT_PORT` | E2E port override (default 3847) |
