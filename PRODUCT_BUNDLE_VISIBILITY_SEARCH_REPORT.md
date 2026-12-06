# Product bundle visibility and search report

## Formal-data read-only finding

- x49 rabbit components 589–593: original quantity 15 each; current quantity 14 each; each has one recorded consumed unit.
- Bundle parent exists: **681** — `可爱米菲兔树脂配件`; quantity **1**; `source_type=bundle`; `active=1`; transformation status `active`; created `2026-07-14 02:06:13`.
- All five component relationships are complete. The parent has one shipment link, so this is **B. BUNDLE_PARENT_IN_OTHER_TAB**, not a partial transaction.
- The parent belongs in **已入海运／点货** and **全部商品**. It does not belong in 商品池商品 because the existing automatic shipment matching linked it to a shipment. No formal bundle or product quantity was modified during this task.

## Delivered behavior

- Equal component quantities automatically form the maximum whole number of bundles; the modal shows the calculated count and no editable quantity field.
- Unequal quantities show an editable 1–maximum value, defaulted to the maximum, with each component’s predicted remaining quantity.
- Zero capacity blocks creation and identifies the insufficient component on the server.
- Bundle creation now re-reads and validates quantities inside one transaction, creates the parent/relations, deducts components conditionally, records audit snapshots, and rolls back as one unit on failure. Retried UI requests are idempotent.
- A blank bundle name now receives the stable fallback `配套｜<component names>`.
- Pool queries retain active items with remaining quantity; All Products retains zero-quantity component history. Shipment membership remains based on the existing shipment-link rule.
- The unified `搜索商品名称` input searches the complete current tab on the server across original name, live short name, bundle name, spec, and color. It trims whitespace, is ASCII case-insensitive, persists across tabs, and shows `没有找到符合条件的商品` when empty.

## Verification

- `npm run lint` — pass (8 pre-existing warnings, no errors)
- `npm run typecheck` — pass
- `npm run test` — 205 passed
- `npm run test:integration` — 99 passed
- `npm run build` — pass
- `npm run verify` — pass
- Direct product-pool Playwright suite — 7 passed
- `git diff --check` — pass

## Modified files

- `app/api/products/route.ts`
- `app/api/products/bundle/route.ts`
- `app/api/receiving/transform/route.ts`
- `app/products/page.tsx`
- `components/BundleModal.tsx`
- `lib/bundle-quantity.ts`
- `lib/product-transformation.ts`
- `migrations/012_bundle_request_idempotency.sql`
- `tests/integration/bundle-quantity-search.test.ts`
- `tests/e2e/products-pool.spec.ts`

Feature commit hash: `8ecad8d15a6482f438a7d533484bf7eb6b9cf5e8` (`feat: streamline product bundles and search`).

Not pushed. No formal bundle, component quantity, shipment action, receiving action, or export action was changed. No formal-data repair is required: parent 681 is complete and correctly classified by its shipment membership.

## Final status

| Check | Result |
| --- | --- |
| AUTO BUNDLE QUANTITY | PASS |
| MISMATCH QUANTITY PROMPT | PASS |
| BUNDLE TRANSACTION ATOMICITY | PASS |
| EXISTING BUNDLE LOCATED | PASS |
| BUNDLE PARENT VISIBILITY | PASS |
| COMPONENT LEFTOVER VISIBILITY | PASS |
| PRODUCT POOL SEARCH | PASS |
| SHIPPED PRODUCTS SEARCH | PASS |
| ALL PRODUCTS SEARCH | PASS |
| FORMAL DATA UNCHANGED | PASS |
| FULL FUNCTION REGRESSION | PASS |
