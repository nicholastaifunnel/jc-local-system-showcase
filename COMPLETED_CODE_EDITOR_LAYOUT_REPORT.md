# Completed Code Editor Layout Report

- Starting HEAD: `9396f9c2fb303ae58815e7ed800f0c1fbe1205d4`
- Implementation commit: `a7c8d8576746cff1de68a4eb6fb22527b7395c53` (`fix: prevent completed code editor overflow`)
- Remote: none; not pushed.

## Result

The overflow was caused by placing completed-row **修改编号**, edit **保存/取消**, and the normal (disabled) **保存/确认/查看详情** actions together in the fixed-width operation column. The combined controls forced the grid cell wider than its column.

Completed non-edit rows now keep the read-only code and **修改编号** inside the product-code column; the action column contains only **查看详情**. In code-edit mode, the input is followed by an internal second row for **保存** and **取消**, while **查看详情** remains alone in the action column. The normal save/confirm controls are not rendered for completed rows.

Incomplete receiving rows retain their original code input, Save, Confirm, and View Details flow. The completed-code API and all server-side behavior were untouched.

Grid columns now use `minmax(0, …)` and every cell can shrink. This prevents long codes or control groups from expanding the card. The targeted browser test sets a 1366 × 768 viewport, captures non-edit and edit screenshots, verifies the row and page have no horizontal overflow, checks long-code behavior, and confirms View Details is visible.

## Verification

- Targeted Playwright: PASS — `tests/e2e/completed-receiving-code-edit.spec.ts`
- `npm run lint`: PASS (8 existing warnings, no errors)
- `npm run typecheck`: PASS
- `npm run test`: PASS — 209 tests
- `npm run test:integration`: PASS — 104 tests
- `npm run build`: PASS (existing Turbopack trace warnings)
- `npm run verify`: PASS
- `git diff --check`: PASS

Formal database was not written: SHA-256 remains `24e2a69965b8f061889bb663afd643446510d18701c0a5d15cc7f457d5d7257c`, and mtime remains `2026-07-15 09:13:21 UTC`.

- COMPLETED ROW COMPACT LAYOUT PASS
- EDIT MODE LAYOUT PASS
- NO HORIZONTAL OVERFLOW PASS
- VIEW DETAILS VISIBLE PASS
- INCOMPLETE RECEIVING REGRESSION PASS
- CODE EDIT FUNCTION REGRESSION PASS
- FORMAL DATABASE UNCHANGED PASS
