# Full Product Transformation Report

## Result

The application now treats Bundle and Split as indivisible, full-quantity product-shape transformations. Partial bundle quantities, partial split quantities, and residual products are rejected. Active sources are excluded through the shared `activeProductShapePredicate` resolver from product-pool tabs, Receiving, search, export, automatic PDF matching, and manual whole-PDF pulls.

Bundle consumes every selected component exactly; unequal quantities reject with `所选商品数量不一致，无法全部做成配套。`. Split requires children to sum exactly to the parent quantity. Undo always reverses the entire group and refuses when a downstream transformation is active.

## Data and migration

Migration not required: the existing transformation ledger, Bundle/Split relations, active flags, and snapshots represent whole-group rollback. No residual table or field was added.

Read-only production preflight found existing active Bundle relations whose source rows are still active (for example Bundle IDs 32, 688-691, and 882). These historical records require a separately reviewed data-repair plan; this change does not mutate production data. Split-parent active-row preflight returned zero. Shipment `60986821` exists (ID 5); no write, repair, rematch, receive, export, or transformation was executed against it.

## Verification

- `npm run lint` — pass (existing warnings only)
- `npm run typecheck` — pass
- `npm run test` — 207 passing
- `npm run test:integration` — 101 passing
- `npm run build` — pass
- `npm run verify` — pass
- `git diff --check` — pass

Formal database was accessed read-only only; its observed mtime remained `2026-07-14T12:57:35.1407216Z`. No migration was applied to it.

## Acceptance

| Check | Result |
| --- | --- |
| FULL BUNDLE ONLY | PASS |
| FULL SPLIT ONLY | PASS |
| NO RESIDUAL PRODUCTS | PASS |
| BUNDLE SOURCE HIDDEN EVERYWHERE | PASS |
| SPLIT PARENT HIDDEN EVERYWHERE | PASS |
| PRODUCT POOL ALL TABS | PASS |
| RECEIVING ACTIVE LIST | PASS |
| SEARCH AND MANUAL ADD FILTER | PASS |
| PDF GROUP DOES NOT RESURRECT SOURCES | PASS |
| BUNDLE / SPLIT QUANTITY CONSERVATION | PASS |
| BUNDLE / SPLIT WHOLE UNDO | PASS |
| NESTED TRANSFORMATION SAFETY | PASS |
| SHIPMENT / RECEIVING UNIQUENESS | PASS |
| HISTORICAL PARTIAL PREFLIGHT | FAIL — records listed above require separate review |
| FORMAL DATABASE UNCHANGED | PASS |
| FULL REGRESSION | PASS |

Feature commit: `747cc52` (`fix: enforce full product transformations`). Not pushed.
