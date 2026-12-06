# Product-level logistics lineage report

## Outcome

Product-level logistics lineage is now persisted separately from order-level identifiers.  The parser's PDF text-layer section fields are carried through normal import and PDF repair, and automatic shipment matching uses the product-level waybill/logistics-number relationship first.

## Root cause and model

The parser core already associated buyer-preview rows with `shipmentBlockIndex`, `sectionWaybill`, `sectionLogisticsNumber`, and `sectionCarrier`; `lib/pdf-parser.ts` discarded those fields.  Import and Repair consequently persisted only `order_identifiers`, while matching joined a matched order identifier to every product in that order.  The detail modal also rendered every order identifier as product Tracking.

`order_identifiers` remains the order audit/PDF record.  New `product_source_logistics` is the immutable original PDF source relationship: product, source document, order, PDF sequence, section index, carrier, raw and normalized waybill, and raw and normalized logistics number.  `shipment_product_links` and `receiving_records` remain the current operational shipment/receiving relationship.

Migration required: `013_product_source_logistics.sql`.  It was applied by the test database only; it was **not** applied to the formal database.  Before formal enablement: stop the application, take a SQLite/WAL-consistent backup, apply migration 013, restart, run PDF Repair previews, approve any repair, then run shipment matching incrementally.

## Processing behavior

- Parser output retains the logistics section fields per item.  A multi-section parse with an unassigned item emits `logistics_lineage_incomplete`; matching will not fall back to all order Tracking.
- `persistProductSourceLogistics` is shared by normal import (including duplicate-document reconciliation) and Repair.  It is idempotent and only updates source lineage; it never changes shipment links, receiving, images, codes, or short names.
- Matching uses exact normalized `waybill_normalized` or `logistics_number_normalized`, returns all active matching products across all orders, and deduplicates by existing `shipment_id + product_id` links.  Receiving uses `INSERT OR IGNORE`, preserving received quantities, codes, status, and notes.
- Legacy fallback is allowed only when an order has at most one waybill and at most one logistics number and has no product lineage.  Any order with multiple waybills or logistics numbers and no lineage has no automatic candidate; it requires PDF Repair.
- Split children copy their parent's source logistics lineage. Bundle parents do not invent PDF lineage.  Rollback keeps the original parent lineage.
- Product detail now has “本商品原始物流” and derives “关联海运批次” only from that product's own `shipment_product_links`; absence explicitly renders “尚未进入海运批次”.

## Copy (232) matrix

The target parser mapping is supported by the item section fields:

| Sequences | Waybill | Logistics number |
| --- | --- | --- |
| 1, 2, 3 | YT7629947069718 | LP00828064614081 |
| 4 | 773429011174934 | LP00826516533654 |
| 5 | 435245797179617 | LP00825179752205 |
| 6 | YT7629864462269 | LP00826499007616 |

Expected coverage is 6 products, total quantity 80, 4 unique logistics sections, and no unassigned product. No code branches on the order number.

## Shipment 60986821 read-only dry run

The formal database was opened read-only. Shipment ID 5 (`60986821`) contains all four Copy (232) waybills: `YT7629947069718`, `773429011174934`, `435245797179617`, and `YT7629864462269`. It does not contain the four listed logistics-number values. The current formal database predates migration 013 and has no product-level lineage for this order, so the new legacy safety rule produces zero automatic candidates / zero `wouldAdd` for these multi-logistics sections. This is intentional: a formal PDF Repair preview is required before matching. No formal Repair, backfill, rematch, manual pull, receiving, export, or DeepSeek action was performed.

## Verification

- `npm run lint` — pass (pre-existing warnings only)
- `npm run typecheck` — pass
- `npm run test` — 30 files / 206 tests pass
- `npm run test:integration` — 21 files / 104 tests pass
- `npm run build` — pass
- `git diff --check` — pass

Formal database was only read. Its primary database mtime was observed as `2026-07-14 11:03:12`; its files are locked by the running application, so an in-place SHA-256 read is not available without stopping that application. No code path opened it writable and no migration was run against it.

## Final checks

PRODUCT LEVEL LOGISTICS PARSING PASS

PRODUCT LEVEL LOGISTICS PERSISTENCE PASS

NORMAL IMPORT LINEAGE PASS

PDF REPAIR LINEAGE PASS

MULTI LOGISTICS ORDER MATCHING PASS

SINGLE LOGISTICS FALLBACK PASS

MULTI LOGISTICS UNSAFE FALLBACK BLOCKED PASS

DETAIL MODAL PRODUCT SCOPE PASS

SAME TRACKING MULTI ORDER REGRESSION PASS

COPY 232 FOUR SECTION MATRIX PASS

SHIPMENT 60986821 DRY RUN PASS

RECEIVING DATA PRESERVATION PASS

FORMAL DATABASE UNCHANGED PASS

FULL FUNCTION REGRESSION PASS

Commit hash: finalized after this report was committed; see `git rev-parse --short HEAD`. Not pushed.
