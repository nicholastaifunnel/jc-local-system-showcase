# JC Completed Order Reimport Protection Report

## Status

**READY_FOR_USER_COMPLETED_ORDER_REIMPORT_TEST**

## Frozen conclusions

- COMPLETED 1688 ORDERS CANNOT BE IMPORTED TWICE
- THE SOURCE ORDER ID IS THE IMPORT IDEMPOTENCY KEY
- PRODUCT EXISTENCE IS NOT USED TO DECIDE WHETHER AN ORDER WAS IMPORTED
- MERGING PRODUCTS INTO A BUNDLE DOES NOT RESET IMPORT COMPLETION
- DELETING OR REPLACING SOURCE PRODUCTS DOES NOT ENABLE REIMPORT
- A SECOND STANDARD IMPORT WRITES ZERO ORDERS
- A SECOND STANDARD IMPORT WRITES ZERO PRODUCTS
- A SECOND STANDARD IMPORT WRITES ZERO IMAGE RELATIONSHIPS
- A SECOND STANDARD IMPORT WRITES ZERO TRACKING RELATIONSHIPS
- ALREADY IMPORTED ORDERS ARE SKIPPED PER ORDER
- NEW ORDERS IN THE SAME BATCH STILL IMPORT NORMALLY
- PARTIAL HISTORICAL IMPORTS CAN STILL USE THE EXISTING REPAIR FLOW
- FAILED TRANSACTIONS ARE NOT MARKED COMPLETE
- CONCURRENT IMPORTS CANNOT COMPLETE THE SAME ORDER TWICE
- LONG 1688 ORDER IDS REMAIN EXACT STRINGS
- PDF VALIDATION IS UNCHANGED
- PARSER V12 IS UNCHANGED
- IMAGE RULES ARE UNCHANGED
- BUNDLE BUSINESS RULES ARE UNCHANGED
- INVENTORY RULES ARE UNCHANGED
- GOOGLE SHEETS IS UNCHANGED
- COLLECTOR IS UNCHANGED
- SYSTEM ORDER NUMBERING IS UNCHANGED
- FORMAL EXPORT IS UNCHANGED
- HOTSNET IS UNCHANGED
- EXISTING DUPLICATE PRODUCTS WERE NOT AUTOMATICALLY DELETED
- PRODUCTION DATABASE WAS NOT MODIFIED
- NO PRODUCTION IMPORT
- NO REPAIR
- NO RESET
- USER DIRTY AND UNTRACKED FILES WERE PRESERVED
- NOT PUSHED

## 1. Start HEAD

`d91ef74a618c6a29eb8da3a08842afb21782aafd` (`d91ef74`) on `master`

## 2. Finish HEAD

- Start: `d91ef74a618c6a29eb8da3a08842afb21782aafd` (`d91ef74`)
- Implementation: `41fd7b03625e041d58cd344500ee497861cd9ff9` (`41fd7b0`)
- Docs / final tip: `5be5e50aae98d132d7a6257760f153cc794eb4c8` (`5be5e50`)

## 3. Commits

1. `41fd7b0` — `fix: prevent reimport of completed source orders`
2. `5be5e50` — `docs: record completed-order import protection`  
   Note: docs commit SHA refers to the tip containing this report; Git cannot embed a commit’s final self-SHA inside its own tree without an amend cycle. Verify with `git rev-parse HEAD`.

## 4. Target order

`5126656575001006438` (exact string)

## 5. System order 101

Source subfolder: `系统订单 101`  
PDF: `5126656575001006438.pdf`  
Document id: `530`  
SHA256: `f5b144ffb1d430f11a4d1d8e24df86827b66c314bf169b13487d680a25137b81`

## 6. First import fact

- Order DB id: `524`
- First imported_at: `2026-08-03 08:04:53`
- parse_status: `success`
- parser_version: `deterministic-parser-v12`
- Initial import products: ids `1902`–`1906` (5 import SKUs; seals are indices 2–5)

## 7. Bundle integration fact

- Bundle product id: `1909`
- Name: `夜光小海豹摆件-4个`
- Created: `2026-08-03 08:07:51`
- Components: `1903`, `1904`, `1905`, `1906` set `active = 0`
- Bundle did **not** delete the order row, `imported_at`, source document, or order-level completion evidence

## 8. Root cause of the second duplicate import

Current duplicate detection was **not** order-completion based.

1. Standard import duplicate PDF path / repair completeness looked at **`active = 1` products only**.
2. After bundling, inactive source SKUs became invisible to repair / completeness checks.
3. The document was treated as product-incomplete (`duplicate_partial` / repairable).
4. Repair inserted a second set of active import products on the **same** document:

| Field | First set | Second set (duplicates) |
| --- | --- | --- |
| Product ids | 1903–1906 | 1915–1918 |
| Created | 2026-08-03 08:04:53 | 2026-08-03 12:14:22 |
| Images | 1805–1808 | 1817–1820 |

So the bug was: **product active/bundle shape was used as a proxy for “was this order imported?”**

## 9. Previous duplicate detection SoT

- PDF SHA256 uniqueness on `source_documents`
- For new PDF bytes: skip creating a second order row if `order_no_normalized` already exists, but still allow other write paths
- Completeness / repairability based on **active** products for the document

## 10. Fixed duplicate detection SoT

Order-level completion in `lib/order-import-completion.ts`, keyed by exact string `order_no_normalized`:

- `IMPORT_COMPLETED` = order exists + successful source document + at least one historical `source_type='import'` product with `pdf_item_index > 0` (**including inactive**)
- Standard import skips completed orders before business writes
- Repair no longer treats inactive / bundled-away import rows as missing

No migration. Reuses existing `orders` + `products` + `source_documents` facts.

## 11. Depends on current product existence?

No. Completion uses historical import product rows even when `active = 0`. Active count is informational only.

## 12. IMPORT_COMPLETED

Order row exists, linked document `parse_status = 'success'`, and `COUNT(import products with pdf_item_index > 0) > 0` including inactive rows.

## 13. IMPORT_PARTIAL

Order exists on a successful document, but import product count is 0. Standard import is blocked; existing recheck / repair remains the recovery path.

## 14. IMPORT_FAILED

Document/order evidence shows failed parse with no successful import products. Retry follows existing failed/repair rules; same SHA does not create a second `source_documents` row.

## 15. Repair flow preserved

- True missing products / identifiers / images on partial historical imports remain repairable
- Completed orders after user bundle/edit are `not_needed`, not `pdf_and_image_repairable`
- Repair still cannot recreate rows that already exist for the same `order_id + pdf_item_index + source_type='import'`

## 16. Bundle vs completion

Bundle sets component `active = 0` and creates a bundle product. It does **not** clear order import completion. After the fix, that remains true operationally and in classification.

## 17. Standard import skip behavior

After parse + completeness gate, every 1688 order number is classified.  
If all target orders are `IMPORT_COMPLETED`:

- outcome: `already_imported_skip`
- reason: `ORDER_ALREADY_IMPORTED_SKIP` (same PDF) or `ORDER_ALREADY_IMPORTED_SOURCE_CHANGED` (different PDF/hash/folder)
- writes: 0 orders / 0 products / 0 images / 0 tracking

## 18. Batch with mixed orders

Completed orders are skipped per order; new `NOT_FOUND` orders continue normal import. One completed order does not cancel the batch.

## 19. Different PDF hash

Still skipped when the 1688 order id is already `IMPORT_COMPLETED`. No second product set is created.

## 20. Concurrency

- Process-local order locks in `lib/order-import-lock.ts` shared by import and repair
- Write transactions use `BEGIN IMMEDIATE` (`.immediate()`)
- Live re-classification inside the write transaction
- Contended second request returns `ORDER_ALREADY_IMPORTED` / skip with 0 writes

## 21. Long order id protection

Always stored and compared as strings via `normalizeOrderNo`. Tests prove nearby 19-digit ids that collide under `Number()` remain distinct as strings.

## 22. Migration?

No. Migration version unchanged. No schema change.

## 23. Target order read-only audit

| Item | Value |
| --- | --- |
| Order id | 524 |
| Document id | 530 |
| First import | 2026-08-03 08:04:53 |
| Bundle | 1909 @ 2026-08-03 08:07:51 |
| Suspected second create | 1915–1918 @ 2026-08-03 12:14:22 |
| Import products (all) | 1902–1906 + 1915–1918 |
| Active import after bundle + dupes | 1902 + 1915–1918 |
| Bundle components | 1903–1906 |

## 24. Existing duplicate product count

4 suspected second-create seal SKUs (`1915`–`1918`) plus their 4 new image rows (`1817`–`1820`).

## 25. Existing bundle relationship

Bundle `1909` still references original components `1903`–`1906`. Duplicates are **not** bundle components.

## 26. Auto-delete duplicates?

**No.** Existing duplicates were only audited. Cleanup requires separate user authorization because sales/inventory/image/sheet links must be checked first.

### Duplicate cleanup safety notes (audit only)

- Safe delete is **not** certified here
- Would touch at least: `products`, `product_images`, `product_source_logistics`, possible shipment/receiving links
- Must not disturb bundle `1909` or components `1903`–`1906`

## 27–36. Verification

| Check | Result |
| --- | --- |
| Unit (`order-import-completion`, import audit/unit) | PASS |
| Integration (completed-order protection, import-api, import-repair, pdf-repair-image) | PASS |
| Playwright (`completed-order-reimport-protection.spec.ts`) | PASS |
| Concurrency coverage | PASS (integration) |
| Bundle regression | PASS |
| Repair regression | PASS |
| typecheck | PASS |
| lint (changed files) | PASS |
| build | PASS |
| git diff --check (changed files) | PASS |

## 37. Production DB evidence (read-only)

Captured during task (DB was locked by another process for hash at one moment; later readable):

| Metric | Value |
| --- | --- |
| Path | `C:\jc-local-system\data\jc-local.db` |
| Size | `4775936` |
| mtime (UTC) | `2026-08-03T12:14:06.100Z` |
| SHA256 | `09d14b72cd44707b3967e3b768b7dc4725be025e25659299c892cc6362dc5b1f` |
| WAL size | `4185952` |
| WAL SHA256 | `395823346476998b2a2301f8ac41d1cbb1f6eec34f924e4fa52dec04da828ae5` |
| integrity_check | `ok` |
| foreign_key_check | empty |
| Orders | 507 |
| Products | 1850 |
| Source documents | 511 |
| Product images | 1752 |
| Bundle components | 191 |
| Customers table | N/A |

Implementation and automated tests used temporary/isolated DBs only.

## 38–46. Untouched production actions

| Action | Done? |
| --- | --- |
| Formal import | No |
| 一键修复 on production | No |
| Delete products | No |
| Modify inventory | No |
| Google Sheets | No |
| Collector | No |
| Formal Export | No |
| Hotsnet | No |
| Push | No |

## 47. User dirty / untracked preserved

Yes. Pre-existing dirty report markdown and untracked backups/runtime/tmp artifacts were left alone. Only task files were staged.

## Code changes (allowed scope only)

- `lib/order-import-completion.ts` — order-level SoT
- `lib/order-import-lock.ts` — import/repair mutex
- `lib/import-service.ts` — pre-write skip / zero-write completed orders
- `lib/import-repair.ts` — inactive/bundle rows are not “missing”
- `lib/import-audit.ts` — `already_imported_skip` outcome
- `app/import/page.tsx` — skip messaging and summary counts
- tests + this report

## Suggested user verification

1. Open Import, select `系统订单 101` again, click 开始导入.
2. Expect: `已导入跳过` for `5126656575001006438`, zero new products.
3. Recheck should **not** mark the bundled completed order as product-repairable merely because components are inactive.
4. Do **not** delete `1915`–`1918` until a separate cleanup authorization.
