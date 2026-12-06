# Optional Selling Price Export Validation Report

**Date:** 2026-07-17  
**Start HEAD:** `724fa8aef26ea4ae0efffa1745dfe32111cd538c` — `docs: record selling price live export validation`  
**Branch:** `master`  
**Task:** Fix incorrect Formal Export hard-gate on missing selling prices

---

## 1. Actual error condition

Three hard gates introduced in `872f1a4` / UI of that feature:

| Location | Condition | Effect |
|----------|-----------|--------|
| `app/export/page.tsx` | `(preview.missingSellingPriceCount ?? 0) === 0` required for button | Hides「执行导出」when any NULL |
| `lib/export.ts` `runExport` | `if (preview.missingSellingPriceCount > 0) throw` | Blocks export run |
| `lib/export.ts` `buildLiveRow` | throw when `sellingPriceMyr` NULL | Cannot build row |

Warning copy was red blocking:  
「存在未填写卖价的商品（N），禁止正式导出」

There was **no** `hasAnySellingPrice && missingCount > 0` branch in source. The gate was unconditional on `missingSellingPriceCount > 0`.

### Why “all empty allowed, partial fill blocked” appeared

- **Before** selling-price Formal Export gates existed (pre-`872f1a4`), all products with NULL selling price exported normally.
- **After** the gate: filling 1 of 187 made the UI clearly show「未填写（186），禁止正式导出」and hide the button — matching the screenshot.
- Source does **not** contain a “activate gate only after first filled price” check; the observed sequence is explained by pre-gate vs post-gate behavior (or viewing Export before/after the gated build), not by a `hasAnySellingPrice` toggle.

---

## 2. Fix applied (narrow)

1. Removed `runExport` missing-selling-price throw.
2. `buildLiveRow`: NULL → `卖价: null` (blank cell); `0` and positive numbers unchanged; cost never used as fallback.
3. Export button again only gated by pre-existing rules (`eligibleCount > 0`, no duplicate codes).
4. Warning restyled amber/non-blocking:  
   「还有N件商品未填写卖价，导出的卖价栏将留空。」
5. When `missingSellingPriceCount === 0`: show「卖价已填写完整」(informational).
6. Workbook writer deletes D-column cells for NULL so Excel cells are truly blank.

**Unchanged:** SellingPriceEditor, Product Pool/Receiving editors, migration 017, snapshot column, product-info Excel, image ZIP pipeline, other Formal Export gates.

---

## 3. Rules after fix

- `missingSellingPriceCount` = warning stats only; **not** part of canFormalExport.
- All previously exportable items remain exportable with NULL selling price.
- Live_Import stays 5 columns; D blank when snapshot NULL; C cost unchanged.
- Snapshot immutability preserved.

---

## 4. Formal database

| Check | Start | End |
|-------|-------|-----|
| path | `data/jc-local.db` | same |
| size | `2326528` | `2326528` |
| mtimeMs | `1784216730252.9429` | `1784216730252.9429` |
| max migration | 17 | 17 |

No Formal Export / PATCH / migrate / restart of `localhost:3847` during this task.  
Note: migration 017 was already applied on formal DB before this fix task began (not by this task).

---

## 5. Test evidence

| Gate | Result |
|------|--------|
| lint | PASS (0 errors) |
| typecheck | PASS |
| unit (`npm run test`) | PASS — 233 |
| integration | PASS — 144 |
| build | PASS |
| `npm run verify` | PASS |
| Playwright `selling-price-live-export.spec.ts` | PASS — 4 tests |
| `git diff --check` | PASS |

### Scenario coverage

- **A all NULL:** warning count=3; export OK; 3 rows; D blank; images OK  
- **B partial:** warning count=2; export OK; filled=3.90; others blank; no cost fallback; snapshot immutable  
- **C all filled:** no missing warning / complete banner; D all numbers including 0  
- Empty shipment / duplicate detection gates still apply  

Correct Live_Import examples:

```
A5914 米菲兔袖珍本-随机 | 48 | 1.42 | 3.90 | A5914:48
A5915 木铅笔-黄色-3支装 | 30 | 1.63 | [blank] | A5915:30
```

---

## 6. Commits

1. `fix: allow live export with missing selling prices`
2. `docs: record optional selling price export validation`

**Push:** not performed.

---

## 7. Final matrix

| Check | Result |
|-------|--------|
| SELLING PRICE OPTIONAL FOR EXPORT | **PASS** |
| ALL SELLING PRICES NULL EXPORT | **PASS** |
| PARTIAL SELLING PRICES EXPORT | **PASS** |
| ALL SELLING PRICES FILLED EXPORT | **PASS** |
| MISSING SELLING PRICE WARNING NON_BLOCKING | **PASS** |
| LIVE IMPORT BLANK SELLING PRICE CELL | **PASS** |
| NO COST FALLBACK | **PASS** |
| ALL PRODUCTS AND IMAGES RETAINED | **PASS** |
| OTHER EXPORT GATES UNCHANGED | **PASS** |
| SELLING PRICE SNAPSHOT IMMUTABLE | **PASS** |
| PRODUCT EXCEL UNCHANGED | **PASS** |
| HISTORICAL EXPORT IMMUTABLE | **PASS** |
| FORMAL DATABASE UNCHANGED | **PASS** |
