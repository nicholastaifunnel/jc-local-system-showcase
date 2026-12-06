# Combined PDF and Image Repair Report

## Scope and version

- HEAD at start: `f99cbaf` (`fix: simplify nonblocking PDF diagnostics`); parser lineage includes `b74f67d`.
- Prior read-only batch result retained: 39 PDFs, PDF source / parser / DB raw products = **100 / 100 / 97**. The only repair candidate is Copy (300), source document resolved by read-only SELECT as ID 317.
- Copy (300) current identity: folder `订单 - Copy (300)`, PDF `files/pdfs/0c3c25c4135929f3_订单详情预览.pdf`, order `5122652727784006438`, stored parser version `deterministic-parser-v9`; fresh parser is deterministic-parser-v10 with 3 complete rows and quantity 111.

## Root cause

**I. MULTIPLE_ERRORS — B: UI approval path prevented writes, plus G: result feedback was insufficiently authoritative.**

1. The repairability state `pdf_and_image_repairable` was already included in the recheck and API whitelist. It was not filtered out by the old combined-status list.
2. The confirmation action always posted `allowFormalWrite: false`; the server therefore returned `formal_write_blocked`, so it could never write Copy (300). The UI then replaced its repair message with the generic recheck message, making the per-document outcome easy to miss.
3. The same executable-status list was duplicated in recheck and repair callers. The repair engine also had no explicit final guard for an unexpected non-executable status, risking a future no-progress execution.
4. `f99cbaf` is not the source of a `missingRelations.length === 0` no-op: missing products are still inserted independently. Nonblocking diagnostics are not used to clear product/image repair requirements.

The local Next development server listening on 3847 was started at 2026-07-14 23:14:17, before this change. It must be restarted (or its current bundle otherwise refreshed) before manually testing this change in the browser. No restart was performed because the running service uses the formal database and this task forbids formal repair.

## Fixed call chain

`Import page confirmation` → selected executable documents → `POST /api/import/repair` → server recheck → shared `isExecutableRepairStatus` → per-document repair transaction → product persistence → image reconciliation → post-write server recheck → per-document result → client refresh and retained per-document feedback.

- The confirmation dialog is now the explicit approval and sends `allowFormalWrite: true`.
- `isExecutableRepairStatus` is shared by preview, UI eligibility decoration, API dispatch, and the write engine. Only `pdf_reparse_repairable`, `image_repairable`, and `pdf_and_image_repairable` can write.
- `not_needed`, parser failures, manual review, ambiguity, conflicts, and all unknown statuses return an explicit non-write outcome.
- The API now returns, per document: `sourceDocumentId`, folder, previous/final status, products/images added, skipped reason, and error. A write is reported verified only after a fresh server-side recheck returns `not_needed`.
- The UI displays repaired / skipped / failed details per folder after refreshing server state; it does not retain a generic success message.

## Isolated repair proof

The integration fixture models the same required shape: existing source document and order, zero products and zero images, deterministic parser output with four complete products, and four exact numeric source images.

- Preview: `pdf_and_image_repairable`, missing products 4, safe images 4.
- First repair: `productsAdded=4`, `imagesAdded=4`, DB totals 4 products / 4 images.
- Post-repair recheck: `not_needed`.
- Second repair: `no_progress`, added 0/0; no duplicates.
- Existing tests also cover numeric mapping without shifts, ambiguous images blocking, image-insert rollback cleanup, parser-fix blocking, and the recheck read-only path.

This proves the required 0/0 → 3/3 class of repair in isolation without running formal Copy (300) repair. No shipment, receiving, bundle/split, export, or DeepSeek path is invoked. Copy (321) and Copy (325) were not selected or written.

## Schema and data protection

- Formal migration state was read only: migrations 001 through 014 are present; no missing schema dependency was found.
- Formal DB before and after: SHA-256 `57B44DD45E28809649DCF26A9E3086EAED93BEEB265A323DB3BAC1DACF79A52D`; mtime `2026-07-14T14:40:52.409Z`; products 982; product_images 879; source_documents 326; Copy (300) active products/images 0/0.
- No formal repair, import, migration, or write was executed.

## Files changed

- `lib/import-repair.ts`
- `app/api/import/recheck/route.ts`
- `app/api/import/repair/route.ts`
- `app/import/page.tsx`
- `tests/integration/pdf-repair-image-reconciliation.test.ts`

## Verification

- Targeted integration repair tests: 13 passed.
- Unit suite: 209 passed.
- Integration suite: 101 passed.
- Typecheck: passed.
- Build: passed.
- `npm run verify`: passed (existing lint warnings only; no lint errors).
- `git diff --check`: passed.
- No focused Playwright repair spec exists in this repository; browser interaction was intentionally not run against formal data.

## Final gates

| Gate | Result |
|---|---|
| ROOT CAUSE IDENTIFIED | PASS |
| COMBINED REPAIR STATUS EXECUTABLE | PASS |
| COPY 300 PRODUCTS 0 TO 3 ISOLATED | PASS |
| COPY 300 IMAGES 0 TO 3 ISOLATED | PASS |
| REPAIR IDEMPOTENCE | PASS |
| PER DOCUMENT RESULT | PASS |
| NO FALSE SUCCESS | PASS |
| POST REPAIR REFRESH | PASS |
| PRODUCT POOL VISIBILITY | PASS (new imported products remain active and have no shipment relation in the isolated repair path) |
| COPY 321 / 325 NO-OP | PASS (not selected or written) |
| NONBLOCKING DIAGNOSTICS REGRESSION | PASS |
| FORMAL DATABASE UNCHANGED | PASS |

Commit: `8148ad9` (`fix: execute combined PDF and image repairs`). No push. No formal Repair executed.
