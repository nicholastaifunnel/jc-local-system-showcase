# Selling Price + Live_Import Export Validation Report

**Date:** 2026-07-17  
**Branch:** `master`  
**Start HEAD:** `880fe94c4a81874d697f290dbc69b6f0b730127c` (`docs: record product excel row validation`)  
**Task:** 增加 Product 手动卖价，并在点货完成后的 `Live_Import.xlsx` 中同时保留本钱价和卖价

---

## Verdict: PASS

---

## 1. Product 卖价字段

| Item | Result |
|------|--------|
| Migration | `migrations/017_add_product_selling_price.sql` |
| Column | `products.selling_price_myr REAL NULL` |
| Snapshot column | `export_items.selling_price_myr_snapshot REAL NULL` |
| NULL meaning | 未填写 → UI「未填写」→ Formal Export hard gate |
| `0` meaning | 明确 RM0.00，允许导出 |
| Backfill from cost | **No** |
| Independent of cost | **Yes** — `reference_unit_cost_myr` untouched |

Validator: `lib/selling-price.ts`  
API: `PATCH /api/products/{id}/selling-price` body `{ sellingPriceMyr: number \| null }`

---

## 2. Product Pool 可编辑

- Shared editor: `components/SellingPriceEditor.tsx`
- Wired in `components/ProductPoolRow.tsx` + `app/products/page.tsx`
- Also editable in `components/ProductDetailModal.tsx`
- Column order: **本钱/件 → 卖价/件 → 直播短名 → 数量**
- Edit / 保存 / 取消 / 清空 / loading / error
- **No blur auto-save**
- Save updates only current product row state (no `router.refresh`, no full list refetch for selling price)

---

## 3. Receiving 所有 tab 可编辑卖价

- `app/api/receiving/route.ts` exposes `sellingPriceMyr` from `products`
- `app/receiving/page.tsx` shows **本钱/件** + `SellingPriceEditor` on every receiving row
- Confirmed rows: selling price editable; quantity/status locks unchanged
- Completed-shipment product detail modal also supports selling-price patch without unlocking quantity

---

## 4. 本钱与卖价分离

| Field | Source | Live_Import column |
|-------|--------|--------------------|
| 本钱 | cost snapshot (`unit_cost_myr` / `unitCostMyr`) | **C 本钱价** |
| 卖价 | selling snapshot (`selling_price_myr_snapshot` / `sellingPriceMyr`) | **D 卖价** |

Forbidden behaviors verified not implemented:
- selling overwriting cost
- cost auto-filling selling
- auto-calculated markup
- C=D=cost or C=D=selling

---

## 5. Live_Import 五列

Header exact:

```
产品名字 | 产品数量 | 本钱价 | 卖价 | 规格
```

Correct example (unit + integration + Playwright):

```
A5914 米菲兔袖珍本-随机 | 48 | 1.42 | 3.90 | A5914:48
```

- A: 商品编号 + 空格 + 直播短名（不变）
- B: 正式导出数量（不变）
- C: 本钱价 snapshot
- D: 卖价 snapshot
- E: `商品编号:数量`（不变）

Workbook generation reads **frozen preview/run snapshots**, not a re-query of live product selling price after run create.

---

## 6. missing selling price hard gate

- Preview: `missingSellingPriceCount` / `missingSellingPriceCodes`
- Export UI: red banner + hide「执行导出」when any missing
- `runExport`: throws if any eligible item has `sellingPriceMyr === null`
- No cost fallback, no auto-0, no skip, no partial export

---

## 7. 图片 ZIP 未变

Integration (`selling-price-export.test.ts`):
- ZIP still contains `images/{productCode}.jpg`
- Image bytes unchanged vs seeded source file
- Filename rule `{code}.jpg` unchanged

---

## 8. 产品资料 Excel 未变

- `lib/order-product-excel.ts` **not modified** (git clean for that path)
- Six-column product-info Excel / Tracking / borders / 本钱 rules untouched
- Product Excel does **not** gain selling price

---

## 9. 历史 Export 未变

- New runs write five columns + `selling_price_myr_snapshot`
- Changing product selling price after a run leaves old `export_items.selling_price_myr_snapshot` unchanged (proven in integration)
- Legacy artifacts on disk are not rewritten by this task

---

## 10. 正式数据库未变 / Migration 未应用正式库

Formal DB: `C:\jc-local-system\data\jc-local.db`

| Check | Result |
|-------|--------|
| Latest applied migration | **16** (`016_restock_workflow.sql`) |
| Version 17 applied | **false** |
| `products.selling_price_myr` | **absent** |
| `export_items.selling_price_myr_snapshot` | **absent** |
| Formal write / Formal Export during task | **not performed** |
| Formal `localhost:3847` restart | **not performed** |

Migration file exists for future apply: `migrations/017_add_product_selling_price.sql`  
Isolation tests used vitest/playwright temp DBs only.

---

## 11. 无关 dirty / untracked 保护

Pre-existing tracked dirty reports **not staged / not committed**:
- `FINAL_REPORT.md`
- `IMAGE_IMPORT_FAILURE_REPORT.md`
- `IMPORT_FAILURE_REPORT.md`
- `RECEIVING_ITEM_MANAGEMENT_REPORT.md`
- `VISUAL_SYSTEM_REPORT.md`

Untracked backups / tmp / output / audit scripts / playwright caches left alone.

---

## 12. Test matrix

| Gate | Result |
|------|--------|
| `npm run typecheck` | PASS |
| `npm run lint` | PASS |
| `npm run test` (unit) | PASS — 233 tests |
| `npm run test:integration` | PASS — 142 tests |
| `npm run build` | PASS |
| Playwright `tests/e2e/selling-price-live-export.spec.ts` | PASS |
| Formal DB migration 017 | Not applied |

---

## 13. Commits (precise path stage only)

1. `feat: add manual product selling price`
2. `feat: export cost and selling price in live import`
3. `docs: record selling price live export validation`

**Push:** not performed.
