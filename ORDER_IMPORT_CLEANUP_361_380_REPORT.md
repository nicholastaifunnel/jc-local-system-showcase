# Order Import Cleanup Report — Copy (361) to (380)

## 1. Execution metadata

| Field | Value |
| --- | --- |
| Execution date (Malaysia, UTC+8) | 2026-07-20 23:48:56 |
| Pre-task HEAD | `5e6f4d6` |
| Code fix commit | `a354d81` — `fix: preserve complete product names and specifications` |
| Formal DB | `C:\jc-local-system\data\jc-local.db` |
| DB size before delete | 3,424,256 bytes |
| DB mtime before delete | 2026-07-20T15:13:24.018Z |
| Migration | schema_migrations max version **17** (`017_add_product_selling_price.sql`) |

## 2. Consistency backup

| Field | Value |
| --- | --- |
| Backup path | `C:\jc-local-system\backups\pre-delete-orders-copy-361-380-20260720-234856.db` |
| Backup size | 3,428,352 bytes |
| Backup SHA256 | `52b946b888455afee209a58763d88b55cf8edab2c916cbc215db85c170eb68ef` |
| Backup integrity_check | `ok` |
| Backup method | SQLite Backup API (`better-sqlite3` `.backup()`) |
| Git | not committed |

## 3. Target identity

| Field | Value |
| --- | --- |
| Import run ID | **21** |
| Proof | `import_run_items` for run 21 = exactly 20 rows; folder names are exact `订单 - Copy (361)` … `(380)` |
| Historical duplicates | none (each basename had exactly one `source_documents` row) |
| Copy (360) mixed in | no |
| Copy (381) mixed in | no |

### Exact 20 source basenames and order numbers

| Source basename | Order number |
| --- | --- |
| 订单 - Copy (361) | 5124029078753006438 |
| 订单 - Copy (362) | 5124599821254042448 |
| 订单 - Copy (363) | 5124596905549042448 |
| 订单 - Copy (364) | 5124282590015015620 |
| 订单 - Copy (365) | 5124544740745042448 |
| 订单 - Copy (366) | 5124282590015106821 |
| 订单 - Copy (367) | 5124304442832015620 |
| 订单 - Copy (368) | 5124192195166024802 |
| 订单 - Copy (369) | 5124687085702006438 |
| 订单 - Copy (370) | 5124192159743133649 |
| 订单 - Copy (371) | 5124688309713006438 |
| 订单 - Copy (372) | 5124367226936015620 |
| 订单 - Copy (373) | 5124687841753015620 |
| 订单 - Copy (374) | 5124844584011097639 |
| 订单 - Copy (375) | 5124423315204106821 |
| 订单 - Copy (376) | 5124415575354142831 |
| 订单 - Copy (377) | 5124426087563015620 |
| 订单 - Copy (378) | 5124939013897006438 |
| 订单 - Copy (379) | 5124939013897042448 |
| 订单 - Copy (380) | 5124910068289006438 |

## 4. Table counts (before / deleted / after)

| Table | before | deleted | after |
| --- | --- | --- | --- |
| source_documents (targets) | 20 | 20 | 0 |
| orders (targets) | 20 | 20 | 0 |
| products (targets) | 61 | 61 | 0 |
| order_identifiers | 60 | 60 | 0 |
| product_images (rows) | 61 | 61 | 0 |
| product_source_logistics | 58 | 58 | 0 |
| short_name_batch_items | 61 | 61 | 0 |
| import_run_items | 20 | 20 | 0 |
| import_runs (id=21) | 1 | 1 | 0 |
| import_repair_attempts | 0 | 0 | 0 |
| shipment_product_links | 0 | 0 | 0 |
| receiving_records | 0 | 0 | 0 |
| export_items | 0 | 0 | 0 |
| product_transformations | 0 | 0 | 0 |
| bundle / split | 0 | 0 | 0 |

Balance check: `before - deleted = after` for all target tables.

## 5. Physical files

| Item | Count |
| --- | --- |
| Managed files deleted (PDF + exclusive images under `data\`) | **73** |
| Shared / still-referenced image files retained (orphan candidates) | **8** |
| User original source PDFs outside system data | **not deleted** |
| Formal Export ZIP / Hotsnet artifacts | **not deleted** |

## 6. Immutable reference check

| Check | Result |
| --- | --- |
| Formal Export / export_items referencing target products | **0** |
| Confirmed receiving rows | **0** |
| Hotsnet historical SUCCESS/SAVED_UNVERIFIED jobs for these products | **none found in DB linkage** (no export items) |
| Action | Safe to delete; no historical artifact rewrite |

## 7. Post-delete verification

| Check | Result |
| --- | --- |
| integrity_check | `ok` |
| foreign_key_check | 0 violations |
| Copy (360) | unchanged — document_id 334, orders=1, products=2 |
| Copy (381) | still absent (count=0) |
| Sentinel orders | 3 unrelated orders product counts unchanged |
| API health `http://localhost:3847/api/health` | 200 |
| API products list | 200 (read-only) |

## 8. Explicit non-actions

- No automatic reimport
- No Formal Export
- No Hotsnet Dry Run / upload
- No Google Sheets write
- No Migration
- No VACUUM
- No push
- No global backfill

## 9. Final state

System is waiting for the user to personally re-import Copy (361)–(380) to retest complete product name and specification parsing.

Temporary audit artifacts (not in Git):

- `tmp/cleanup-361-380-audit.json`
- `tmp/cleanup-361-380-result.json`
- `tmp/delete-copy-361-380.mjs` (one-shot, ignored tmp)
