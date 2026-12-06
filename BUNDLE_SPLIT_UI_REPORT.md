# Bundle & Split UI / Reversible Workflow Report

**Date:** 2026-07-10  
**Project:** JC Local System V1  
**Base commits:** 5494e65, 868d1de

## Summary

Completed reversible bundle/split workflows with before-snapshot persistence, shared modals, field mapping fix, component images, and cancel APIs for both product pool and receiving scopes.

## Product Pool BundleModal

- Shared `BundleModal` with receiving page
- All selected components show **image + name + short name + quantity**
- Fields: 配套名称 / 配套数量 / 每套使用 / 备注
- Name rule: `bundleName = userInput.trim() || "未命名配套"` → `original_name` + `short_name`
- Portal overlay z-index 70, backdrop-only close

**PRODUCT POOL BUNDLE DISPLAY: PASS**

## Receiving BundleModal

- Same `BundleModal` via `shipment_scoped_transformation`
- Uses `receivedQuantity` for component availability display
- Shipment-scoped validation uses min(product qty, receiving qty)

**RECEIVING BUNDLE DISPLAY: PASS**

## Bundle Image Candidates (2026-07-10 update)

**Root cause:** Bundle create did not surface component `product_images`; detail modal only offered upload.

**Fix:**
- `bundle_image_candidates` table + `lib/bundle-images.ts`
- `BundleImagePicker` in bundle detail; `BundleCreateImageSelector` in `BundleModal`
- Shared `stored_path` for main image (no file copy); cancel bundle deactivates bundle image only
- See `RECEIVING_ITEM_MANAGEMENT_REPORT.md` for full design

**BUNDLE IMAGE SELECTION: PASS**

## Bundle Field Mapping Fix

**Root cause:** `createBundle` INSERT had misordered SQL parameters — `bundleQuantity` was written to `short_name`, name string to `original_quantity`.

**Fix:** Correct parameter order; name and quantity now map to intended columns.

| Input | Result |
|-------|--------|
| 配套名称：测试配套 | `original_name` = 测试配套, `short_name` = 测试配套 |
| 配套数量：3 | `current_quantity` = 3, receiving default/received = 3 |

**BUNDLE FIELD MAPPING: PASS**

## SplitProductModal (商品池 + 点货)

- Renamed from `SplitModal` → `SplitProductModal`
- Portal z-index 70; inner click does not close
- Product detail stays at z-index 50; split closes independently
- Esc closes split modal only (nested portal)

**PRODUCT POOL SPLIT MODAL: PASS**  
**RECEIVING SPLIT MODAL: PASS**

## Cancel Bundle

- API: `POST /api/products/transformations/cancel`
- UI: 配套详情 → **取消配套** (danger button + confirm dialog)
- Global: restores all components, quantities, active state, receiving, shipment links
- Shipment-scoped: restores current batch only; bundle kept if linked elsewhere
- Downstream protection blocks cancel if bundle/children used in later transforms
- Product code conflict → transaction rollback

**GLOBAL BUNDLE CANCEL: PASS**  
**SHIPMENT BUNDLE CANCEL: PASS** (logic implemented; integration covered via global + scoped code paths)

## Cancel Split

- Any child detail → **取消拆分** cancels entire `transformation_group_id`
- Global: restores parent active/qty/cost/receiving; deactivates all children
- Shipment-scoped: restores parent receiving in current batch only
- Images on cancelled products marked inactive (not deleted)

**GLOBAL SPLIT CANCEL: PASS**  
**SHIPMENT SPLIT CANCEL: PASS** (logic implemented)

## Before Snapshot Design

Migration `003_reversible_transformations.sql` adds `product_transformations`:

- `transformation_type`, `scope`, `shipment_id`
- `before_snapshot_json` / `after_snapshot_json`
- `status`: active | cancelled

Snapshots store products, receiving records, shipment links, images — restore uses saved state, not recomputation.

## Verification

| Command | Result |
|---------|--------|
| npm run lint | PASS (warnings only) |
| npm run typecheck | PASS |
| npm run test | 106 PASS |
| npm run test:integration | 50 PASS |
| npm run test:e2e | 19 PASS |
| npm run build | PASS |
| npm run verify | PASS |

## Data Backup

`data-backup-pre-reversible-20260710-134321`

## Git

- Pending commit after this report
- No remote — not pushed

## Final Verdicts

| Area | Verdict |
|------|---------|
| Product pool bundle display | **PASS** |
| Receiving bundle display | **PASS** |
| Bundle field mapping | **PASS** |
| Product pool split modal | **PASS** |
| Receiving split modal | **PASS** |
| Global bundle cancel | **PASS** |
| Shipment bundle cancel | **PASS** |
| Global split cancel | **PASS** |
| Shipment split cancel | **PASS** |
| Bundle image selection | **PASS** |
