# Google Sheets Order Block Date Group Report

## 1. Actual start HEAD
`b5e8617` — `fix: exclude logistics numbers from Google Sheets tracking`

## 2. Actual finish HEAD
Commit created with message: `fix: preserve order date groups during Sheets updates` (see git log after commit).

## 3. Current real Sheet — read-only findings (user-confirmed; no live OAuth audit executed)
CODE REVIEWED against user-reported visible layout. No production Sheet read/write was performed in this task.

Observed from user report (JC产品资料):
- Explicit date headers only at rows: 2 (2026-07-13), 5 (2026-07-14), 10 (2026-07-15), 13 (2026-07-16), 18 (2026-07-17), 28 (2026-07-18) → **6 visible date groups**.
- After row 28, many orders have blank column A and incorrectly sit under the 2026-07-18 group (including orders previously known as 2026-07-16).
- Suspected wrong-group membership: multiple historical 7/16 (and likely other) orders after the 7/18 header.
- Duplicate order blocks reported:
  - `5124192195166024802` (≥2 blocks)
  - `5124188592588015620` (≥2 blocks)

## 4. Root cause — wrong date group
1. `parseVisibleOrderBlocks` did **not** inherit the current date group for blank A cells, so same-day orders after the first had `orderDate === ''`.
2. `classifyVisibleOrder` **forced** `reconstructed.orderDate = local.orderDate`, hiding wrong physical placement from CHANGED detection.
3. `applyVisibleMutations` replace kept the block at its physical index. Orphans under the last date header stayed there after LP/courier updates.
4. Same-date in-place replace that briefly removed the date-header order could make `findDateGroupBounds` miss the group and **append** into a new/last group.

## 5. Root cause — duplicate orders
- Append-after-failed-group-lookup (above) could leave the old block and add another.
- Pre-existing duplicates remain **VISIBLE_DUPLICATE_AMBIGUOUS** and are never auto-written (no third copy).

## 6. Where orderDate was lost
At visible parse time: blank A → empty `orderDate`, not inherited. Classification then overwrote reconstruction with the local date, so plan/mutation never saw the wrong inherited group.

## 7. Visible date inheritance fix
`parseVisibleOrderBlocks` now tracks `currentDateGroup`:
- Non-empty A updates the group.
- Blank A inherits the group.
- Fully blank separator rows clear the group (next group must start with explicit A).

## 8. Selected plan orderDate metadata
Each `ProductDataOrder` still carries its own DB `orderDate`. Mutations use that canonical date. Multi-order replaces no longer share a single display date from batch row 1.

## 9. Block replacement fix
Replace always **deletes** the old unique block first.
- Same inherited date → in-place reinsert at the same start row (preserves relative order; correct `showDate`).
- Different inherited vs canonical date → stamp sibling date header if needed, then insert into the correct date group.
- Never append-only while leaving the old block.

## 10. Mutation order
Replaces are sorted by **descending** visible `startRow` before inserts; each write re-parses the grid.

## 11. Duplicate ambiguous protection
Unchanged: `matches.length > 1` → `VISIBLE_DUPLICATE_AMBIGUOUS`; replace throws; execute skips write for that order.

## 12. Read-after-write verification
`verifyVisibleOrders` now checks:
- layout via `validateVisibleDateGrouping` (ascending dates, one blank between dates, no blank within date)
- each selected order exactly once
- inherited block date === canonical `orderDate`
- no LP logistics numbers in Tracking
- payload exact match
- unselected order hashes + dates unchanged vs pre-write snapshot  
Failure → `WRITE_UNVERIFIED`, sync log not marked success.

## 13. Courier-only Tracking
Unchanged (`trackingMode: 'google_sheets_courier_only'`). LP still excluded; Excel still `all`.

## 14–16. Reconciliation / idempotency / selected-only
Preserved (968e095 / 958d5e4). No full clear/rewrite. No startup Sheets writes.

## 17. Full clear / rewrite
None.

## 18–21. Tests
- Unit: 331 passed (incl. new `google-sheets-order-block-date-group.test.ts`)
- Integration: 214 passed (incl. date-group scenarios)
- Playwright: 20 passed (incl. multi-date LP update e2e)
- Regression: covered by above + Excel/Pool/Receiving/Hotsnet smokes

## 22. lint / typecheck / build
PASS (lint 0 errors; typecheck ok; build ok)

## 23. git diff --check
PASS on task files

## 24. Formal DB (start = end)
| Field | Value |
|-------|-------|
| size | `3530752` |
| mtime (UTC) | `2026-07-21T09:40:40.652Z` |
| SHA256 | `c9691187ed049d59b57f00d6cad6ce1fac0393ffe5e1dc65ceb5480959caec14` |
| migration | `17` |
| integrity_check | `ok` |
| foreign_key_check | `0` |

## 25–29. Safety
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- NO MIGRATION
- NO FORMAL EXPORT
- HOTSNET UNCHANGED (fake smoke only)
- NOT PUSHED

## 30. Suggested minimal real Sheet repair (DO NOT auto-run)
1. **Duplicates:** Manually delete extra blocks for ambiguous order numbers until one remains; then Preview that order (should become EXACT or CHANGED, not AMBIGUOUS).
2. **Wrong date group / blank-A orphans under 7/18:** For each affected date, select those orders in the UI for their **true** order date, Preview (expect 资料改变 if inherited date ≠ canonical), Confirm update — code now relocates into the correct date group and removes LP if still present.
3. Work **selected-only**, one date at a time; do not clear A:G; do not full rewrite.
4. After repairs, spot-check: one blank row between dates; same-day orders contiguous; each order number once.

---

## Evidence statements
- CODE AND TESTS REVIEWED — VERIFIED
- PRODUCTION DB UNCHANGED
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- ORDER DATE GROUPS ARE PRESERVED
- UPDATED ORDERS REPLACE EXISTING BLOCKS
- DUPLICATE ORDERS ARE NOT APPENDED
- COURIER-ONLY TRACKING RULE UNCHANGED
- LP LOGISTICS NUMBERS REMAIN EXCLUDED
- VISIBLE RECONCILIATION UNCHANGED
- IDEMPOTENCY UNCHANGED
- SELECTED ORDERS ONLY
- UNSELECTED ORDERS UNCHANGED
- NO FULL-SHEET CLEAR
- NO FULL-SHEET REWRITE
- NO STARTUP OR BACKGROUND WRITE
- PRODUCT DATA EXCEL UNCHANGED
- PDF IMPORT UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_GOOGLE_SHEETS_FORMAT_REPAIR
