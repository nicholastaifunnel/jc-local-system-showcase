# Completed Receiving Code Edit Report

## Scope and commit

- Starting HEAD: `1f88b925ae639c2404ddd75f1df6590442f4b124`
- Implementation commit: `20701f63ab13ae550d14ecd6df3530d810b8773e` (`fix: allow editing completed receiving codes`)
- Remote: none; nothing was pushed.
- Migration: not required. Existing `receiving_records.product_code`, `updated_at`, unique indexes, and `lightweight_audit_logs` cover this change.

## Changed files

- `app/receiving/page.tsx`
- `app/api/receiving/[id]/product-code/route.ts`
- `tests/integration/completed-receiving-code-edit.test.ts`
- `tests/e2e/completed-receiving-code-edit.spec.ts`

## Root cause and resolution

The completed item was locked by two protections: the receiving UI marked confirmed rows and completed shipments as read-only, and the normal receiving `PATCH` endpoint rejected every completed-shipment write. Its full-row payload could also change quantity, status, and cost, so it was not safe to reuse for code-only editing.

Completed confirmed rows now expose **修改编号**. It switches only the code input into an edit mode with Save/Cancel and a confirmation dialog. Quantity and confirmation controls remain locked. Successful saves re-fetch receiving data instead of applying a client-only change.

The new code-only endpoint verifies shipment, receiving row, shipment/product ownership, active product shape, expected current code, non-empty trimmed code, and the existing shipment-scoped duplicate rule. The final conditional update is an optimistic lock. It updates only `product_code`, `updated_at`, and a lightweight audit record with source `completed_receiving_code_edit`.

The normal unique index remains the final duplicate guard. Empty values, duplicate values, unchanged values, and stale expected codes are rejected before any record is changed. No new receiving row or shipment relation is created.

## Compatibility

- Completion state, `confirmed_at`, confirmation status, received quantity, cost, and relations are preserved.
- Product codes remain scoped to the current shipment + receiving row; the integration test verifies another shipment's code is unchanged.
- Hidden Bundle sources and Split parents cannot use the endpoint because it requires the existing active-product-shape predicate and a visible receiving row. Active normal/Bundle/Split shapes continue to qualify.
- Export runs and export item snapshots are never updated. If an export run exists, the successful response and UI warn that historic files keep their old code and a fresh export is required. The next export preview reads the new receiving code.
- Existing lightweight audit logging is used; no new audit migration was needed.

## Verification

- `npm run lint` — PASS (8 pre-existing warnings; no errors)
- `npm run typecheck` — PASS
- `npm run test` — PASS, 30 files / 209 tests
- `npm run test:integration` — PASS, 22 files / 104 tests
- `npm run build` — PASS (existing Turbopack trace warning)
- `npm run verify` — PASS
- `git diff --check` — PASS
- Targeted Playwright: `tests/e2e/completed-receiving-code-edit.spec.ts` — PASS, 1 test

The integration coverage verifies code-only update, completion and quantity preservation, audit recording, empty/duplicate/unchanged/stale rejection, shipment isolation, export-history warning, and no extra receiving rows. The targeted browser test verifies completed-row UI, read-only quantity, confirmation flow, server refresh, and re-export warning.

## Formal database protection

No formal database write, receiving confirmation, export, transformation, repair, re-match, DeepSeek action, or migration was executed.

| Check | Start | End |
| --- | --- | --- |
| DB SHA-256 | `24e2a69965b8f061889bb663afd643446510d18701c0a5d15cc7f457d5d7257c` | `24e2a69965b8f061889bb663afd643446510d18701c0a5d15cc7f457d5d7257c` |
| DB mtime (UTC) | `2026-07-15 09:13:21` | `2026-07-15 09:13:21` |
| receiving_records | 899 | 899 |
| shipment_items | N/A (this schema uses `shipment_product_links`) | N/A; shipment_product_links = 899 |
| completed receiving codes | 125 | 125 |

Formal database unchanged: PASS.

## Final status

- COMPLETED CODE EDIT UI PASS
- CODE-ONLY SERVER UPDATE PASS
- EMPTY CODE BLOCKED PASS
- DUPLICATE CODE BLOCKED PASS
- CONCURRENT EDIT PROTECTION PASS
- COMPLETION STATE PRESERVED PASS
- RECEIVED QUANTITY PRESERVED PASS
- MULTI SHIPMENT ISOLATION PASS
- ACTIVE PRODUCT SHAPE PROTECTION PASS
- EXPORT HISTORY PRESERVED PASS
- RE-EXPORT WARNING PASS
- SHIPMENT PRODUCT UNIQUENESS PASS
- RECEIVING UNIQUENESS PASS
- FORMAL DATABASE UNCHANGED PASS
