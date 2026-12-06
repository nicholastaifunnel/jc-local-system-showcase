# Hyphenated Row Continuation Report

## Scope and baseline

- Starting HEAD: `2783ce6` (`docs: record transformation verification`); required functional baseline `747cc52` is in history.
- Existing unrelated modified/untracked files were preserved and were not staged.
- Modified files: `lib/pdf-parser-core.ts`, `lib/import-parser-version.ts`, `tests/unit/buyer-preview-parser-regression.test.ts`, `tests/unit/multi-page-pdf-parser.test.ts`, and this report.
- No migration was needed: `source_documents.parser_version` already accepts arbitrary strings.
- Parser version is now `deterministic-parser-v10` for both normal import and repair paths through the shared `PARSER_VERSION` constant.

## Copy (300) read-only trace and root cause

The formal source document is `source_documents.id = 317`, folder `订单 - Copy (300)`, source PDF `files/pdfs/0c3c25c4135929f3_订单详情预览.pdf`.

- The normalized buyer-preview product table starts at line 19 and ends at the footer at line 41.
- Row-start candidates before the fix were: line 20 `1 0004`, line 26 `2 K7101-2 多功`, line 32 `3 多功能镊子 48 1.45 元/件 -0.16 69.44`, and line 33 `3 406404151104`.
- At line 32 the active row was sequence 2, its preceding direct content line was `型号:K7101-`, and it had not yet completed a quantity/unit-price/discount/amount tail. The v9 collector nevertheless opened a sequence-3 block because its numeric-leading continuation rule only covered a row index equal to the active sequence.
- That false sequence-3 block parsed the 48 / 1.45 / -0.16 / 69.44 tail. The abandoned sequence-2 block ended at line 31 and produced `tail_parse_failed`, which generated `unparsed_candidate_rows:1`. The subsequent line 33 opened the real sequence 3, so the two parsed sequence-3 rows produced `duplicate_sequence:3`. The strict coverage calculation then produced `coverage_incomplete:3:111:111` because duplicate and candidate diagnostics prevent completeness.

## Fix and protection

The row collector now evaluates a hyphenated attribute continuation before row-start detection, only within an already detected buyer-preview table and only when all conditions hold:

1. An active product row exists and does not yet have an extractable complete price tail.
2. The immediately preceding active-row line is a labeled model/specification/color/item-number/SKU/product-attribute field ending in `-`, `－`, or `‐`.
3. The candidate's leading token is short alphanumeric, combines with the preceding attribute value into a valid SKU-style token, and the candidate has remaining content.

For Copy (300), `型号:K7101-` plus the direct next token `3` becomes `型号:K7101-3`; the remaining `多功能镊子 48 1.45 元/件 -0.16 69.44` stays in sequence 2. After that tail is complete, line 33 `3 406404151104` remains a real new row. The continuation is one direct-line operation and cannot cross table headers, table footers, logistics sections, or other non-product content. No PDF-wide text pre-merge is performed.

Copy (272) remains covered by the existing same-sequence numeric-leading continuation: it has a bare SKU fragment ending in a digit rather than Copy (300)'s labeled trailing-hyphen attribute.

## Read-only v10 dry-run

The formal Copy (300) PDF was parsed read-only; no repair, import, matching, image binding, receiving write, transformation, export, DeepSeek call, or migration was executed.

- `parserVersion = deterministic-parser-v10`
- `orderCount = 1`; `productCount = 3`; `quantitySum = 111`; `declaredTotal = 111`
- sequences `[1, 2, 3]`; duplicate sequences `[]`; unparsed candidate rows `0`; coverage `complete`
- Sequence 2: quantity `48`, unit price `1.45`, discount `0.16` (PDF signed tail `-0.16`), amount `69.44`; its content contains `型号:K7101-3 多功能镊子`.
- Sequence 3: item number `406404151104`, quantity `48`.
- Tracking output is unchanged: waybill `435259091033252`; logistics number `LP00828374348813`.
- The stable sequence order preserves existing numeric image mapping: image 1 -> sequence 1, image 2 -> sequence 2, image 3 -> sequence 3. No images were formally bound.

The patch is limited to product-table row collection and its parser tests. PDF Tracking Alias Group, tracking/logistics extraction, source-document shipment matching, shipment/receiving uniqueness, Bundle/Split effective-shape rules, image persistence, DeepSeek, Export, and UI/API code were not modified.

## Verification

- Focused parser suite: 4 files / 27 tests passed, including Copy (300), Copy (272), Copy (203), and corpus copies 183, 210, and 211.
- `npm run lint`: passed with 8 pre-existing warnings and no errors.
- `npm run typecheck`: passed.
- `npm run test`: 30 files / 208 tests passed.
- `npm run test:integration`: 21 files / 101 tests passed.
- `npm run build`: passed; existing Turbopack NFT tracing warning only.
- `npm run verify`: passed.
- `git diff --check`: passed.

## Formal database protection

Formal database: `data/jc-local.db`.

| Check | Start | End |
| --- | --- | --- |
| SHA-256 | `57B44DD45E28809649DCF26A9E3086EAED93BEEB265A323DB3BAC1DACF79A52D` | `57B44DD45E28809649DCF26A9E3086EAED93BEEB265A323DB3BAC1DACF79A52D` |
| mtime (UTC) | `2026-07-14T14:40:52.409Z` | `2026-07-14T14:40:52.409Z` |
| Copy (300) products | `0` | `0` |
| Copy (300) images | `0` | `0` |

Commit: `fix: join hyphenated numeric row continuations` (the Git commit containing this report; not pushed).

## Final determination

- HYPHENATED CONTINUATION PASS
- FALSE SEQUENCE CANDIDATE REMOVED PASS
- REAL NEXT SEQUENCE PRESERVED PASS
- COPY 300 THREE PRODUCTS PASS
- COPY 300 QUANTITY 111 PASS
- DUPLICATE SEQUENCE ZERO PASS
- UNPARSED CANDIDATE ZERO PASS
- COVERAGE GATE COMPLETE PASS
- IMAGE SEQUENCE MAPPING PASS
- TRACKING EXTRACTION UNCHANGED PASS
- PDF GROUP RULES UNCHANGED PASS
- SHIPMENT PRODUCT UNIQUENESS UNCHANGED PASS
- FULL TRANSFORMATION RULES UNCHANGED PASS
- PARSER REGRESSION PASS
- FORMAL DATABASE UNCHANGED PASS
