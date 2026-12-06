# Receiving Scroll Restoration Fix Report

## 1. Starting HEAD

- `f9f0795d9c4eece956593561a0107997c1d8eae7`
- `docs: record receiving visibility validation`

Migration 015 was already present in the formal database at schema version 15. This task did not execute, revert, or modify any migration.

## 2. Root-cause classification

- `A. RESTORE_BEFORE_ROWS_RENDERED`
- `D. SCROLL_TOP_CLAMPED_BEFORE_PAGE_HEIGHT`
- `H. RESTORE_STATE_CLEARED_TOO_EARLY`
- Consequence: `B. RESTORE_EFFECT_NOT_RETRIGGERED_AFTER_LOAD`

The Receiving page initialized `loading` to `false` and `items` to an empty array, but passed `loaded: !loading` into `useListContextRestoration`. On a hard refresh, the hook could therefore schedule restoration before the Receiving load effect had made the page busy. If that frame ran first, there were zero rows and the maximum scroll height was zero. The shared hook treated that zero-position fallback as completed, set `restoredTokenRef`, and cleared the pending snapshot. When the 210 rows later rendered, that context was already marked restored and could not retry.

This was a scheduling race: it did not fail on every refresh. The prior formal acceptance captured the failing ordering (`scrollTop=1800`, anchor `receiving:531`, then `scrollY=0` after all 210 rows loaded). A diagnostic refresh also captured the successful ordering, proving that timing controlled the result rather than missing data or a bad anchor.

## 3. Actual event timeline

Diagnostic browser instrumentation was temporary and was not added to production code.

| Event | Approx. time after document start | Rows | Scroll |
| --- | ---: | ---: | ---: |
| DOMContentLoaded | 18.5ms | 0 | 0 |
| Existing context read | 26.8ms | 0 | 0 |
| Shipments GET started | 31.4ms | 0 | 0 |
| Receiving GET started | 32.6ms | 0 | 0 |
| Receiving GET completed | 61.6ms | 0 | 0 |
| Context read again after data state commit | 119.0ms | 210 | 0 |
| Rows observed in DOM | 169.2ms | 210 | 0 |
| Anchor-based `scrollTo` requested | 171.1ms | 210 | target 1779.4 |
| First frame after restore | 205.5ms | 210 | 1779 |
| Second frame after restore | 231.6ms | 210 | 1779 |

The successful trace occurred because the Receiving load set the page busy before the premature frame completed. The recorded failure occurred when the initial restore frame won that race and finalized the zero-height fallback. No later `scrollTo(0)` was found after a successful restore. URL parameters and the context key remained stable across the failing refresh.

## 4. Modified files

- `app/receiving/page.tsx`
- `tests/e2e/list-context.spec.ts`
- `RECEIVING_SCROLL_RESTORATION_FIX_REPORT.md`

No Product Pool, migration, manual-hide API, Export, matching, cost, quantity, code, status, Bundle, Split, Undo, or database code was changed.

## 5. Minimal code fix

The Receiving page now tells the existing restoration hook that the list is ready only when:

- the Receiving request is no longer loading; and
- `filteredItems` contains rows that are ready to render.

The hook call was moved immediately after `filteredItems` is calculated, and its readiness expression changed from `!loading` to `!loading && filteredItems.length > 0`.

The shared anchor format, snapshot schema, anchor-first restore calculation, scroll fallback, and all user navigation handlers remain unchanged.

## 6. Why the fix cannot cause infinite scrolling

- No interval, MutationObserver, timeout loop, or new retry mechanism was added to production.
- The existing hook still performs its bounded requestAnimationFrame behavior and marks a matching context restored once.
- The change only prevents the hook from starting before Receiving rows exist.
- Once rows are loaded, restoration is still one-shot for that context.

## 7. User-initiated navigation protection

Automated tests confirmed:

- switching Shipment clears selection, scrolls to the top, and does not restore the old Shipment position;
- switching tab clears selection, scrolls to the top, and does not restore the previous tab position;
- the existing URL context remains authoritative for workflow, shipment, status, search, and quantity filter.

## 8. Four-tab results

The 210-row hard-refresh suite passed for:

- pending
- confirmed
- all
- hidden

Formal shipment 3 remained: pending 23, confirmed 187, all 210, hidden 0.

## 9. Hidden-tab result

An isolated schema-15 backup was created at:

- `C:\JC-Local-System\tmp\receiving-scroll-20260716132223\isolated.db`

Only that isolated copy was changed. Exactly 210 shipment-3 effective links were set to `is_manually_hidden=1`.

- Hidden rows before refresh: 210
- Saved scroll: 1800
- Saved anchor: `receiving:531`
- Scroll after refresh: 1779.2
- Restored anchor top: -86.625px
- Hidden rows after refresh: 210
- `visibility POST`: 0
- Manual-hidden values after acceptance: still 210
- Integrity check: ok

## 10. Selection and modal clearing

The hard-refresh E2E test opened the hide confirmation without confirming it. After refresh:

- checked rows: 0
- sticky bulk bar: absent
- hide modal: absent
- no draft, cost edit, code edit, or mutation state was restored

## 11. 1366 x 768 layout

- No horizontal overflow in mocked 210-row scenarios.
- No horizontal overflow in the isolated hidden 210-row scenario.
- No horizontal overflow in the formal 210-row scenario.
- Sticky bar remained fixed when a row was selected.

## 12. Manual-hide regression

- Existing manual-hide integration suite remained green as part of 118 integration tests.
- Hidden-tab 210-row isolated acceptance passed without changing hidden flags during browser reads.
- Confirmed selection still disables `合并为配套`.
- `隐藏所选` still opens the correct confirmation modal.
- The modal was cancelled; no formal hide or unhide occurred.
- Browser network logs contained GET requests only.

`MANUAL_HIDE REGRESSION PASS`

## 13. OPTION B regression

- Isolated Preview with all 210 effective shipment-3 rows manually hidden returned 0 eligible items.
- Formal Preview remained 187 eligible items.
- Formal Product 579 remained A5937, quantity 20, RM1.72.
- Formal Product 580 remained A5938, quantity 20, RM1.72.
- No Formal Export was executed.

## 14. Unit, integration, build, and verify

- Targeted ESLint: PASS
- `npm run lint`: PASS with 0 errors; 2,307 existing warnings from untracked Playwright trace resources and existing files
- `npm run typecheck`: PASS
- `npm run test`: 31 files, 216 tests PASS
- `npm run test:integration`: 24 files, 118 tests PASS
- `npm run build`: PASS; existing Turbopack NFT trace warning only
- `npm run verify`: PASS
- `git diff --check`: PASS

## 15. Isolated Playwright result

- `tests/e2e/list-context.spec.ts`: 9/9 PASS
- 210-row pending/confirmed/all/hidden refresh restoration: PASS
- Search and quantity-filter refresh restoration: PASS
- Explicit Shipment and tab switch protection: PASS
- Selection/modal/sticky clearing: PASS
- Real isolated hidden database acceptance on port 3851: PASS
- Isolated screenshot: `output/playwright/receiving-scroll-isolated/.playwright-cli/page-2026-07-16T13-23-56-848Z.png`

## 16. Formal read-only acceptance

The current production build was restarted on `localhost:3847` with the formal database path `C:\JC-Local-System\data\jc-local.db`.

- Saved scroll: 1800
- Saved anchor: `receiving:531`
- Scroll after hard refresh: 1779.2
- Restored anchor top: -86.625px
- Rows after refresh: 210
- Selection after refresh: 0
- Sticky bar after refresh: absent
- Modal after refresh: absent
- Four tab counts: 23 / 187 / 210 / 0
- Browser console errors/warnings: 0 / 0
- Browser network methods: GET only
- Formal screenshot: `output/playwright/receiving-scroll-formal/.playwright-cli/page-2026-07-16T13-25-59-468Z.png`

`RECEIVING_SCROLL_RESTORATION PASS`

## 17. Formal database protection

The formal database was identical at task start and task end:

- SHA-256: `eb9b8116c874d867aefa89ea30726e0a22fd208cde1f4d7e382ef2777c0128ff`
- Length: 2,306,048 bytes
- mtime UTC: `2026-07-16T13:00:58.216Z`
- Migration version: 15
- Integrity check: ok
- orders: 332
- products: 1,052
- shipments: 6
- shipment_product_links: 923
- receiving_records: 923
- product_transformations: 25
- export_runs: 8
- export_items: 339
- lightweight_audit_logs: 3
- nonzero `is_manually_hidden`: 0
- NULL `is_manually_hidden`: 0

No formal Receiving PATCH, visibility POST, Formal Export, matching, Repair, or database mutation occurred.

`FORMAL_DATABASE UNCHANGED PASS`

## 18. Commit hash

The final commit hash is recorded in the task's final response. A commit cannot contain its own resulting hash without changing that hash; this report is included in that commit.

## 19. Push status

- No push was performed.

## Final determination

- `RECEIVING_SCROLL_RESTORATION PASS`
- `MANUAL_HIDE REGRESSION PASS`
- `FORMAL_DATABASE UNCHANGED PASS`
- `FORMAL_MANUAL_HIDE_MIGRATION_PASS`
