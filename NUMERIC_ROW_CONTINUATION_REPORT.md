# Numeric row continuation report

## Root cause

Copy (272), order `5122543680063006438`, has PDF text-layer lines `XSS-XPD006-0` followed by `1 DIY拼豆挂件`. The collector previously treated every numeric-leading line as a new row start, producing a false sequence-1 candidate without a quantity/price tail.

## Read-only dry run evidence

Normalized row starts were: line 20 `1`, line 22 `1 DIY拼豆挂件`, and line 32 `2 8681C`. The false candidate was precisely line 22. After the state-aware collector change, the candidate blocks are sequence 1 and 2 only. Sequence 1 is restored as SKU `XSS-XPD006-01`, quantity 24, unit price 6.10, discount 0.00, amount 146.40; sequence 2 remains SKU `8681C`, quantity 80, unit price 1.50, discount 0.00, amount 120.00.

The resulting formal-file dry run is product count 2, quantity sum 104, declared total 104, sequences `[1, 2]`, zero unparsed candidate rows, and complete coverage. No formal Repair or database write was performed; formal database still has zero products/images for this document.

## Change

`collectBuyerPreviewRowBlocksInRange` now treats a same-sequence numeric-leading line as current-row content only while the current row has no extractable quantity/price/discount/amount tail. If the preceding line is an unambiguous SKU fragment, it joins only the repeated digit and preserves the rest as product name content. A different sequence still starts its own row under the existing sequence evidence rules. Parser version is now `deterministic-parser-v9`; migration is not required.

## Tests

Added a focused Copy (272) fixture regression for the split SKU/repeated-sequence case. It verifies two products, sequences 1/2, quantities 24/80, total 104, restored SKU, complete coverage, and zero unparsed candidates. Existing English pricing and real-corpus regressions (including Copies 211, 210, and 183) pass.

Validation: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run test:integration`, `npm run build`, `npm run verify`, and `git diff --check` all pass (lint retains only existing warnings). No push.
