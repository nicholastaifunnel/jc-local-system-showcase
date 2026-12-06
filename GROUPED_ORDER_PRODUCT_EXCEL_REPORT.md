# Grouped Order Product Excel Validation Report

## Scope and commits

- Start HEAD: `87927f9145b8c333783c3878e3187384de986961` (`docs: record order product excel export validation`).
- Implementation commit: `50839bfb1b7f4e85ff778720db29668508d872dd` (`feat: group product excel rows by order`).
- Modified implementation scope: `lib/order-product-excel.ts` and its direct Unit, Integration, and Playwright tests only.
- No Migration, database schema, Product, Tracking fact table, PDF, Formal Export, Receiving, Shipment, Restock, Bundle/Split/Undo, Matching, or UI selection-flow changes.

## Final workbook layout

- The only sheet remains `产品资料` with exactly six columns: 下单日期、订单单号、包裹 Tracking、直播短名、数量、本钱/件（RM）。Tracking is retained.
- Each original purchase Product remains one row. Bundle outputs, Split children, manual receiving Products, and other transformation outputs remain excluded.
- The source date appears only in the first actual Product row of the whole workbook. Every subsequent row, including a later order's first row, has a blank date.
- Each order number and all of that order's Tracking appear once on the first Product row of that order. Later rows of the same order leave B/C blank.
- No summary rows, blank rows, merged cells, hidden rows, outlines/groups, structured tables, formulas, or extra sheets are created.
- AutoFilter was intentionally removed so filtering blank order-fact cells cannot split an order's Product rows.
- Each order start has a medium top border across A:F, a bold order number, wrapped Tracking, and a dynamically calculated row height based on Tracking line count. Other Product rows use a thin top border.
- Tracking and order numbers remain text cells; quantity remains a number (`0`); unit cost remains a number (`RM 0.00`). Short names and Tracking wrap.

## Tracking source of truth

- Every selected order now combines all product-level immutable facts from `product_source_logistics` across its original purchase Products, then all order-level facts from `order_identifiers` with type `tracking_no` or `logistics_order_no`.
- Product facts are read in Product/PDF order then `logistics_section_index`/`id` order. Order identifiers follow `id` order. Deduplication preserves the first fact occurrence using normalized values where available.
- The union is output as one newline-separated text cell on the order's first Product row. Multiple Tracking values never duplicate Product rows, quantity, or cost.
- No Shipment Matching, alias expansion, Receiving inference, current Shipment tracking, matched evidence, or guessed relationship is used.
- Formula-like Tracking text is protected before workbook output, and leading zeroes are preserved.

## Google Sheets compatibility

The layout uses only normal A:F cells with blank repeated order facts, newline text, and typed quantity/cost values. It has no Excel-only merges, row grouping, hidden rows, macros, formulas, or structured references, so copying A:F to Google Sheets preserves the grouped order appearance and per-Product quantity/cost correspondence.

## Automated validation

- `npm run lint`, `npm run typecheck`, `npm run test`, `npm run test:integration`, `npm run build`, `npm run verify`, and `git diff --check` all passed after the final code change. The repository-wide lint output retains pre-existing trace-file warnings; task files have no lint findings.
- Unit tests verify stable Tracking merge/deduplication, formula protection, and date/order/Tracking grouping while retaining Product quantity/cost rows.
- Integration tests verify all product-level plus order-level facts, newline output, group-first-row display, selected-only output, transformation exclusion, numeric fields, no filter, no merges, frozen header, Product 579/580 at RM1.72, and zero business writes/history changes.
- Targeted Playwright passed after rebuilding the current production artifact. It selected two orders, parsed the downloaded `.xlsx`, confirmed grouped cells and full Tracking, verified selected-only output, 1366×768 layout, PDF-tab regression guard, no Formal Export POST, and no database writes.

## Isolated real-data download

- SQLite Backup API created `C:\jc-local-system\tmp\grouped-order-excel-isolated-20260717T064643\jc-local.db`; `integrity_check=ok` before and after.
- The isolated service ran only on `localhost:3853` and was stopped after validation. The official `localhost:3847` service was not restarted.
- Two real orders from 2026-07-10 were selected: `5123687184134015620` and `5123754253433006438`.
- The downloaded workbook contained seven Product rows. It showed the date once; order 1 only on its first row; order 2 only on its first row with a blank date. Every remaining same-order Tracking cell was blank.
- Order 1 Tracking cell contained `YT7632257009660` and `LP00830677585684`; order 2 contained `YT7632389051388` and `LP00829330863477`. Database comparison confirmed these are the complete product-source/order-identifier fact unions, deduplicated and newline-separated.
- ExcelJS inspection confirmed one sheet, `frozen ySplit=1`, no autoFilter, no merged cells, no hidden rows, outline level zero, no formulas, and medium/thin order boundary borders. Browser console had zero errors; network showed only reads plus the intended Excel POST, never Formal Export.

## Formal database protection

- All download tests used the isolated backup, not the formal database.
- Formal database start/end remained identical: SHA-256 `da08487463ef79dceedbc69435f44741dfae81a6b92f133fe90cd70b19c92089`; mtime `2026-07-16T15:45:30.253Z`; length `2,326,528`; migration `16`.
- Counts remained orders/products/receiving/transformations/shipment links/export runs/export items = `332/1052/923/25/923/9/526`; restock pending/refunded/transferred = `10/0/0`; manual hidden = `13`.
- orders/products/receiving/export runs/export items/snapshot hashes remained identical. Historical Export is therefore immutable for this task.

## Push status

No push was performed; the project has no remote.

## Final status

GROUPED ORDER EXCEL LAYOUT PASS

ALL FACT TRACKING EXPORTED PASS

MULTI TRACKING DEDUPLICATION PASS

GOOGLE SHEETS COMPATIBLE LAYOUT PASS

SELECTED ORDERS ONLY PASS

QUANTITY COST RULES UNCHANGED PASS

PDF EXPORT RULES UNCHANGED PASS

HISTORICAL EXPORT IMMUTABLE PASS

FORMAL DATABASE UNCHANGED PASS
