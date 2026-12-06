# Receiving Bundle Component Visibility Report

## Root cause

Shipment-scoped bundle creation deducted `products.current_quantity`, while receiving and Export read shipment-level `receiving_records`. For partial bundles, the receiving rows therefore retained their original quantities. For full bundles, hiding depended on the global product remainder, which could incorrectly leave a current-shipment component active.

## Call paths and fix

- Product-pool bundles use `/api/products/bundle` and retain global product-transformation behaviour.
- Receiving bundles use `/api/receiving/transform` with `shipment_scoped_transformation`.
- A receiving bundle now validates and consumes the active `receiving_records.default_quantity` and `received_quantity` in the selected shipment only. It always creates a bundle-parent shipment link and receiving record, including when automatic tracking matching has no hit.
- A component with zero current-shipment remainder is hidden from receiving. A component with a positive remainder remains visible with its reduced quantity. The original product and its history remain active and unchanged for other shipments.
- Export already accepts only active, non-hidden confirmed receiving rows. Fully consumed components are now hidden at the shipment-record source, so they cannot be exported alongside the bundle parent.

## Safety and reversal

- Backend validation blocks receiving bundles when any component has a code, is confirmed, or has an adjusted received quantity.
- Existing request-id deduplication remains transactional, preventing duplicate parents, deductions, and receiving rows.
- Cancelling an unprocessed shipment-scoped bundle restores the captured component receiving quantities, removes the parent receiving artifacts, and makes components visible again.

## Tests and verification

- Added `tests/integration/receiving-bundle-component-visibility.test.ts` for full consumption, partial remainder, code/confirmation/quantity protection, idempotency, cross-shipment isolation, Export exclusion, and cancellation restoration.
- `npm run lint` passed with 8 pre-existing warnings and no errors.
- `npm run typecheck` passed.
- `npm run test` passed: 205 tests.
- `npm run test:integration` passed: 104 tests.
- `npm run build` passed (with existing Turbopack tracing warnings).
- `npm run verify` passed.
- `git diff --check` passed.
- No full E2E suite was run; only the directly related integration suite was run.

## Files changed

- `lib/product-transformation.ts`
- `app/api/receiving/transform/route.ts`
- `app/receiving/page.tsx`
- `tests/integration/receiving-bundle-component-visibility.test.ts`
- `RECEIVING_BUNDLE_COMPONENT_VISIBILITY_REPORT.md`

## Data and delivery

No production data was modified. No push was performed.

Commit hash: recorded in the final handoff after this report is committed.
