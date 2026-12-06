# Product Pool Scroll Restoration Validation Report

**Date:** 2026-07-17  
**Start HEAD:** `2fd8ce31b681c3dc4ccc2de1ade9f9450635f984` — `docs: record optional selling price export validation`  
**Branch:** `master`

---

## Inventory (Source of Truth)

| Item | Finding |
|------|---------|
| Product Pool entry | `app/products/page.tsx` |
| Scroll container | **`window`** (`window.scrollY` / `window.scrollTo`) — same as Receiving |
| Row identity | `data-list-anchor={`product:${product.id}`}` on `ProductPoolRow` |
| Quantity editor | `components/QuantityEditModal.tsx` → `PATCH /api/products/{id}/quantity` |
| Existing restoration | `hooks/use-list-context-restoration.ts` (shared with Receiving/Restock) |
| Receiving precedent | `app/receiving/page.tsx` + `tests/e2e/list-context.spec.ts` |

### Direct jump-to-top cause

1. Quantity save success called `onQuantityChanged={() => { captureListContext(); load(); }}`.
2. `load()` set `loading=true`, replacing the table with `<Loading />`, destroying scroll.
3. Even with capture, restore was skipped because `restoredTokenRef.current === contextKey` after the first restore in that tab — same-context mutation reloads never restored again.

Short name / selling price already patched local state only (no jump). Quantity and some detail/bundle paths did full hard reload.

---

## Fix

1. **Quantity success → local state patch only** (`currentQuantity` + `referenceUnitCostMyr` from API preview). No full list reload.
2. **Soft reload** for Bundle / transform `onChanged`: keep existing rows visible, capture preferred product anchor, bump `listRevision` so restore runs.
3. **Shared hook improvements** (reuse Receiving mechanism, do not fork a second system):
   - Extract pure helpers to `lib/list-context-restoration.ts`
   - Explicit `capture(preferredAnchorId?)` clears restore token so same context can restore again
   - 20-minute sessionStorage TTL
   - Neighbor fallback via `resolveRestoreAnchorId`
   - `listRevision` dependency for soft refetch restore
4. Product detail quantity uses local detail update + `onQuantitySaved` (no transform reload).

**Unchanged:** quantity business rules, selling price semantics, Live Import, product Excel, schema/migrations, formal DB.

---

## Scope key

```
tab={filter}&shipmentId={shipmentId}&workflow={workflowFilter}&q={search}
```

via `buildProductsListContextKey`. Different tab/filter/search → different keys.

---

## Formal database

| Metric | Start | End |
|--------|-------|-----|
| size | 2326528 | 2326528 |
| mtimeMs | 1784216730252.9429 | 1784216730252.9429 |

No formal writes; no restart of `localhost:3847`.

---

## Gates

| Gate | Result |
|------|--------|
| lint / typecheck / unit / integration / build / verify | PASS |
| unit helpers (`list-context-restoration.test.ts`) | PASS |
| Playwright product-pool scroll (3) | PASS |
| Playwright existing list-context (Receiving) | PASS |
| Formal DB fingerprint | unchanged |

---

## Files changed

- `lib/list-context-restoration.ts` (new)
- `hooks/use-list-context-restoration.ts`
- `app/products/page.tsx`
- `components/QuantityEditModal.tsx`
- `components/ProductPoolRow.tsx`
- `components/ProductDetailModal.tsx`
- `tests/unit/list-context-restoration.test.ts`
- `tests/e2e/product-pool-scroll-restoration.spec.ts`
- `PRODUCT_POOL_SCROLL_RESTORATION_REPORT.md`

---

## Commits

1. `fix: preserve product pool position after updates`
2. `docs: record product pool scroll restoration validation`

**Push:** not performed. Pre-existing dirty reports left untouched.

---

## Final matrix

| Check | Result |
|-------|--------|
| PRODUCT QUANTITY UPDATE POSITION PRESERVED | **PASS** |
| SELLING PRICE UPDATE POSITION PRESERVED | **PASS** |
| OTHER PRODUCT UPDATE POSITION PRESERVED | **PASS** |
| FAILED MUTATION POSITION PRESERVED | **PASS** (no reload on error) |
| IN_PAGE_REFRESH POSITION PRESERVED | **PASS** (soft reload + restore) |
| HARD_REFRESH POSITION PRESERVED | **PASS** |
| DISAPPEARING PRODUCT NEIGHBOR FALLBACK | **PASS** (helper + hook) |
| TAB FILTER CONTEXT PRESERVED | **PASS** |
| SELECTION DRAFT HARD_REFRESH RULES UNCHANGED | **PASS** |
| NO_SCROLL_RENDER_LOOP | **PASS** |
| PRODUCT BUSINESS RULES UNCHANGED | **PASS** |
| FORMAL DATABASE UNCHANGED | **PASS** |
