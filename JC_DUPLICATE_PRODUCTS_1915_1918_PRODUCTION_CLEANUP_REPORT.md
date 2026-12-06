# Product 1915–1918 Production Cleanup Report

## 1. Outcome

**AUTHORIZED PRODUCTION DATABASE CLEANUP COMPLETED**

The duplicate product rows `1915`, `1916`, `1917`, and `1918` were safely removed from the formal database in one `BEGIN IMMEDIATE` transaction. Only their exclusive child rows were removed. Order `524`, source document `530`, bundle `1909`, original products `1903`–`1906`, all physical image files, and every unrelated business row were retained.

No import, repair, Collector, Google Sheets, Formal Export, Hotsnet, Reset, Migration, or Push operation was run.

## 2. Execution metadata

| Field | Value |
| --- | --- |
| Execution date | `2026-08-03` |
| Formal database | `C:\jc-local-system\data\jc-local.db` |
| Actual starting HEAD | `61bd021f9d49a77c3a9ce24567a9375f47cc066c` |
| Starting short HEAD | `61bd021` |
| Branch | `master` |
| Schema migration max | `17` before and after |
| Authorization | User-authorized targeted deletion of product IDs `1915`–`1918` |
| Transaction | One `BEGIN IMMEDIATE` transaction |
| Push | **Not run** |

The pre-existing dirty worktree was protected. Five tracked user-modified report files and the existing untracked files/directories were not edited, staged, removed, moved, stashed, or reset. The final Git commit is restricted to this report and the dedicated cleanup script.

## 3. Duplicate identity proof

### 3.1 Target order

| Field | Value |
| --- | --- |
| 1688 order number | `5126656575001006438` |
| Internal order | `524` |
| Source document | `530` |
| Source folder | `系统订单 101` |
| Source PDF | `5126656575001006438.pdf` |
| PDF SHA-256 | `f5b144ffb1d430f11a4d1d8e24df86827b66c314bf169b13487d680a25137b81` |
| First import time | `2026-08-03 08:04:53` |
| Parse status | `success` |
| Parser | `deterministic-parser-v12` |

### 3.2 Original/duplicate mapping

Each target matched its original row exactly on PDF item index, original name, color, specification, original quantity, unit price, and line total.

| PDF item | Original product | Original created | Original state | Duplicate product | Duplicate created | Duplicate state |
| ---: | ---: | --- | --- | ---: | --- | --- |
| 2 | `1903` | `2026-08-03 08:04:53` | inactive, quantity `0` | `1915` | `2026-08-03 12:14:22` | active, quantity `15` |
| 3 | `1904` | `2026-08-03 08:04:53` | inactive, quantity `0` | `1916` | `2026-08-03 12:14:22` | active, quantity `15` |
| 4 | `1905` | `2026-08-03 08:04:53` | inactive, quantity `0` | `1917` | `2026-08-03 12:14:22` | active, quantity `15` |
| 5 | `1906` | `2026-08-03 08:04:53` | inactive, quantity `0` | `1918` | `2026-08-03 12:14:22` | active, quantity `15` |

Import repair attempt `38` is the direct creation evidence:

| Field | Value |
| --- | --- |
| PDF | `530` |
| Started/finished | `2026-08-03 12:14:22` |
| Status | `repaired_verified` |
| Added products | `4` |
| Added relations | `4` |

The historical repair attempt and its JSON snapshots were retained as immutable audit history. They are not active product foreign-key relationships.

## 4. Bundle safety proof

Bundle `1909` is the active product `夜光小海豹摆件-4个`, quantity `15`, selling price `RM 1.90`.

Its four component relationships point only to the original rows:

| Bundle | Component | Per bundle | Bundle quantity | Consumed |
| ---: | ---: | ---: | ---: | ---: |
| `1909` | `1903` | 1 | 15 | 15 |
| `1909` | `1904` | 1 | 15 | 15 |
| `1909` | `1905` | 1 | 15 | 15 |
| `1909` | `1906` | 1 | 15 | 15 |

The four `bundle_image_candidates` rows also point only to original products `1903`–`1906` and original image rows `1805`–`1808`. Products `1915`–`1918` had no bundle component, bundle image candidate, dedup request, split, or transformation reference.

## 5. Read-only dependency audit

The complete SQLite foreign-key graph was enumerated dynamically. The only non-zero references to `1915`–`1918` were exclusive child rows:

| Table | Column | Rows | IDs | Disposition |
| --- | --- | ---: | --- | --- |
| `product_images` | `product_id` | 4 | `1817`–`1820` | deleted |
| `product_source_logistics` | `product_id` | 4 | `1037`–`1040` | deleted |
| `short_name_batch_items` | `product_id` | 4 | `1497`–`1500` | deleted |

Short-name batch `30` was shared with products `1910`–`1914`. The parent batch and the five unrelated detail rows were retained. Its completed aggregate remains historical execution metadata, consistent with the application’s existing product-delete behavior.

### 5.1 Business stop checks

All checks below returned zero target references:

- `bundle_components`
- `bundle_image_candidates`
- `bundle_request_dedup`
- `export_items`
- `product_inherited_identifiers`
- `product_source_orders`
- `product_splits`
- `product_transformations`
- child `products.parent_product_id`
- `receiving_records`
- `shipment_manual_order_pull_products`
- `shipment_product_links`
- `source_document_shipment_match_products`

Additional findings:

- selling prices on all four targets were `NULL`;
- no receiving row or product code existed, so there was no target product identity available to Google Sheets, Formal Export, or Hotsnet workflows;
- no target ID appeared in `lightweight_audit_logs` or `maintenance_runs`;
- no direct Google Sheets product-ID relation exists in the database schema;
- Google Sheets was not contacted, read, or written;
- the target order, identifiers, import run history, and repair audit history were retained.

## 6. Image audit

Each duplicate image row reused the exact stored path and SHA-256 of its corresponding original product image:

| Duplicate | Original | Stored image SHA-256 |
| ---: | ---: | --- |
| `1915` | `1903` | `a98d5f2694bbcf058fbcbc3ecfeb4965932c3011287507cc13117c7bb7ddcdb5` |
| `1916` | `1904` | `69bbd1df1d030ef794fb883e07e71c5e9c571265ad53b04f18c0d442d43e6757` |
| `1917` | `1905` | `b47a6b74955e4839da4062fc4425a905ccd0ae72a67ab16e6452f315bfb4e8ef` |
| `1918` | `1906` | `9864d5cf6cf2860ba219dd96d79cbbb9583f778fd014df960e146bf460789a69` |

All four physical files existed before deletion, their content hashes matched their names, and they remained present with the same hashes after deletion. **No image file was deleted or modified.**

## 7. Verified production backup

The formal database was placed under a `BEGIN IMMEDIATE` writer lock before backup. While the lock was held and before any delete statement, an online SQLite Backup API snapshot was created and independently reopened.

| Field | Value |
| --- | --- |
| Backup | `C:\jc-local-system\backups\pre-delete-duplicate-products-1915-1918-20260803T125808824Z.db` |
| Size | `4,796,416` bytes |
| SHA-256 | `fc74d6251111272a2a6b3e134f5140ce138fe98954cd89d0329dc3f09e0fd1ad` |
| `integrity_check` | `ok` |
| `foreign_key_check` | 0 rows |
| Schema migration max | `17` |
| Table counts vs locked pre-state | exact match |
| Inventory totals vs locked pre-state | exact match |
| Target rows vs locked pre-state | exact match |

The live database remained in WAL mode; no manual checkpoint was run. The backup is a standalone consistent database and does not require a separate WAL file.

## 8. Transaction delete set

The transaction explicitly deleted only:

| Table | Deleted rows |
| --- | ---: |
| `product_images` | 4 |
| `product_source_logistics` | 4 |
| `short_name_batch_items` | 4 |
| `products` | 4 |

The product delete was further constrained by:

- exact IDs `1915`–`1918`;
- `order_id = 524`;
- `document_id = 530`;
- `source_type = 'import'`;
- `created_at = '2026-08-03 12:14:22'`.

Every expected row count had to equal exactly four or the transaction would roll back.

## 9. Before/after validation

| Invariant | Before | After | Result |
| --- | ---: | ---: | --- |
| Orders | 507 | 507 | unchanged |
| Products | 1,850 | 1,846 | exactly -4 |
| Product images | 1,752 | 1,748 | exactly -4 rows; 0 files |
| Product source logistics | 817 | 813 | exactly -4 |
| Short-name batch items | 1,439 | 1,435 | exactly -4 |
| Bundle components | 191 | 191 | unchanged |
| Receiving records | 1,578 | 1,578 | unchanged |
| Shipment product links | 1,578 | 1,578 | unchanged |
| Export items | 2,638 | 2,638 | unchanged |
| Schema migrations | 17 | 17 | unchanged |

All other table counts were asserted unchanged.

### 9.1 Inventory

| Quantity scope | Before | After | Delta |
| --- | ---: | ---: | ---: |
| All products | 54,967 | 54,907 | -60 |
| Active products | 54,922 | 54,862 | -60 |
| Order `524` | 95 | 35 | -60 |
| Targets `1915`–`1918` | 60 | 0 | -60 |
| Bundle `1909` | 15 | 15 | unchanged |

The exact 60-unit reduction is the duplicated inventory (`4 × 15`). Original component quantities remain zero because they were already consumed into bundle `1909`.

### 9.2 Order-level import completion

The application’s real `classifyOrderImportCompletion` function was run independently after commit:

| Field | Before | After |
| --- | --- | --- |
| State | `IMPORT_COMPLETED` | `IMPORT_COMPLETED` |
| Reason | `ORDER_ALREADY_IMPORTED_SKIP` | `ORDER_ALREADY_IMPORTED_SKIP` |
| Order rows | 1 | 1 |
| Import product rows | 9 | 5 |
| Active import product rows | 5 | 1 |

The five retained import rows are product `1902` plus original products `1903`–`1906`. Inactive bundled-away originals count toward the durable completion fact.

### 9.3 Final database checks

| Check | Result |
| --- | --- |
| Target products remaining | 0 |
| Original products `1903`–`1906` | retained and byte-for-byte row-equal |
| Bundle `1909` | retained and row-equal |
| Bundle component set | retained and row-equal |
| Order `524` | retained and field-equal |
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA foreign_key_check` | 0 rows |
| Schema migration max | `17` |
| Shared image files | 4/4 retained with matching hashes |

## 10. Explicit non-actions

- No order deletion
- No source document deletion
- No original product deletion
- No bundle deletion or edit
- No physical image deletion or edit
- No import or import repair
- No 1688 Collector operation
- No Google Sheets operation
- No Formal Export operation
- No Hotsnet operation
- No Reset
- No Migration
- No application restart or database checkpoint
- No Push
- No user dirty/untracked file modification

## 11. Recovery

If rollback is ever requested, stop the application first and restore only from:

`C:\jc-local-system\backups\pre-delete-duplicate-products-1915-1918-20260803T125808824Z.db`

Restoration was not performed and requires separate user authorization.
