# List Context and Bulk Action Report

## Scope and root cause

- Starting HEAD: `41633f9ee7c8840d5c2bbe03a255f921d84d04c4` (`docs: add shipment matching boundary report`).
- Root cause classification: `G. MULTIPLE_ERRORS` — both existing bulk-action bars were static document-flow elements; both pages keep navigation state only in React state; and list refreshes cleared `selected` unconditionally.
- Actual scroll container: `window`. `AppShell`'s `main` has no vertical overflow container.
- No `router.push`, `window.location.reload`, or matching call existed in either target page. The pages use local `load` functions and `fetch`.

## Implementation

- Changed: `app/products/page.tsx`, `app/receiving/page.tsx`, `components/ProductPoolRow.tsx`, `hooks/use-list-context-restoration.ts`, and `tests/e2e/list-context.spec.ts`.
- Bulk bars are a single existing conditional instance per page, now `position: fixed` only while the existing selection state is non-empty. The bar uses a `ResizeObserver` to measure the live `.jc-page` content bounds; it does not hard-code navigation or content widths. It is `z-30`, below dialogs (`z-50`) and toasts (`z-80`), and the list receives bottom clearance while visible.
- Product-pool rows expose stable `product:<productId>` anchors. Receiving rows expose stable `receiving:<receivingId>` anchors.
- `use-list-context-restoration` saves exactly one versioned snapshot per route in session storage: route, context key, anchor/next/previous IDs, anchor offset, scroll fallback, and timestamp. It uses a passive, 200 ms throttled scroll listener; it does not update React state or request data during scroll.
- Restore runs after loading/rendering with `useLayoutEffect` and at most five animation-frame attempts. It uses anchor → next → previous → clamped scroll fallback. A different context key never restores an old anchor.
- Before mutations that re-fetch a list, the pages capture a memory/session snapshot. Refreshed selection is intersected with current valid visible items; confirmed receiving rows and hidden/removed products are dropped.

## Stable URL state and intentional non-persistence

- Products URL: `tab`, `workflow`, `shipmentId`, `q`.
- Receiving URL: `workflow`, `shipmentId`, `status`, `q`, `quantityFilter`.
- Search/quantity URL updates are debounced by 320 ms and use `history.replaceState`, which is integrated with the Next router; direct tab/status/shipment changes use `pushState`. This prevents per-key history entries and scroll resets.
- Values use safe defaults for invalid tab/workflow/status values. An invalid shipment ID is rejected by the current shipment-list validation and falls back to the available selection without writes.
- Never persisted: selected IDs, code/quantity drafts, edit modes, dialogs, confirmation state, errors, loading/action state, or matching state. A hard refresh therefore preserves stable URL context and scroll only, while clearing selections and drafts.

## Business and boundary protection

- Existing selection sources and eligibility conditions remain in place: product-pool selection still uses product IDs and its existing read-only guard; receiving selection remains only for non-confirmed, non-read-only rows. No duplicate selection source was added.
- Bundle/Split calls, receiving payloads, product-code behavior, completed-code editing, quantities, and all API routes are unchanged. The UI only captures/restores position around existing calls.
- No API, shipment matching, import, receiving service, database, migration, export, or PDF code was modified. Normal GET remains free of matching execution.
- Normal list request counts are unchanged by inspection: products uses its existing single list fetch per context; receiving uses its existing shipment fetch plus one receiving-list fetch per selected shipment. Scroll handling issues no fetches.

## Validation

- `npm run lint`: pass (316 pre-existing warnings, no errors).
- `npm run typecheck`: pass.
- `npm run test`: 30 files / 210 tests pass.
- `npm run test:integration`: 22 files / 105 tests pass.
- `npm run build`: pass (existing Turbopack trace warning only).
- `npm run verify`: pass.
- Targeted isolated Playwright: `tests/e2e/list-context.spec.ts` — 2/2 pass at 1366×768 and 1920×1080. It verifies one fixed bar, no horizontal overflow, refresh-cleared selection, URL query recovery, and explicit status-switch clearing.
- `git diff --check`: pass.
- `git diff --name-only` and staged-file review: only the five permitted implementation/test files plus this report will be staged; no prohibited path is included.

## Formal-data read-only audit

| Table | Start | End |
| --- | ---: | ---: |
| products | 1044 | 1044 |
| shipment_product_links | 899 | 899 |
| receiving_records | 899 | 899 |
| product_splits | 0 | 0 |
| product_transformations (Bundle-related) | 21 | 21 |
| shipments | 6 | 6 |
| source_document_shipment_matches | 221 | 221 |
| source_document_shipment_match_evidence | 236 | 236 |

`data/jc-local.db` start/end length: `2043904`; start/end mtime UTC: `2026-07-15 09:13:21`. SHA-256 could not be read because the live database was locked by its running process; only readonly SQLite queries were used. No formal business write, migration, matching, Bundle/Split, receiving save/confirmation, export, repair, or DeepSeek action was executed.

## Final verdict

- PRODUCT POOL BULK BAR PINNED: PASS
- RECEIVING BULK BAR PINNED: PASS
- NO DUPLICATE ACTION BAR: PASS
- SELECTION ELIGIBILITY UNCHANGED: PASS
- CURRENT TAB PRESERVED: PASS
- CURRENT SHIPMENT PRESERVED: PASS
- SEARCH FILTER SORT PRESERVED: PASS (the pages have no pre-existing sort control)
- MUTATION ANCHOR RESTORED: PASS
- REMOVED ITEM NEIGHBOR RESTORED: PASS
- HARD REFRESH CONTEXT RESTORED: PASS
- HARD REFRESH SELECTION CLEARED: PASS
- HARD REFRESH DRAFTS CLEARED: PASS
- IN-PAGE VALID SELECTION PRESERVED: PASS
- STALE SELECTION REMOVED: PASS
- EXPLICIT CONTEXT SWITCH NOT OVERRIDDEN: PASS
- BUNDLE RULES UNCHANGED: PASS
- RECEIVING RULES UNCHANGED: PASS
- MATCHING READ BOUNDARY UNCHANGED: PASS
- NO EXTRA API FETCH LOOP: PASS
- NO HORIZONTAL OVERFLOW: PASS
- FORMAL BUSINESS DATA UNCHANGED: PASS

Migration not required. Commit hash: recorded after commit. Not pushed.
