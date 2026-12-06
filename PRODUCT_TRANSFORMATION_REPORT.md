# Product Transformation Report (Updated)

**Date:** 2026-07-10  
**See also:** `BUNDLE_SPLIT_UI_REPORT.md`, `EXPORT_DOWNLOAD_REPORT.md`

## Reversible Transformations (New)

- `product_transformations` table (migration 003)
- Before/after JSON snapshots on every split/bundle
- `POST /api/products/transformations/cancel`
- Global and shipment-scoped cancel with downstream dependency guards
- Product code conflict detection with full transaction rollback

## Bundle Field Mapping (Fixed)

- `createBundle` SQL parameter order corrected
- 配套名称 → `original_name` + `short_name`
- 配套数量 → `current_quantity` + receiving quantities

## UI Components (Shared)

| Component | Purpose |
|-----------|---------|
| `BundleModal` | Pool + receiving merge |
| `SplitProductModal` | Pool + receiving split |
| `ModalPortal` | z-index layering |
| `TransformationCancelDialog` | Confirm cancel |
| `ProductDetailModal` | Bundle/split management + cancel |

## Prior Features (Still Valid)

- Export download fix (5494e65)
- Global/shipment split & bundle create (868d1de)
- Tracking inheritance via `product_inherited_identifiers`
- Auto shipment exact-match linking
- Quantity edit with two cost modes

## Verification (2026-07-10)

All commands PASS — 102 unit, 43 integration, 18 e2e.

## Verdicts

All transformation areas **PASS** including reversible cancel workflows.
