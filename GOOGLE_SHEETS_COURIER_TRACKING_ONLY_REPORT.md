# Google Sheets Courier Tracking Only Report

## 1. Actual start HEAD
`958d5e4` — `fix: scope Google Sheets idempotency to each preview`

## 2. Actual finish HEAD
Commit created with message: `fix: exclude logistics numbers from Google Sheets tracking` (see git log after commit).

## 3. LP entry into old payload (real field)
CODE AND TESTS REVIEWED — VERIFIED.

LP logistics numbers entered product-data Tracking from:

1. `product_source_logistics.logistics_number_raw` / `logistics_number_normalized`
2. `order_identifiers` rows with `type = 'logistics_order_no'`

These were merged into the same Tracking list used for Excel / Sheets row projection.

## 4. Courier waybill entry (real field)
Courier waybills entered from:

1. `product_source_logistics.waybill_raw` / `waybill_normalized`
2. `order_identifiers` rows with `type = 'tracking_no'`

## 5. Why both appeared before
`productTrackings()` / `orderIdentifierTrackings()` in `lib/order-product-excel.ts` intentionally collected **both** waybill and logistics identifiers into one Tracking array for product-data rows. Google Sheets reused that serializer, so LP values became separate 包裹 Tracking rows (often tracking-only rows with empty product cells).

## 6. New courier-only projection
- New module: `lib/product-data/google-sheets-tracking.ts`
  - `isKnownLogisticsNumber`
  - `isCourierTrackingNumber`
  - `projectCourierTrackingNumbersForGoogleSheets`
- `ProductDataTrackingMode = 'all' | 'google_sheets_courier_only'`
- Default Excel path remains `'all'`
- Google Sheets preview + execute call `buildProductDataOrders(..., { trackingMode: 'google_sheets_courier_only' })`

## 7. Metadata-first rule
- `kind === 'logistics'` → exclude
- `kind === 'waybill'` → include
- `kind` missing/unknown → LP pattern fallback only

## 8. LP fallback safety filter
Normalize with trim + uppercase; match `/^LP[0-9A-Z]+$/`. Covers `LP…`, `lp…`, leading/trailing spaces. Projection-only; DB facts unchanged.

## 9. Only-LP orders
Product rows still upload. Tracking cell is truly blank (no `LP…`, `NULL`, `N/A`, `—`). Sync is not blocked by empty Tracking.

## 10. Multiple real waybills
Existing multi-Tracking row layout preserved. Only LP entries removed. Dedupe by normalized key; first-seen order kept. No comma-merge change.

## 11. Old visible LP rows + selected update
Expected local rows no longer include LP → `payloadHash` / row set differ from visible → classification **CHANGED** (or project equivalent). Confirm replaces **only** that selected order block; LP rows disappear; courier waybills remain; other orders untouched.

## 12. Unselected orders
Selected-only write plan unchanged. Unselected orders with historical LP rows are not updated, restored, or cleaned.

## 13. `_JC_SYNC_LOG` hash
Log / payloadHash / planFingerprint use courier-only canonical rows after projection. Filtered-out LP values are not part of the visible payload hash.

## 14. Idempotency preserved (958d5e4)
`previewId` + `planFingerprint` + confirmation request identity still apply. Removing LP changes plan fingerprint / payload hashes so old COMPLETED results for LP-inclusive plans are not reused incorrectly. Same confirmation retry still writes once.

## 15. Full clear / rewrite
None. No startup/background Sheets writes. No automatic historical LP cleanup.

## 16. Product Data Excel
Default `trackingMode: 'all'` unchanged. Regression asserts Excel still includes logistics numbers when present; Sheets excludes them.

## 17–20. Test results
- **Unit:** full suite 316 passed (incl. `google-sheets-courier-tracking.test.ts`)
- **Integration:** 210 passed (incl. courier-only scenarios in `google-sheets-product-data-sync.test.ts`)
- **Playwright:** google-sheets-product-data + order-product-excel + smoke + hotsnet-upload — 19 passed
- **Regression:** covered via above suites (visible reconciliation, idempotency, Excel, Pool/Receiving/PDF/Hotsnet smokes)

## 21. lint / typecheck / build
- lint: 0 errors (pre-existing warnings only)
- typecheck: PASS
- build: PASS

## 22. git diff --check
PASS on task files.

## 23. Formal DB evidence (start = end)
| Field | Value |
|-------|-------|
| path | `C:\jc-local-system\data\jc-local.db` |
| size | `3530752` |
| mtime (UTC) | `2026-07-21T09:40:40.652Z` |
| SHA256 | `c9691187ed049d59b57f00d6cad6ce1fac0393ffe5e1dc65ceb5480959caec14` |
| migration max | `17` |
| integrity_check | `ok` |
| foreign_key_check | `0` |

**PRODUCTION DB UNCHANGED**

## 24–28. Safety
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- NO MIGRATION
- NO FORMAL EXPORT
- HOTSNET UNCHANGED (fake smoke only)
- NOT PUSHED

## 29. User UI verification steps
1. Open 产品资料 → Google Sheets sync UI at `http://localhost:3847`.
2. Select an order that has both a courier waybill and an LP logistics number.
3. Preview: expected row count must **not** include an LP-only Tracking row; Tracking list shows waybill only.
4. Confirm upload (real Sheet only if user chooses): order block should show waybill, not `LP…`.
5. Re-preview an already-synced order whose visible Sheet still has an LP row: expect “资料改变，准备更新”.
6. Confirm: only that selected block updates; LP row removed; unselected orders unchanged.
7. Optional: download Product Data Excel for same order — LP may still appear (Excel unchanged by design).

---

## Evidence statements
- CODE AND TESTS REVIEWED — VERIFIED
- PRODUCTION DB UNCHANGED
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- GOOGLE SHEETS TRACKING CONTAINS COURIER WAYBILLS ONLY
- LOGISTICS NUMBERS WITH LP PREFIX ARE EXCLUDED
- ORIGINAL TRACKING DATA REMAINS STORED
- SELECTED ORDERS ONLY
- UNSELECTED ORDERS UNCHANGED
- VISIBLE RECONCILIATION UNCHANGED
- IDEMPOTENCY UNCHANGED
- NO FULL-SHEET CLEAR
- NO FULL-SHEET REWRITE
- NO STARTUP OR BACKGROUND SHEETS WRITE
- PRODUCT DATA EXCEL UNCHANGED
- BUNDLE RULES UNCHANGED
- PDF IMPORT UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_GOOGLE_SHEETS_TRACKING_TEST
