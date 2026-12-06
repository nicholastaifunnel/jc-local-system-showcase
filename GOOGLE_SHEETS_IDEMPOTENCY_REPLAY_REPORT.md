# Google Sheets Idempotency Replay Report

## 1. Actual start HEAD
`968e095` — `fix: reconcile Google Sheets uploads with visible rows`

## 2. Actual finish HEAD
Commit created with message: `fix: scope Google Sheets idempotency to each preview` (see git log after commit).

## 3. Root cause of preview vs result mismatch
CODE REVIEWED — VERIFIED.

`buildSyncRequestKey()` in `lib/google-sheets/request-store.ts` hashed only:
- `spreadsheetId`
- sorted `orderIds`
- local DB `payloadHashes`
- `updateOrderIds`

It did **not** include visible Sheet state or the reconciliation action plan.

Therefore after the user deleted visible rows and re-previewed (MISSING 23), confirm still produced the **same** request key as the earlier NEW 1 / EXACT 22 run, hit `COMPLETED` in `sync-requests.json`, and returned:

`已恢复相同请求的原结果（未再次写入）`

with the old counts — without executing the new write plan.

Visible reconciliation itself was correct (preview counts were right).

## 4. How the old request ID was reused
Server-side file cache key from order IDs + local payload hashes only. Same selected orders + unchanged local product payloads → identical key across previews.

## 5. Old cache key fields
`sha256({ spreadsheetId, orderIds, payloadHashes, updateOrderIds })`

## 6. Why the new plan hit the old result
New plan changed classifications (MISSING vs EXACT/NEW) and visible snapshot, but those fields were absent from the key, so lookup returned the prior COMPLETED record.

## 7. New preview identity
`previewId` = UUID created on each successful `previewGoogleSheetsSync`, stored in `sync-previews.json` with TTL 1 hour.

## 8. New plan fingerprint
`planFingerprint` = sha256 of:
- plan version
- spreadsheetId / visible sheet / orderDate / selected orderIds
- `visibleSnapshotHash` (canonical hash of JC产品资料 A:G)
- per-order `reconcileStatus` + `payloadHash` + `estimatedRows`

## 9. Confirmation idempotency key
`sha256({ previewId, confirmationRequestId, planFingerprint, updateOrderIds })`

Frontend generates `confirmationRequestId` once per preview on first confirm; retries reuse it. New preview clears it.

## 10. Double-click / same confirmation
Same `previewId` + `confirmationRequestId` + `planFingerprint` → return cached COMPLETED result; no second write.

## 11. Network retry
Same three identities → REUSED original result; fake adapter write count unchanged.

## 12. New preview ensures new request
New preview always creates a new `previewId` and new `planFingerprint` when visible state/classifications differ (or even when identical content — new UUID). Confirm cannot reuse another preview’s confirmation id usefully for a different plan.

## 13. Sheet state change
Visible snapshot hash is part of the plan fingerprint and is re-checked at execute time. Stale preview against a changed sheet → `可见资料已变化，请重新预览`.

## 14. Preview vs write plan consistency
Execute re-classifies live sheet and requires each selected order’s `reconcileStatus` + `payloadHash` to match the stored preview plan before writing.

## 15. Reconciliation (968e095) preserved
Visible sheet remains presence source of truth; selected-only writes; no full clear/rewrite of visible sheet for normal upload.

## 16–17. Selected-only / no restore of unselected deletes
Unchanged.

## 18–21. Unit / Integration / Playwright / Regression
- Unit: google-sheets-idempotency + visible-reconciliation + full unit suite PASS
- Integration: google-sheets-product-data-sync (incl. idempotency scenario) + full integration PASS
- Playwright: google-sheets-product-data + Excel/Pool/Hotsnet/smoke PASS
- lint / typecheck / build PASS

## 22–23. git diff --check / formal DB
Task files clean. Formal DB unchanged (size/mtime/SHA256/migration 17/integrity ok/fk 0).

## 24–29. Safety
No real Google Sheets write · No Migration · No Formal Export · No real Hotsnet · Not pushed

## 30. User UI verification
1. Preview missing 23 → confirm must restore 23 (not old NEW 1 / SKIP 22).
2. Immediately retry same confirm → “已恢复相同请求的原结果”, no extra write.
3. Close modal, delete visible again, new preview → new execution, not old result.

### Evidence grade
**CODE AND TESTS REVIEWED — VERIFIED**

- PRODUCTION DB UNCHANGED
- NO REAL GOOGLE SHEETS WRITE EXECUTED
- IDEMPOTENCY REMAINS ENABLED
- SAME CONFIRMATION RETRY WRITES ONCE
- NEW PREVIEW CREATES A NEW REQUEST SCOPE
- NEW PLAN CANNOT RETURN AN OLD RESULT
- PREVIEW AND EXECUTION PLAN MATCH
- VISIBLE RECONCILIATION UNCHANGED
- SELECTED ORDERS ONLY
- UNSELECTED DELETED ORDERS ARE NOT RESTORED
- NO FULL-SHEET CLEAR
- NO FULL-SHEET REWRITE
- NO STARTUP OR BACKGROUND SHEETS WRITE
- PRODUCT DATA A:G UNCHANGED
- PDF IMPORT UNCHANGED
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- NO MIGRATION
- NOT PUSHED
- READY_FOR_USER_GOOGLE_SHEETS_IDEMPOTENCY_TEST
