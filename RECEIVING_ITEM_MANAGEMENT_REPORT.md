# Receiving Item Management Report

**Date:** 2026-07-10  
**Project:** JC Local System V1  
**Base commit:** 8852b27  
**Service:** http://localhost:3847

## Summary

Completed four receiving/bundle workflows: bundle image candidate library, receiving status tabs, manual receiving product creation, and product code input focus stability.

---

## 1. Bundle Image Selection

### Root cause (missing component images)

`createBundle` registered bundle products but never linked component `product_images` to the bundle. `ProductDetailModal` only rendered `ProductImageManager` (upload-only), so users could not pick existing component photos.

### Design

- Migration `004_receiving_item_management.sql` adds `bundle_image_candidates` (bundle → source product → source image).
- `lib/bundle-images.ts`:
  - `registerBundleImageCandidates` on bundle create
  - `getBundleImageCandidates` returns `{ currentImage, candidates }`
  - `setBundleMainImageFromCandidate` inserts a new `product_images` row on the bundle sharing `stored_path` (no physical file copy)
  - `deactivateBundleMainImage` soft-deletes bundle association only
- API: `GET/POST/DELETE /api/products/[id]/bundle-images`
- UI: `BundleImagePicker` in bundle detail; `BundleCreateImageSelector` in `BundleModal` (none / component image / upload later)
- `selectedSourceProductId` passed through bundle APIs; server resolves active component image at create time

### Cancel bundle behavior

- Bundle `product_images` set `inactive`; component images unchanged
- `bundle_image_candidates` rows remain for audit; bundle product deactivated per existing cancel flow

**BUNDLE IMAGE SELECTION: PASS**

---

## 2. Receiving Status Filter

### Definitions

| Tab | Rule |
|-----|------|
| 待点货 | Active receiving, not hidden, `status != confirmed` |
| 已点货 | Active receiving, not hidden, `status = confirmed` |
| 全部商品 | Both of the above |

Hidden/inactive/replaced items excluded by existing receiving API.

### Implementation

- `ReceivingStatusFilter` + `matchesReceivingStatus` + `countReceivingByStatus` in `lib/receiving-ui.ts`
- Tabs on `/receiving` below shipment selector; default **待点货**
- Switching tabs is display-only (no DB writes)
- Combines with quantity + text search; clear resets status to 待点货

**RECEIVING STATUS FILTER: PASS**

---

## 3. Manual Receiving Product

### Data structure

- `source_type = manual_receiving`
- `original_name = short_name` (user 直播短名)
- Placeholder `source_documents` / `orders` (`__manual__`) for NOT NULL FK constraints
- `shipment_product_links` + `receiving_records` (`status = draft`, `product_code = null`)
- API: `POST /api/receiving/add` (JSON or multipart with optional image)

### Price modes

- **单价:** `reference_unit_cost_myr = amount`
- **总价:** `reference_unit_cost_myr = amount / quantity` (2 decimal places)

### Detail display

- 来源：点货手动添加
- 订单号 / Tracking / PDF：无 (not faked)

**MANUAL RECEIVING PRODUCT: PASS**

---

## 4. Product Code Input Stability

### Root cause (Backspace focus jump)

`app/receiving/page.tsx` used `focusTargetId` ref + `useEffect([edits, focusCodeInput])`. After save-prefill, the effect cleared the ref then `focusCodeInput` re-set it. **Every `edits` change** (including Backspace) re-triggered focus steal.

### Fix

- `pendingFocusId` state consumed once in a dedicated effect (not tied to `edits`)
- `ReceivingCodeInput` with stable `recordId` key on rows (`receiving record id`)
- Auto-prefill/focus only after save/confirm success or initial hydrate
- User clearing code stays empty; optional **填入** button for suggestion
- Confirmed rows: read-only code input

**RECEIVING CODE INPUT STABILITY: PASS**

---

## Database backup

Formal `data/` backed up before verification:

`data-backup-pre-receiving-mgmt-20260710-142651`

---

## Regression tests

| Area | Tests |
|------|-------|
| Status filter | `tests/unit/receiving-ui.test.ts` |
| Bundle images + manual add | `tests/integration/receiving-item-management.test.ts` |
| E2E tabs + layout | `tests/e2e/receiving.spec.ts` |

---

## Verification commands

```
npm run lint          PASS (warnings only)
npm run typecheck     PASS
npm run test          PASS (106)
npm run test:integration PASS (50)
npm run test:e2e      PASS (19)
npm run build         PASS
npm run verify        PASS
```

---

## Commits

See git log after commit (no remote / no push).

---

## Push status

No remote configured — **not pushed**.

---

## Formal environment notes

Manual test products (if created on batch 60978115 during QA) should be left as draft or removed via DB restore from backup if not needed. Cancel manual-add UI deferred per scope.

---

## Final verdicts

| Feature | Result |
|---------|--------|
| BUNDLE IMAGE SELECTION | **PASS** |
| RECEIVING STATUS FILTER | **PASS** |
| MANUAL RECEIVING PRODUCT | **PASS** |
| RECEIVING CODE INPUT STABILITY | **PASS** |
