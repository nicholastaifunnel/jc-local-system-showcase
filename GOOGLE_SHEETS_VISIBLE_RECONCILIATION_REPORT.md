# Google Sheets Visible Reconciliation Report

## 1. Actual start HEAD
`6a10745` — `fix: join wrapped model digits before quantity tails`

## 2. Actual finish HEAD
See git commit after this report is staged: message `fix: reconcile Google Sheets uploads with visible rows`.

## 3. Real root cause of historical data restoration
CODE REVIEWED — VERIFIED in `lib/google-sheets/sync-engine.ts` (pre-fix):

1. **Classification trusted `_JC_SYNC_LOG` only.** If log hash matched, status was `SKIPPED_EXISTING` even when visible `JC产品资料` no longer contained the order. This matches the user symptom “已存在跳过：22” after manual deletes.

2. **`writeFullSnapshot` did a full visible clear + rewrite from all log snapshots.** On any new/updated upload it:
   - `clearValues('JC产品资料'!A:G)`
   - rebuilt **all** rows from **every** `_JC_SYNC_LOG` order snapshot (including unselected history)
   - cleared/rewrote the sync log

   Therefore uploading one new selected order restored every previously synced order that still existed in the log — explaining deleted rows reappearing in Google Sheets version history.

## 4. Full-sheet rewrite (before)
Yes — `writeFullSnapshot` cleared and rewrote the entire visible sheet from the sync log.

## 5. Startup / background sync
No Google Sheets write path in `lib/startup.ts`. Export page `useEffect` only loads status/orders (read). Preview is read-only (does not create sheets). Sheet tab creation only on **测试连接** or **确认上传**. No pending retry queue auto-write found.

Restoration after “reopen PC later” is explained by a later user-confirmed upload that triggered full rewrite from log (not by startup sync). Browser offline edit remains a possible separate Google-side factor; this fix still addresses the confirmed JC Local System bugs above.

## 6. Preview vs write payload inconsistency (before)
Preview counts reflected log-only classification (e.g. skip 22). Execute then rewrote the **entire** historical sheet from log — so write payload was far larger than “new 1 order” implied by the UI.

## 7. `_JC_SYNC_LOG` old semantics
Treated as proof that an order “already exists” on the visible sheet. Combined with full snapshot rewrite, it also acted as a restore source for all historical orders.

## 8. `_JC_SYNC_LOG` new semantics
Audit / identity / hash / last sync metadata only. Used to:
- detect log repair when visible is exact but log missing/stale
- preserve `date_sequence` / timestamps
- never alone decide visible presence

Pending/failed log writes are not treated as visible existence.

## 9. Visible sheet as presence source of truth
`JC产品资料` order blocks are parsed and compared to local expected canonical rows for each **selected** order.

## 10. Order block recognition
Implemented in `lib/google-sheets/visible-reconciliation.ts`:
- Non-empty 订单单号 starts a block
- Following rows with empty 订单单号 but product/tracking facts continue the block
- Fully blank rows are date separators (not part of an order)
- Next non-empty 订单单号 ends the previous block

## 11. Classification
| Status | Meaning |
|--------|---------|
| `NEW_ORDER` | No visible block, no log |
| `EXACT_VISIBLE_MATCH` | Visible matches local; log OK → skip |
| `MISSING_VISIBLE_ORDER` | Log may exist; visible absent → reupload if selected |
| `VISIBLE_ORDER_CHANGED` | Same block, content differs |
| `VISIBLE_ORDER_PARTIAL` | Product row count differs |
| `VISIBLE_DUPLICATE_AMBIGUOUS` | Multiple blocks for same 订单单号 → no auto write |
| `LOG_MISSING_BUT_VISIBLE` | Visible exact; repair log only |

## 12. Selected-only write protection
`executeGoogleSheetsSync` builds `visibleWrites` only from selected `orderIds`. Unselected deleted orders are never inserted.

## 13. Why unselected deleted orders are not restored
Mutations start from the **current visible grid**, not from the full sync log. Only selected insert/replace operations are applied.

## 14. Why startup does not write
No sync on boot; preview/status/query are read-only; managed-tab creation requires explicit test-connection or confirm upload.

## 15. Date grouping
Incremental insert into existing date group (append within group) or insert a new date group at the correct ascending position with a single blank separator between different dates.

## 16. Why full rewrite is unnecessary
Visible grid is read, mutated for selected orders only, and written back. Trailing leftover rows (if any) are cleared with a **bounded** range, never `'JC产品资料'!A:G` full clear for normal upload.

## 17. Visible success, log failure
Write order: visible → verify selected orders → then log. If verify fails → `WRITE_UNVERIFIED`, log not updated. Next run sees visible exact + missing/stale log → log repair only.

## 18. Log present, visible absent
Selected → `MISSING_VISIBLE_REUPLOAD` → insert that order only → update log.

## 19. Log absent, visible present
`LOG_REPAIR` → no visible write → rewrite log metadata only.

## 20. Unit results
`tests/unit/google-sheets-visible-reconciliation.test.ts` — 13 passed  
Full `tests/unit` — 302 passed

## 21. Integration results
`tests/integration/google-sheets-product-data-sync.test.ts` — 19 passed (includes visible reconciliation scenarios 1–8)  
Full integration suite — 206 passed

## 22. Playwright results
`tests/e2e/google-sheets-product-data.spec.ts` — passed  
Also: order-product-excel, products-pool, receiving (smoke), hotsnet-upload (fake), smoke — passed (5 receiving cases skipped as pre-existing)

## 23. Regression
Unit + integration + targeted Playwright gates above — PASS

## 24. lint / typecheck / build
- lint: PASS
- typecheck: PASS
- build: PASS

## 25. git diff --check
PASS (no whitespace errors on task files; unrelated dirty files untouched)

## 26. Formal DB evidence
| | Start | End |
|--|-------|-----|
| size | 3530752 | 3530752 |
| mtime (UTC) | 2026-07-21T09:40:40.652Z | 2026-07-21T09:40:40.652Z |
| SHA256 | c9691187ed049d59b57f00d6cad6ce1fac0393ffe5e1dc65ceb5480959caec14 | c9691187ed049d59b57f00d6cad6ce1fac0393ffe5e1dc65ceb5480959caec14 |
| migration max | 17 | 17 |
| integrity_check | ok | ok |
| foreign_key_check | 0 | 0 |

## 27. Real Google Sheets writes
None. All tests used `FakeGoogleSheetsAdapter` / `GOOGLE_SHEETS_FAKE=1`.

## 28. Migration
None.

## 29. Formal Export
None.

## 30. Hotsnet
Only fake Playwright smoke; no real Hotsnet access.

## 31. Push
Not pushed.

## 32. User real UI verification steps
1. Open http://localhost:3847/export?mode=product-excel (formal service already running).
2. Confirm Google connected to **JC 产品资料总表**.
3. Optionally click **测试连接** (may create tabs if missing; does not upload order rows).
4. Pick a date whose orders were previously synced, then deleted manually from `JC产品资料`.
5. Select those orders → **上传到 Google Sheets**.
6. Preview must show **目标表缺失，准备补回** (not 已存在跳过).
7. Confirm upload → only selected orders restored; other deleted orders stay deleted.
8. Select one new order only → upload → historical deleted orders must not reappear.
9. Exact existing selected order → 已存在跳过; write should not duplicate.
10. If visible OK but log broken → 同步记录待修复 / 同步记录已修复.

### Evidence grade
**CODE AND TESTS REVIEWED — VERIFIED**

- PRODUCTION DB UNCHANGED
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- VISIBLE SHEET IS THE CURRENT PRESENCE SOURCE OF TRUTH
- SYNC LOG IS AUDIT AND RECONCILIATION METADATA ONLY
- SELECTED ORDERS ONLY
- UNSELECTED DELETED ORDERS ARE NOT RESTORED
- NO STARTUP OR BACKGROUND SHEETS WRITE
- NO FULL-SHEET CLEAR
- NO FULL-SHEET REWRITE
- PRODUCT DATA A:G RULES UNCHANGED
- PDF IMPORT UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_GOOGLE_SHEETS_RECONCILIATION_TEST
