# Next Receiving Code Autofill Report

## Scope and root cause

- Start HEAD: `d071c55549b4ecab1a3f94dfd52f8a2b3c54c97b` (code baseline `a7c8d85`).
- Root-cause classification: `INPUT_FOCUS_AUTOFILL_REMOVED`.
- The receiving API already returned `suggestedCode` and successful ordinary save/confirm already reloaded it. The UI only exposed that value through the per-row **填入** button; the blank code input had no focus/click binding, so users could not receive it by clicking into the field.

## Implementation

- Changed files: `app/receiving/page.tsx`, `components/ReceivingCodeInput.tsx`, and `tests/e2e/receiving.spec.ts`.
- Source of truth: `GET /api/receiving?shipmentId=…` computes `suggestedCode` through `getNextSuggestedCode(shipmentId, usedCodes, shipment.next_product_code)`. The top label and input prefill use precisely this response; no client-side incrementer was added.
- Empty active receiving inputs call the existing suggestion application path on focus. Non-empty user or saved codes are never overwritten. If no suggestion is available, the field remains editable and a light warning is shown.
- Following an ordinary save or confirm, the page reloads the receiving response and therefore refreshes the server-calculated suggestion. Failure leaves the user value untouched and re-reads only the displayed suggestion, so a concurrent duplicate can surface a fresh suggestion without replacing user input.
- At most one automatic suggestion draft is present per shipment. Focusing another empty row moves an untouched automatic value; a user-modified draft is reserved and blocks duplicate auto-fill in another row. Clearing it and leaving the field releases the reservation.
- Shipment changes clear the automatic-draft reservation. Status and search filters do not overwrite existing edits.
- Completed-row code editing remains isolated: it never receives focus autofill and does not replace the in-progress suggestion after a code-only correction. Quantity and confirmation remain locked.
- The existing server-side format, duplicate, unique-index, and transaction protections are unchanged.

## Validation

- `npm run lint`: PASS (0 errors; 8 pre-existing warnings).
- `npm run typecheck`: PASS.
- `npm run test`: PASS (30 files, 209 tests).
- `npm run test:integration`: PASS (22 files, 104 tests).
- `npm run build`: PASS (existing Turbopack tracing warning only).
- `npm run verify`: PASS.
- `git diff --check`: PASS.
- Isolated Playwright: PASS — sequential focus prefill `5551 → 5552 → 5553`, post-confirm label refresh, single-draft protection, user-edit protection, completed-code-edit isolation, and 1366px no-horizontal-overflow.

## Formal data protection

- Start SHA-256: `24E2A69965B8F061889BB663AFD643446510D18701C0A5D15CC7F457D5D7257C`.
- End SHA-256: `24E2A69965B8F061889BB663AFD643446510D18701C0A5D15CC7F457D5D7257C`.
- Start/end mtime (UTC): `2026-07-15 09:13:21`.
- Start/end counts: receiving records `899`; shipment-product links `899`; coded receiving rows `125`; confirmed receiving rows `126`.
- Formal database unchanged: PASS. No formal receiving, code modification, export, repair, rematch, bundle/split, DeepSeek action, or migration was executed.

## Final checks

- NEXT SUGGESTED CODE SOURCE: PASS
- EMPTY INPUT AUTOFILL: PASS
- POST CONFIRM SUGGESTION REFRESH: PASS
- SEQUENTIAL MULTI ITEM FLOW: PASS
- USER INPUT NOT OVERWRITTEN: PASS
- NO DUPLICATE UNSAVED SUGGESTION: PASS
- COMPLETED CODE EDIT ISOLATION: PASS
- SHIPMENT SWITCH ISOLATION: PASS
- DUPLICATE CODE PROTECTION: PASS
- INCOMPLETE RECEIVING REGRESSION: PASS
- NO HORIZONTAL OVERFLOW: PASS
- FORMAL DATABASE UNCHANGED: PASS

- Implementation commit: `bb4ea4281301827f1be1014537cad911f1b852f8` (`fix: restore next receiving code autofill`).
- Not pushed.
