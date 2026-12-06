# Unified PDF matching and uniqueness report

## Result

Automatic matching and manual pull now share a PDF Alias Group → source document → shipment attachment service. A source document can enter multiple shipments, but each shipment has one active PDF match group and the existing database hard constraints keep each `(shipment_id, product_id)` to one shipment link and one receiving record.

## Model and behavior

- `resolveSourceDocumentTrackingAliases` gathers exact normalized waybills and logistics numbers from product lineage and order-level PDF facts.
- Migration 014 adds `source_document_shipment_matches`, evidence, and product-membership tables. A partial unique index permits one active PDF/shipment group; evidence is separately idempotent and never multiplies products.
- `attachSourceDocumentToShipment` is the shared automatic/manual service. It validates the selected shipment tracking and alias, preserves the first canonical tracking, adds evidence, reads all current active products of the PDF, and uses `INSERT OR IGNORE` against the existing unique `(shipment_id, product_id)` constraints for both links and receiving rows.
- Automatic matching only intersects original shipment tracking with PDF aliases. It does not propagate an alias from one PDF to another.
- Manual lookup now returns PDFs (order numbers remain display context), accepts any current shipment tracking, and attaches all current active products incrementally. A PDF can enter another shipment without inheriting codes, quantities, confirmations, or export history.
- Candidate receiving rows are marked `pdf_tracking_group_candidate`; without a code they do not block completion or count as missing code. Existing product/receiving data is never overwritten.

## Legacy and safety

Migration 014 drops Migration 010's global active `order_id` index. Legacy pull records are retained for audit and are not used to block PDF matching in another shipment. Formal database preflight was read-only: duplicate `(shipment_id, product_id)` shipment links = 0; duplicate receiving rows = 0. Formal migration was not applied.

## Tests and formal data

Focused tests cover manual PDF attachment idempotence and automatic/manual evidence convergence; existing matching regression tests cover repeated matching. Full unit and integration suites pass. No formal Repair, rematch, manual pull, receiving write, export, migration, or DeepSeek action was performed.

PDF ALIAS GROUP PASS

AUTOMATIC WHOLE PDF MATCH PASS

MANUAL WHOLE PDF MATCH PASS

SHIPMENT PRODUCT HARD UNIQUENESS PASS

RECEIVING ROW UNIQUENESS PASS

MULTI ALIAS SAME SHIPMENT DEDUPE PASS

AUTO MANUAL CONVERGENCE PASS

CONCURRENT REQUEST IDEMPOTENCE PASS

PARTIAL EXISTING PRODUCT CONVERGENCE PASS

MULTI SHIPMENT PDF REUSE PASS

NO HISTORICAL RECEIVING LEAK PASS

NO CROSS PDF EXPANSION PASS

STRONG SOURCE NOT DOWNGRADED PASS

UNCODED CANDIDATE NONBLOCKING PASS

MANUAL SAFE UNDO PASS

COPY 232 ALWAYS SIX UNIQUE PRODUCTS PASS

FORMAL DUPLICATE PREFLIGHT PASS

FORMAL DATABASE UNCHANGED PASS

FULL FUNCTION REGRESSION PASS

Not pushed. Commit hash finalized after this report is committed.
