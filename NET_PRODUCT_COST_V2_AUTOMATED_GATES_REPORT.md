# Net Product Cost V2 Automated Gates Report

Date: 2026-07-16  
HEAD: `c17b3f580aad89df85ca41f97d5a78bc42969fba`  
Outcome: `READY_FOR_ISOLATED_UI_ACCEPTANCE`

## Scope and protection

This round used only test databases and isolated copies derived from `backups/before_net_cost_v2_20260716091027.db`. Every destructive validation printed and checked its resolved database path. The formal database path was never used for Apply, Undo, Split, Product PATCH, or Receiving PATCH. No commit or push was performed.

Formal DB start/end evidence was identical:

| Evidence | Start | End |
|---|---|---|
| SHA-256 | `d3bfd5f613e1ff1fe918761961d5e87d446afe39e897bc3e239cd0cbb1f005e8` | same |
| mtime UTC | `2026-07-16T05:04:37.0353685Z` | same |
| length | 2,183,168 | 2,183,168 |

Formal table counts start/end: orders 332; products 1,052; receiving_records 923; product_transformations 25; shipment_product_links 923; export_runs 8; export_items 339.

## Production helper full-database verification

The verifier directly imported `calculateNetProductUnitCostMyr` and `roundStoredProductUnitCostMyr` from `lib/net-product-cost.ts` and scanned the post-Apply isolated database.

| Metric | Result |
|---|---:|
| scannedBaseProducts | 1,010 |
| exactRawMatches | 73 |
| roundedMatches | 937 |
| mismatches | 0 |
| uncomputable | 0 |
| maximumRawDifference | 0.005000000000000782 |
| maximumRoundedDifference | 0 |

Products 579 and 580 used `55 / 20 / 1.60 = 1.71875`, persisted as 1.72.

## Product reconciliation

The 1,052 rows classify completely: 1,010 PDF import products, 27 Bundle outputs, 0 Split outputs in formal data, and 15 manual_receiving products. Active/inactive is a cross-cut: 968 active and 84 inactive. First Apply updated 433 base products and left 577 already correct; it updated 17 Bundle outputs and left 10 already correct. The 15 manual/non-PDF products have no PDF line facts, were not formula-recalculated, and already remain their own effective Product costs. Uncomputable and unclassified counts are zero.

## Receiving reconciliation

The 923 rows classify completely: 878 linked to PDF import products, 30 linked to Bundle outputs, 0 linked to Split outputs, and 15 linked to manual products. Status totals: 208 confirmed and 715 draft. First Apply updated 413 rows; 495 computed-source rows and 15 manual rows were already synchronized, totaling 510 unchanged. Orphan, unsynchronizable, and blocked counts are zero. Post-Apply every Receiving cost equals its current Product cost.

## Real Bundle Undo

Fresh isolated copy: `tmp/net-cost-bundle-undo-test.db`. The official `cancelTransformation` business function was used.

- transformationId: 25
- outputProductId: 1051
- sourceProductIds: 177, 178
- V2 snapshot/source costs: RM0.55 each
- Bundle output before Undo: active, RM1.10
- After Undo: sources active with quantities 100 and V2 costs RM0.55; output inactive
- Receiving cost mismatches: 0
- duplicate Receiving delta: 0
- duplicate shipment-link delta: 0
- legacy cost restorations: 0
- changed Export runs/items: 0 / 0

Bundle rebuild was not automated because the historical transformation ledger does not preserve every original UI request choice (for example selected image/request identity) needed to reproduce the same business identity without assumption. Undo itself fully passed.

## Split official fixture

Fresh isolated copy: `tmp/net-cost-split-test.db`. The official `splitProduct` and `cancelTransformation` functions were used.

- parent product: 6, quantity 80, V2 cost RM1.00
- children: 1053 and 1054, quantity 40 each, RM1.00 each
- parent total / children total: RM80.00 / RM80.00
- conservation difference: RM0.00
- parent hidden during Split and restored active/import after Undo
- children active during Split and inactive after Undo
- Export changes: 0
- second cost Apply: Product 0, Bundle 0, Receiving 0, Snapshot 0

## Receiving independence and manual audit

The official Receiving PATCH handler was tested with received quantities 20, 18, and 25. Stored quantity followed each request while unit cost stayed RM1.72. The existing quantity mode was retained without cost redistribution.

Product and Receiving PATCH tests proved: unchanged costs produce no `manual_cost_edit`; changed Product cost produces exactly one Product audit row; changed Receiving cost produces exactly one Receiving audit row; non-cost quantity changes produce no cost audit. Receiving detail includes source, productId, receivingId, shipmentId, oldCost, and newCost; table `created_at` supplies the change time.

## Historical Export lock

Across the original backup, post-Apply isolated DB, Bundle Undo DB, and Split DB:

- export_runs full-row SHA-256: `eb82a6aed44594bb71d9fc16c0eaf353def18191d0bf265eb9f4cf71a7c6e282`
- export_items full-row SHA-256: `ffffc259d93bfae7f7be85c06683508f3085cdea262fdef36e554cb96214e6bc`
- changedExportRuns: 0
- changedExportItems: 0
- runs 7 and 8 retain RM3.62 for Products 579 and 580
- no historical Export files existed under `data/exports`, so no file regeneration occurred

## Backfill idempotence

First isolated Apply: base Product 433, Bundle 17, Receiving 413, snapshot cost fields 48. Second Apply: all four categories 0. Integrity checks returned `ok`.

## Automated test matrix

- lint: PASS, 0 errors and 316 pre-existing warnings (mostly `.playwright-cli` trace resources)
- typecheck: PASS
- unit: 31 files, 212 tests, all PASS
- integration: 23 files, 108 tests, all PASS
- build: PASS; two existing Turbopack NFT tracing warnings
- verify: PASS
- `git diff --check`: PASS

Dedicated coverage: helper unit tests 2/2; Net Cost V2 integration tests 3/3; full database production-helper verifier; real Bundle Undo verifier; official Split/Undo verifier; Receiving quantity independence; Product/Receiving manual cost audit; first/second isolated Apply; full-row historical Export hashes.

## Modified task files and range

Task files are limited to the shared helper, future import formula, Product/Receiving audit and Receiving cost protection, backfill/verification scripts, directly related tests, and this report. No Parser, PDF Repair, Shipment matching, tracking aliases, Export history writer, Bundle/Split identity or quantity rules, product-code rules, migrations, DeepSeek, images, or short-name code was modified. Existing unrelated dirty report files remain untouched and uncommitted.

No formal backfill was executed. No commit and no push were performed.

READY_FOR_ISOLATED_UI_ACCEPTANCE
