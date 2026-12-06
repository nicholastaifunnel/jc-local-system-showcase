# Export Download Fix Report

**Date:** 2026-07-09  
**Project:** JC Local System V1  
**Base commit:** 3b9acd1

## Root Cause

Export failed with:

```
cannot save file C:\jc-local-system\data\exports\60978115\2026-07-09T14-24-38\Live_Import.xlsx
```

**Cause:** SheetJS ESM build does not ship Node `fs` integration for `XLSX.writeFile()`. The library attempted to write directly to an absolute Windows path without a filesystem adapter, which fails in the Next.js server runtime.

**Secondary issues fixed:**

- Timestamp directories used `:` (invalid on Windows paths in some contexts) — now `2026-07-09_14-24-38`
- ZIP was not always co-located with export artifacts — now written inside the same export folder
- Browser had no HTTP download path — server now returns `excelDownloadUrl` / `zipDownloadUrl`

## Fix Summary

| Area | Change |
|------|--------|
| Excel write | `XLSX.write` → `Buffer` → `fs.writeFileSync` |
| Directory | `data/exports/<shipment_no>/<safe_timestamp>/` |
| Download API | `GET /api/export/download?file=...` with path traversal guard |
| Open folder | `POST /api/export/open-folder` opens Explorer |
| Export page | Download Excel / ZIP / Open folder buttons |
| Hidden records | Export excludes `receiving_records.is_hidden = 1` |

## Formal Validation (60978115)

| Check | Result |
|-------|--------|
| Backup `data/` | `data-backup-pre-transform-20260709-232257` |
| Excel generated | `Live_Import.xlsx` (16,976 bytes) |
| ZIP generated | `JC_EXPORT_60978115_2026-07-09_15-26-11.zip` |
| Confirmed items | 6 (includes 8898, unchanged) |
| Safe timestamp | `2026-07-09_15-26-11` (no colons) |
| Path traversal blocked | Integration test PASS |
| Missing file Chinese error | Integration test PASS |

**Note:** Dev server on port 3847 must be restarted (`npm run dev`) to load the fixed export code. Direct `runExport()` via current codebase succeeds against production data.

## Regression Tests

- `tests/integration/product-transformation.test.ts` — export directory, download resolver, path traversal
- `npm run lint` — PASS (warnings only)
- `npm run typecheck` — PASS
- `npm run test` — 102 PASS
- `npm run test:integration` — 39 PASS
- `npm run test:e2e` — 18 PASS
- `npm run build` — PASS

## Verdict

**EXPORT DOWNLOAD: PASS**
