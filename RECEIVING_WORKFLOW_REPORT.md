# Receiving Workflow Report

## Summary

Optimized the `/receiving` page for faster warehouse operations: client-side filters, compact horizontal rows, and fixed product-code auto-prefill after save/confirm and on page load.

**Final conclusion: RECEIVING WORKFLOW PASS**

---

## New Filter Features

Top filter row (single compact line):

| Control | Behavior |
|---------|----------|
| 海运批次 | Existing shipment dropdown; label `批次号` or `批次号 \| 自定义名称` |
| 数量 | Exact match on `receivedQuantity` or `defaultQuantity` |
| 商品搜索 | Instant client-side filter; no Matching / no API re-fetch |
| 清除筛选 | Clears quantity + search; keeps current shipment |

Stats in header:

- `已确认 X / Y`
- `当前显示 A / Y`

Suggested code label:

- `下一建议编号：8899`
- `下一建议编号：需手动输入` when code cannot be incremented

---

## Quantity Filter Rule

- Input empty → show all items in current batch
- Input `20` → show rows where displayed received quantity **or** default quantity equals `20`
- V1: exact match only (no greater/less operators)

---

## Name Search Scope

Search matches (case-insensitive substring):

- 直播短名 (`shortName`)
- 原始完整商品名称 (`originalName`)
- 颜色 (`originalColor`)
- 规格 (`originalSpec`)
- 商品编号 (`productCode`)
- Tracking (`trackingValues` + primary tracking)

Placeholder: `商品名字 / 直播短名 / 商品编号 / Tracking`

---

## Compact Receiving Layout

Each item is a ~120px horizontal grid row:

`[96px 图片] | [商品资料] | [采购数量 + 已收数量] | [商品编号 + 填入] | [保存 | 确认 | 查看详情]`

Product info column shows:

- Line 1: 直播短名
- Line 2: 物流单号 (masked)
- Line 3: 海运批次
- Optional: 参考成本 RM

Full原始资料、全部 Tracking、图片管理 → **查看详情** (`ProductDetailModal`)

---

## Product Code Prefill — Root Cause

**Bug:** API returned `suggestedCode: 8899` and UI showed “建议编号”, but the next row input stayed empty.

**Cause:** Suggestion was display-only. After `load()` / initial hydrate, `edits` were rebuilt from DB without applying suggestion to the first unnumbered draft row. No post-save prefill or focus logic existed.

---

## Auto-Increment Fix

### Logic (`lib/receiving-ui.ts`, `lib/product-code.ts`)

- On load and after successful save/confirm with non-empty code:
  1. Compute next code (`advanceAfterSavedCode` / `getNextSuggestedCode`)
  2. Find next row: not `confirmed`, no DB code, no edit code
  3. Prefill input (frontend only — not saved until user clicks 保存/确认)
  4. Focus + select that input
- Skip rows that already have codes
- Skip used codes in batch (`8899` taken → `8900`)
- Manual jump `12000` → next `12001`
- Leading zeros: `00123` → `00124`
- Prefix: `A00123` → `A00124`
- Non-numeric tail (`ABC`): no guess; show manual-input warning
- `getNextSuggestedCode` now uses **highest numeric used code** (fixes `8898` + `12000` → `12001`)

### API (`PATCH /api/receiving/[id]`)

- Updates `shipments.next_product_code` after code save
- Supports `quantityMode`: `keep_unit_cost` | `recalculate_unit_cost`

### GET `/api/receiving`

- Adds `primaryTracking`, `trackingValues`, `shipmentNo`, `shipmentDisplayName` for list + search

---

## Prefill Under Active Filters

- Prefill targets next visible unnumbered item in **filtered** list
- If none left in filter: flash `当前筛选结果已完成，可清除筛选继续`
- Does not silently prefill off-screen rows

---

## Quantity Change Dialog (Preserved)

- Quantity unchanged → no dialog; save/confirm as before
- Quantity changed → modal: 保持原单位本钱 / 按实收数量分摊本钱
- `recalculate_unit_cost`: `reference_unit_cost_myr = default_quantity * old_unit / new_received`

---

## Production Verification — Batch 60978115

Verified at `http://localhost:3847/receiving`:

| Check | Result |
|-------|--------|
| Batch 60978115 loads 26 items | PASS |
| First item confirmed `8898` untouched | PASS |
| Header `已确认 1 / 26` | PASS |
| `下一建议编号：8899` | PASS |
| **Second item auto-prefilled `8899`** (focused) | PASS |
| Filters: 收纳包 / Tracking / 数量 20 / 清除 | PASS (client-side) |
| Compact rows, 96px images, 查看详情 | PASS |
| Images preview / drag hint present | PASS |

---

## Regression Tests

### Unit (`tests/unit/receiving-ui.test.ts`)

1. Quantity filter exact match  
2. Search: short name, original name, color, spec, code, tracking  
3. Clear filters restores all  
4. `findNextPrefillTarget` after confirmed row  
5. Skip rows with existing code  
6. `advanceAfterSavedCode`: 8898→8899, skip 8899→8900, 12000→12001, 00123→00124, A00123→A00124, ABC→null  

### Unit (`tests/unit/product-code.test.ts`)

- Updated highest-numeric base for manual jump cases

### Integration (`tests/integration/receiving-workflow.test.ts`)

- Suggested code from `next_product_code`  
- PATCH updates `next_product_code` + draft status  
- `quantity_mode` on quantity change  

### E2E (`tests/e2e/receiving.spec.ts`)

- 96px images + preview  
- No per-row status column  
- Header stats format  
- Filter row + suggested code label  

---

## Verification Commands

```text
npm run lint          PASS (warnings only, pre-existing)
npm run typecheck     PASS
npm run test          PASS (102 tests)
npm run test:integration  PASS (33 tests)
npm run test:e2e      PASS (18 tests)
npm run build         PASS
npm run verify        PASS
```

---

## Git

**Commit message:** `feat: optimize receiving workflow and code sequencing`

**Push status:** No remote configured — not pushed.

**Excluded from commit:** `data/`, database, logs, PDFs, images, API keys.

---

## Files Changed

- `app/receiving/page.tsx` — filters, compact layout, prefill, quantity dialog, detail modal
- `app/api/receiving/route.ts` — tracking + shipment fields for list/search
- `app/api/receiving/[id]/route.ts` — quantity_mode, next_product_code update
- `lib/receiving-ui.ts` — filter + prefill helpers (new)
- `lib/product-code.ts` — highest-numeric suggestion base
- `tests/unit/receiving-ui.test.ts` (new)
- `tests/integration/receiving-workflow.test.ts` (new)
- `tests/unit/product-code.test.ts` — updated case
- `tests/e2e/receiving.spec.ts` — updated assertions

---

## Final Conclusion

**RECEIVING WORKFLOW PASS**
