# Manual Receiving Product Delete — Implementation Report

## 1. Git

| Item | Value |
| --- | --- |
| Start HEAD | `e797a12` |
| Finish HEAD | (this commit) |
| Commit message | `feat: allow deleting manual receiving products` |
| Branch | `master` |
| Push | **NOT PUSHED** |

## 2. Canonical source field

UI label **「来源：点货手动添加」** maps to:

- `products.source_type = 'manual_receiving'`

Manual create path (`lib/manual-receiving.ts`):

- Shared placeholder document SHA: `jc_manual_receiving_placeholder_v1`
- Shared placeholder order no: `__manual__`
- Product `source_type`: `manual_receiving`

**Why empty order/PDF alone is unsafe:** manual products still have `order_id` / `document_id` pointing at those shared placeholders. Other products may also have NULL order/PDF without being receiving-manual. Eligibility therefore requires positive `source_type === 'manual_receiving'`, never `order_id IS NULL` heuristics.

## 3. Eligibility (`lib/manual-receiving-deletion.ts`)

Shared result type: `ManualReceivingProductDeletionEligibility`

Allow delete only when all hold:

1. Product exists and `source_type === 'manual_receiving'`
2. Linked to requested `shipmentId` via `shipment_product_links`
3. Exactly one shipment link (not shared across shipments)
4. Receiving record for that shipment is pending (not confirmed / `confirmed_at` null)
5. No assigned product code / barcode that would affect uniqueness history
6. No export / Hotsnet / bundle / split / transform / restock / unknown blocking refs
7. Shipment still writable

Client `canDelete` / `isManual` are ignored by the delete API.

## 4. Deletable vs blocked

**May delete:** pending receiving-manual product on current shipment, no code, no downstream refs.

**Must not delete:** PDF/order import, restock, bundle/split/transform outputs or components, multi-shipment, confirmed receiving, assigned code, export/Hotsnet refs, unknown deps, non-manual or unproven source.

## 5. Transaction delete graph

Inside one SQLite transaction (re-assert eligibility first):

1. Delete exclusive product image DB rows for this product
2. Delete current shipment receiving record
3. Delete current `shipment_product_link`
4. Delete product row

Does **not** delete shared placeholder order/document, other products, other shipments, historical export, or audit history.

After commit: best-effort unlink of exclusive managed image files under JC data dirs only; shared/unproven paths retained (`retainedSharedFiles` / warnings).

## 6. API / UI

| Surface | Behavior |
| --- | --- |
| `POST /api/receiving/manual-product/delete` | Body `{ productId, shipmentId }`; 409 + reasonCode when blocked |
| `GET /api/products/[id]?shipmentId=` | Returns `manualDeletionEligibility` |
| Receiving `ProductDetailModal` | `allowManualReceivingDelete`; danger zone **删除商品** |
| Product Pool / other pages | No delete entry (shared modal gated) |
| Confirm dialog | Title 删除手动添加商品; name/spec/qty; Cancel / 确认删除; loading disables both |

On success: close modals; remove row locally; keep shipment/tab/filter/search/scroll; drop only that selection; update counts; no matching/confirm/hard reload.

## 7. Test results

| Suite | Result |
| --- | --- |
| Unit (`npm run test`) | **PASS** 286 tests / 41 files |
| Integration (manual delete + receiving/restock/transform related) | **PASS** 46 tests / 5 files |
| Playwright `manual-receiving-product-delete.spec.ts` | **PASS** (isolated DB/port) |
| Receiving / products-pool e2e smoke (related) | **PASS** (conditional skips OK) |
| lint | **PASS** |
| typecheck | **PASS** |
| build | **PASS** (includes `/api/receiving/manual-product/delete`) |
| `git diff --check` | **PASS** (unrelated dirty report CRLF warning only) |

## 8. Production safety

Formal DB: `C:\jc-local-system\data\jc-local.db`

| Checkpoint | size | mtime (UTC) | SHA256 | migration max |
| --- | --- | --- | --- | --- |
| Task start / end | `3428352` | `2026-07-20T15:51:44.077Z` | `72185d9f84f0e6ace90aded012e0e0e16118cc6414cd7d37ea0f7751e499698c` | **17** |

- PRODUCTION DB UNCHANGED
- NO REAL PRODUCT DELETE EXECUTED (no delete against `:3847` / formal DB)
- NO MIGRATION
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- GOOGLE SHEETS UNCHANGED
- NOT PUSHED

## 9. Files in this change

- `lib/manual-receiving-deletion.ts` (new)
- `lib/manual-receiving.ts`
- `app/api/receiving/manual-product/delete/route.ts` (new)
- `app/api/products/[id]/route.ts`
- `components/ProductDetailModal.tsx`
- `app/receiving/page.tsx`
- `tests/unit/manual-receiving-deletion.test.ts`
- `tests/integration/manual-receiving-deletion.test.ts`
- `tests/e2e/manual-receiving-product-delete.spec.ts`
- `MANUAL_RECEIVING_PRODUCT_DELETE_REPORT.md`

## 10. User production UI test (manual, after deploy)

1. Open Receiving on formal app (`localhost:3847`).
2. Open a **点货手动添加** product that is still pending / no code.
3. Confirm **删除商品** appears in danger zone (not next to image delete).
4. Cancel once — product remains.
5. Confirm delete — product leaves list; scroll/selection/shipment context preserved.
6. Open a PDF/order product — no delete button.
7. Do not delete anything you need to keep; this step is optional user smoke only.
