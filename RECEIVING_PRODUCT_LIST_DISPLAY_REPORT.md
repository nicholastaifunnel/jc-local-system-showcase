# Receiving Product List Display — Implementation Report

## 1. Git

| Item | Value |
| --- | --- |
| Start HEAD | `9c31ad5` |
| Finish HEAD | (this commit) |
| Commit message | `fix: simplify receiving product list display` |
| Push | **NOT PUSHED** |

## 2. Change

Removed from **海运点货列表卡片** only (`app/receiving/page.tsx`):

1. `商品全名：…` (`receiving-original-name-*`)
2. `规格：…` (`receiving-product-spec-*`)

No blank placeholder rows retained. Card height tightens naturally.

## 3. Still shown in receiving list

Image, live/title name, order number, shipment, unit cost, selling price, purchased qty, received qty, product code + save, confirm, 查看详情, checkbox, selection / sticky bulk bar, and other existing actions.

## 4. Unchanged surfaces

| Surface | Full name / spec |
| --- | --- |
| Product Detail modal (Receiving) | Kept (`商品名字` / `规格`) |
| Product Pool | Kept |
| Restock | Kept |
| Bundle / Split | Kept |
| Manual delete eligibility / API / confirm | Untouched (`9c31ad5`) |

## 5. Test results

| Suite | Result |
| --- | --- |
| Unit (`npm run test`) | **PASS** 288 / 42 files |
| Integration (`npm run test:integration`) | **PASS** 199 / 36 files |
| Playwright receiving-list-display | **PASS** |
| Playwright product-name-spec-display | **PASS** |
| Playwright manual-receiving-product-delete | **PASS** |
| Playwright products-pool / list-context / google-sheets / hotsnet fake | **PASS** |
| lint | **PASS** (0 errors; pre-existing warnings only) |
| typecheck | **PASS** |
| build | **PASS** |
| `git diff --check` (task files) | **PASS** |

## 6. Production safety

Formal DB `C:\jc-local-system\data\jc-local.db`:

| | size | mtime (UTC) | SHA256 | migration |
| --- | --- | --- | --- | --- |
| Start / End | `3428352` | `2026-07-20T15:51:44.077Z` | `72185d9f84f0e6ace90aded012e0e0e16118cc6414cd7d37ea0f7751e499698c` | **17** |

- PRODUCTION DB UNCHANGED
- MANUAL PRODUCT DELETE FUNCTION UNCHANGED
- NO REAL PRODUCT DELETE EXECUTED
- NO MIGRATION
- FORMAL EXPORT UNCHANGED
- HOTSNET UNCHANGED
- GOOGLE SHEETS UNCHANGED
- NOT PUSHED

## 7. Files

- `app/receiving/page.tsx`
- `tests/unit/receiving-list-display.test.ts`
- `tests/e2e/receiving-list-display.spec.ts`
- `tests/e2e/product-name-spec-display.spec.ts`
- `RECEIVING_PRODUCT_LIST_DISPLAY_REPORT.md`

## 8. User UI check

1. Open Receiving on `:3847`.
2. Confirm list rows no longer show 商品全名 / 规格.
3. Open 查看详情 — full name and spec still present.
4. Manual receiving product — delete entry still only for eligible manual items.
