# Restock Image Preview Fix Report

## Scope and starting point

- Starting HEAD: `69cbdfe80b0fca42964560ec71b281f718432270` (`style: align restock layout with receiving`).
- Scope: a presentation-only image preview for `/restock`.
- No Restock API, Receiving business rule, database schema, migration, list grid, row height, selection rule, refund, cancellation, transfer, export, matching, Bundle, Split, or Undo code was changed.

## Existing Receiving implementation audited

`app/receiving/page.tsx` already holds the selected image URL in local `preview` state and renders the shared `components/ImageModal.tsx`. Receiving passes `onPreview={setPreview}` to `components/ProductImageCell.tsx`.

`ImageModal` is presentation-only: fixed viewport overlay, dark backdrop, centred proportional image (`max-h-[85vh]`, `max-w-full`), close button, backdrop close, and Escape close. It has no API or business dependency. No gallery or multiple-image behaviour exists in Receiving, so Restock keeps the same single current image behaviour.

## Implementation

- `app/restock/page.tsx`
  - Reuses `ImageModal`; no second lightbox was created.
  - Stores only `{ linkId, src, alt }` in local client state.
  - The existing 96px `ProductImageCell` receives `onPreview` and an item-specific accessible label.
  - Preview state is cleared on status-tab change and when filtering removes the selected row. A hard refresh starts with no local preview state.
- `components/ProductImageCell.tsx`
  - Adds an optional `previewLabel`.
  - Non-draggable preview cells show a zoom cursor, retain a visible keyboard focus ring, and expose a semantic button label.
  - A failed thumbnail clears the displayed source and returns to the existing `缺图` fallback, so there is no broken-image modal.
- `components/ImageModal.tsx`
  - Keeps the Receiving layout and close semantics unchanged.
  - Adds an accessible dialog label, close-button label, and stable test IDs only.
- `tests/e2e/restock-workflow.spec.ts`
  - Adds two isolated valid image fixtures and direct preview coverage.

## Behaviour verification

- Image click opens the correct first or second image; keyboard Enter opens it; close button, backdrop, and Escape close it.
- Click does not select or clear a row checkbox; an existing selection and the fixed action bar remain unchanged while the preview is open.
- Search displays the matching image and closes a preview whose row leaves the filtered list.
- The test fixture verifies pending, refunded, and cancelled-refund-to-pending flows. Status change clears preview state. The modal intentionally blocks pointer click-through to the page behind it; the status handler is directly exercised for this state-transition assertion.
- At 1366×768, the unchanged thumbnail is 96px, document width does not exceed the viewport, the image remains proportional and within the viewport, and the close button is visible above the sticky action bar.
- The existing Receiving image preview was exercised in both the isolated E2E flow and the isolated production-build manual check.
- Preview uses the existing `imageUrl` unchanged. E2E records no new image request after the already-rendered thumbnail and no POST/PATCH/DELETE during preview interactions. The manual isolated browser session recorded GET requests only and no console errors.

## Validation

| Gate | Result |
| --- | --- |
| `npm run lint` | PASS — 0 errors; 2,307 pre-existing warnings from `.playwright-cli` traces and unrelated files |
| `npm run typecheck` | PASS |
| `npm run test` | PASS — 32 files, 221 tests |
| `npm run test:integration` | PASS — 25 files, 131 tests |
| `npm run build` | PASS — existing Turbopack tracing warnings only |
| `npm run verify` | PASS |
| `npx playwright test tests/e2e/restock-workflow.spec.ts --project=chromium --reporter=list` | PASS — 1/1 (4.8s) |
| `git diff --check` | PASS |

## Isolated production-build visual check

- Service: `http://127.0.0.1:3851`, started with `npx next start -p 3851`.
- Resolved database path: `C:\jc-local-system\tmp\restock-image-preview-isolated-20260716165303\jc-local.db`; explicitly not `C:\jc-local-system\data\jc-local.db`.
- Database created through the SQLite backup API; `integrity_check = ok`.
- Copy contains 10 pending Restock rows and 864 active image files for read-only visual inspection.
- `/restock?status=pending`: all 10 real product thumbnails were semantic labelled buttons; first and second images opened correctly; the preview image was 652.8 × 652.8px in a 1366 × 768 viewport; no horizontal overflow; close button and Escape worked; no checkbox was selected by the image click.
- `/restock?status=refunded`: correctly showed no rows because the formal-data snapshot has zero refunded items; the isolated E2E fixture covers the refunded-preview case.
- `/receiving`: 13 current image buttons rendered; image preview opened and closed with Escape; console errors: 0.
- Browser network audit: GET only; no business mutation request, matching, repair, formal export, or image-swap request was made.

## Formal database protection

The formal database was read only throughout this task.

| Evidence | Start | End |
| --- | --- | --- |
| SHA-256 | `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089` | `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089` |
| mtime (UTC) | `2026-07-16T15:45:30.253Z` | `2026-07-16T15:45:30.253Z` |
| Length | `2,326,528` bytes | `2,326,528` bytes |
| Migration version | `16` | `16` |
| Integrity | `ok` | `ok` |
| Restock pending / refunded / transferred | `10 / 0 / 0` | `10 / 0 / 0` |
| orders / products / receiving_records | `332 / 1,052 / 923` | `332 / 1,052 / 923` |
| product_transformations / shipment_product_links | `25 / 923` | `25 / 923` |
| export_runs / export_items | `8 / 339` | `8 / 339` |
| export_runs hash | `eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282` | unchanged |
| export_items hash | `ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc` | unchanged |
| export snapshot hash | `4bc3bbe1e274f216ed141a8cd57494a56e558e9699413ebbd29f678af672dc69` | unchanged |

No formal DB, WAL, SHM, backup, screenshot, trace, or output artifact is staged.

## Commit and delivery

- Commit message: `fix: add restock image preview`.
- Commit hash is self-referential for this tracked report; the final created hash is recorded in the delivery handoff rather than amending the report solely to embed it.
- No push was performed.

## Final result

- `RESTOCK IMAGE PREVIEW PASS`
- `RESTOCK BUSINESS RULES UNCHANGED PASS`
- `RECEIVING IMAGE PREVIEW REGRESSION PASS`
- `FORMAL DATABASE UNCHANGED PASS`
