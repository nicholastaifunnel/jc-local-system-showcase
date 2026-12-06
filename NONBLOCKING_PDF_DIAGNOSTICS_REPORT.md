# Nonblocking PDF Diagnostics Report

- Discount sign/format is nonblocking: the parser already stores discounts as absolute audit values and does not use them for quantity, amount, cost, or coverage decisions.
- `logistics_lineage_incomplete` is now an info diagnostic (`blocking=false`, `userActionRequired=false`). It remains in parser/repair technical diagnostics, but no longer creates a user warning or repair action.
- Product-level lineage is no longer added to Repair's missing relations or lineage write loop. Whole-PDF matching remains based on the PDF Tracking Alias Group.
- Blocking diagnostics remain unchanged for incomplete coverage, duplicate sequences, unparsed candidate rows, count/quantity mismatches, missing key fields, image ambiguity, missing alias, and repair failures.
- Read-only rechecks: Copy (321) and Copy (325) each parse 6 / DB 6, are `not_needed`, with only `logistics_lineage_incomplete:6`; Copy (322)/(323)/(324) remain `not_needed` without warnings. The UI now shows green `商品资料已完整` and only a grey technical note for lineage.
- Old v9 source-document versions are not treated as Repair requirements.
- Validation: `npm run verify` and `git diff --check` passed (30 unit files / 209 tests, 21 integration files / 101 tests; existing lint/build warnings only).
- Formal DB: SHA-256 and mtime remain unchanged; no formal Repair, migration, PDF import, matching, image binding, or write was executed. Not pushed.

## Final determination

- DISCOUNT NONBLOCKING PASS
- LOGISTICS LINEAGE NONBLOCKING PASS
- COMPLETE DOCUMENT GREEN STATUS PASS
- NO UNNECESSARY REPAIR PASS
- REAL PARSER ERRORS STILL BLOCK PASS
- COPY 325 COMPLETE PASS
- COPY 321 COMPLETE PASS
- FORMAL DATABASE UNCHANGED PASS
